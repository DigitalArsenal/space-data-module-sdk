/**
 * JS host for compiled SDN flow artifacts (WS3.2) — the browser/node
 * counterpart of the Go host (sdn-server internal/flowrt): the SAME
 * runtime.wasm produced by the flow compiler composes linked-direct chains
 * in the browser harness.
 *
 * Binds the space_data_module_runtime_* ABI (with `_`-prefixed fallbacks),
 * reads/writes the descriptor structs byte-for-byte as abi.go does
 * (dispatch 60B / dependency 72B / frame 48B / invocation 24B / node state
 * 32B / ingress state 24B, all little-endian), and provides the drain loop:
 * ready node -> begin invocation -> host handler OR linked-direct dispatch
 * -> apply -> complete. Linked-direct nodes run entirely inside the
 * artifact's linear memory; host-model nodes dispatch to the handler map
 * (keys resolved as pluginId:methodId, then dependencyId, nodeId, methodId).
 */

import { createBrowserWasiShim } from "../host/wasiShim.js";
import { decodeGuestText } from "../utils/guestText.js";
import {
  assertArtifactRuntimeTarget,
  detectBrowserLeg,
} from "../host/runtimeTargetGate.js";
import {
  ENGINE_REF_ENTRY_SIZE,
  instantiateFlatsqlLinkShim,
  isEngineBodyRefToken,
  readEngineRefEntry,
} from "./flatsqlLinkShim.js";
import {
  DEPENDENCY_DESCRIPTOR_FIELDS,
  DEPENDENCY_DESCRIPTOR_SIZE,
  DISPATCH_DESCRIPTOR_SIZE,
  EDGE_DESCRIPTOR_FIELDS,
  EDGE_DESCRIPTOR_SIZE,
  FLOW_INVALID_INDEX,
  FRAME_DESCRIPTOR_SIZE,
  INGRESS_STATE_SIZE,
  INVOCATION_DESCRIPTOR_FIELDS,
  MUTABILITY_NAMES,
  MutabilityCode,
  NODE_DISPATCH_DESCRIPTOR_FIELDS,
  NODE_STATE_SIZE,
  OWNERSHIP_NAMES,
  OwnershipCode,
  ROUTING_STATE_SIZE,
  WireFormatCode,
  assertDescriptorAbiGeneration,
  buildFrameTypeRef,
  isPowerOfTwo,
  normalizeMutability,
  normalizeOwnership,
  normalizeWireFormat,
  readFrameDescriptorFromDataView,
  readU32FieldsFromDataView,
  stripPublicationTrailer,
  typeRefMatchesDescriptor,
  writeFrameDescriptorToDataView,
} from "./flowAbi.js";

export { FLOW_INVALID_INDEX, stripPublicationTrailer };

const textEncoder = new TextEncoder();

function exportFn(exports, name) {
  const fn = exports[name] ?? exports[`_${name}`];
  return typeof fn === "function" ? fn : null;
}

export async function createFlowRuntimeHost(options = {}) {
  let wasmModule = options.wasmModule ?? null;
  if (!wasmModule) {
    const source = options.wasmSource ?? options.wasmBytes;
    if (!source) {
      throw new TypeError("createFlowRuntimeHost requires wasmSource bytes or a wasmModule.");
    }
    const bytes = stripPublicationTrailer(
      source instanceof Uint8Array ? source : new Uint8Array(source),
    );
    // Plaintext hygiene: `bytes` is a VIEW over the caller's own buffer
    // (stripPublicationTrailer only ever narrows via subarray(), never
    // copies), so it is never this function's buffer to zero — and
    // WebAssembly.compile accepts a BufferSource view directly, so a
    // defensive `.slice().buffer` copy here would only add an extra
    // plaintext buffer that nothing zeroes. Compile from the view; no copy.
    wasmModule = await WebAssembly.compile(bytes);
  }

  // THE COMPOSED FLOW'S DOOR. A composed artifact now derives its
  // runtimeTargets from its parts, so a WasmEdge-only flow is a real thing —
  // and this host is how one gets loaded. It is genuinely runtime-agnostic
  // (the same function backs the Node/WasmEdge leg), so the leg is stated by
  // the caller; absent that, a real browser is detected and gated. Passing
  // runtimeTarget: null opts out explicitly, which is not the same as
  // forgetting.
  const declaredLeg =
    options.runtimeTarget === undefined
      ? detectBrowserLeg()
        ? "browser"
        : null
      : options.runtimeTarget;
  if (declaredLeg) {
    assertArtifactRuntimeTarget({
      wasmModule,
      manifest: options.manifest,
      leg: String(declaredLeg).trim().toLowerCase(),
      what: "composed flow artifact",
    });
  }

  const wasi = createBrowserWasiShim({
    args: options.args ?? ["flow-runtime"],
    env: options.env ?? {},
    logOutput: options.logOutput === true,
  });
  const imports = { ...wasi.imports, ...(options.extraImports ?? {}) };
  // Direct engine linkage (loop C.7): a LINKED flow artifact imports the live
  // FlatSQL engine's function exports (module "flatsql") and the tiny
  // memory-crossing shim (module "flatsql_link", instantiated here against
  // the SAME engine memory) — the browser-native form of the server's
  // VM.RegisterModule instance sharing.
  const engineLink = options.engineLink ?? null;
  if (engineLink) {
    if (!engineLink.exports || !(engineLink.exports.memory instanceof WebAssembly.Memory)) {
      throw new TypeError(
        "createFlowRuntimeHost engineLink requires the live engine's exports (with memory).",
      );
    }
    const shimInstance = await instantiateFlatsqlLinkShim(engineLink.exports);
    imports.flatsql = engineLink.exports;
    imports.flatsql_link = shimInstance.exports;
  }
  if (options.legacyHostImportCompat === true) {
    // Legacy compiled-flow artifacts import a `sdn_flow_host` module; stub its
    // dispatch entry (0 = caller wins) so they instantiate under plain
    // WebAssembly.instantiate. Ported from orbpro-integration's
    // withLegacyHostImportCompat; the module name + stub are ABI contracts.
    imports.sdn_flow_host = {
      dispatch_current_invocation: () => 0,
      ...(imports.sdn_flow_host ?? {}),
    };
  }
  const instance = await WebAssembly.instantiate(wasmModule, imports);
  const exports = instance.exports;
  const memory = exports.memory;
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error("Flow artifact exports no memory.");
  }
  wasi.setMemory(memory);
  exportFn(exports, "_initialize")?.();

  if (engineLink) {
    const linkInit = exportFn(exports, "sdn_flatsql_link_init");
    if (!linkInit) {
      throw new Error(
        "engineLink was provided but the flow artifact exports no sdn_flatsql_link_init " +
          "(compile the flow with engineLinkage: \"flatsql\").",
      );
    }
    linkInit(engineLink.dbHandle | 0);
  }

  const malloc = exportFn(exports, "malloc");
  if (!malloc) {
    throw new Error("Flow artifact must export malloc for host-side frame allocation.");
  }
  const free = exportFn(exports, "free");
  if (!free) {
    throw new Error("Flow artifact must export free for host-side frame lifetime management.");
  }

  const call = (name, ...args) => {
    const fn = exportFn(exports, `space_data_module_runtime_${name}`);
    if (!fn) {
      throw new Error(`Flow artifact missing export space_data_module_runtime_${name}`);
    }
    return fn(...args);
  };
  const view = () => new DataView(memory.buffer);
  const bytesAt = (ptr, length) => new Uint8Array(memory.buffer, ptr, length).slice();

  function readCString(ptr, maxLength = 1024) {
    if (!ptr) return "";
    const heap = new Uint8Array(memory.buffer);
    let end = ptr;
    const limit = Math.min(heap.length, ptr + maxLength);
    while (end < limit && heap[end] !== 0) end++;
    return decodeGuestText(heap.subarray(ptr, end));
  }

  function writeBytes(ptr, bytes) {
    new Uint8Array(memory.buffer).set(bytes, ptr);
  }

  function allocTracked(size, allocations, description) {
    const ptr = malloc(size);
    if (!ptr) throw new Error(`${description} malloc(${size}) failed in flow artifact`);
    allocations.push(ptr);
    return ptr;
  }

  function releaseAllocations(allocations) {
    for (let index = allocations.length - 1; index >= 0; index -= 1) {
      free(allocations[index]);
    }
    allocations.length = 0;
  }

  function allocAlignedBytes(bytes, alignment = 1, allocations = []) {
    if (!isPowerOfTwo(alignment)) {
      throw new RangeError(`Frame alignment ${alignment} must be a positive power of two.`);
    }
    if (bytes.length === 0) return 0;
    const rawPtr = allocTracked(
      bytes.length + alignment - 1,
      allocations,
      "aligned frame payload",
    );
    const ptr = Math.ceil(rawPtr / alignment) * alignment;
    writeBytes(ptr, bytes);
    return ptr;
  }

  function allocCString(text, allocations = []) {
    const encoded = textEncoder.encode(String(text ?? ""));
    const ptr = allocTracked(
      encoded.length + 1,
      allocations,
      "frame port string",
    );
    writeBytes(ptr, encoded);
    new Uint8Array(memory.buffer)[ptr + encoded.length] = 0;
    return ptr;
  }

  function writeFrameDescriptor(ptr, frame) {
    writeFrameDescriptorToDataView(view(), ptr, frame);
  }

  function readFrameDescriptor(ptr) {
    return readFrameDescriptorFromDataView(view(), ptr);
  }

  function readU32Fields(ptr, names) {
    return readU32FieldsFromDataView(view(), ptr, names);
  }

  let nextExternalFrameId = 1n;

  const host = {
    instance,
    memory,
    descriptorAbiGeneration:
      exportFn(exports, "space_data_module_runtime_get_descriptor_abi_generation")?.() >>> 0 || 1,
    nodeCount: call("get_node_descriptor_count") >>> 0,
    typeDescriptorCount: call("get_edge_descriptor_count") >>> 0,
    edgeCount: call("get_route_edge_descriptor_count") >>> 0,
    triggerCount: call("get_trigger_descriptor_count") >>> 0,
    dependencyCount: call("get_dependency_descriptor_count") >>> 0,

    resetState() {
      call("reset_state");
    },

    readCString,

    getNodeDispatchDescriptor(index) {
      const base = call("get_node_dispatch_descriptors") >>> 0;
      if (!base) throw new Error("no dispatch descriptors");
      const d = readU32Fields(
        base + index * DISPATCH_DESCRIPTOR_SIZE,
        NODE_DISPATCH_DESCRIPTOR_FIELDS,
      );
      return {
        ...d,
        nodeId: readCString(d.nodeIdPtr),
        dependencyId: readCString(d.dependencyIdPtr),
        pluginId: readCString(d.pluginIdPtr),
        methodId: readCString(d.methodIdPtr),
        dispatchModel: readCString(d.dispatchModelPtr),
      };
    },

    getDependencyDescriptor(index) {
      const base = call("get_dependency_descriptors") >>> 0;
      if (!base) throw new Error("no dependency descriptors");
      const d = readU32Fields(
        base + index * DEPENDENCY_DESCRIPTOR_SIZE,
        DEPENDENCY_DESCRIPTOR_FIELDS,
      );
      return {
        ...d,
        dependencyId: readCString(d.dependencyIdPtr),
        pluginId: readCString(d.pluginIdPtr),
        version: readCString(d.versionPtr),
        sha256: readCString(d.sha256Ptr) || null,
        signature: readCString(d.signaturePtr) || null,
        signerPublicKey: readCString(d.signerPublicKeyPtr) || null,
      };
    },

    getEdgeDescriptor(index) {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= this.typeDescriptorCount
      ) {
        throw new RangeError(`edge descriptor index ${index} is out of range`);
      }
      assertDescriptorAbiGeneration(this.descriptorAbiGeneration);
      const base = call("get_edge_descriptors") >>> 0;
      if (!base) throw new Error("no edge descriptors");
      const ptr = base + index * EDGE_DESCRIPTOR_SIZE;
      const d = readU32Fields(ptr, EDGE_DESCRIPTOR_FIELDS);
      return {
        ...d,
        fromPort: readCString(d.fromPortPtr),
        toPort: readCString(d.toPortPtr),
        schemaName: readCString(d.schemaNamePtr),
        fileIdentifier: readCString(d.fileIdentifierPtr),
        schemaVersion: readCString(d.schemaVersionPtr) || null,
        schemaHash:
          d.schemaHashPtr && d.schemaHashSize
            ? bytesAt(d.schemaHashPtr, d.schemaHashSize)
            : new Uint8Array(),
        rootTypeName: readCString(d.rootTypeNamePtr),
      };
    },

    getTypeDescriptor(index) {
      return index < this.typeDescriptorCount
        ? this.getEdgeDescriptor(index)
        : null;
    },

    getRoutingState() {
      const ptr = call("get_routing_state") >>> 0;
      if (!ptr || ptr + ROUTING_STATE_SIZE > memory.buffer.byteLength) {
        throw new Error("no routing state");
      }
      const v = view();
      return {
        alignedSharedRoutes: v.getBigUint64(ptr + 0, true),
        alignedCopiedRoutes: v.getBigUint64(ptr + 8, true),
        canonicalRoutes: v.getBigUint64(ptr + 16, true),
        rejectedFrames: v.getBigUint64(ptr + 24, true),
      };
    },

    getNodeState(index) {
      const base = call("get_node_states") >>> 0;
      if (!base) throw new Error("no node states");
      const ptr = base + index * NODE_STATE_SIZE;
      const v = view();
      return {
        invocationCount: v.getBigUint64(ptr + 0, true),
        consumedFrames: v.getBigUint64(ptr + 8, true),
        queuedFrames: v.getUint32(ptr + 16, true),
        backlogRemaining: v.getUint32(ptr + 20, true),
        lastStatus: v.getUint32(ptr + 24, true),
        ready: v.getUint8(ptr + 28) !== 0,
        yielded: v.getUint8(ptr + 29) !== 0,
      };
    },

    getIngressState(index) {
      const base = call("get_ingress_states") >>> 0;
      if (!base) throw new Error("no ingress states");
      const ptr = base + index * INGRESS_STATE_SIZE;
      const v = view();
      return {
        totalReceived: v.getBigUint64(ptr + 0, true),
        totalDropped: v.getBigUint64(ptr + 8, true),
        queuedFrames: v.getUint32(ptr + 16, true),
      };
    },

    /**
     * Engine body-reference resolution (loop C.7 direct linkage): tokens with
     * the "SDNE" magic reference an artifact materialized in ENGINE memory by
     * a direct in-wasm query. The entry lives in the flow's exported ref
     * table; the bytes are copied straight out of the engine's linear memory
     * (the JS counterpart of the Go harvest under the store engine lock —
     * single-threaded JS needs no lock). Returns null for unknown tokens.
     */
    resolveEngineBodyRef(token) {
      if (!engineLink || !isEngineBodyRefToken(token)) return null;
      const tablePtr = exportFn(exports, "sdn_flatsql_link_ref_table")?.() >>> 0;
      const slots = exportFn(exports, "sdn_flatsql_link_ref_slots")?.() >>> 0;
      if (!tablePtr || !slots) return null;
      const v = view();
      for (let i = 0; i < slots; i++) {
        const entry = readEngineRefEntry(v, tablePtr + i * ENGINE_REF_ENTRY_SIZE);
        if (!entry.used || entry.token !== BigInt(token)) continue;
        const engineHeap = new Uint8Array(engineLink.exports.memory.buffer);
        return {
          ...entry,
          bytes: engineHeap.slice(entry.enginePtr, entry.enginePtr + entry.size),
        };
      }
      return null;
    },

    enqueueTrigger(triggerIndex) {
      call("enqueue_trigger_frames", triggerIndex);
    },

    enqueueTriggerFrame(triggerIndex, frame = {}) {
      const allocations = [];
      try {
        const payload =
          frame.bytes instanceof Uint8Array
            ? frame.bytes
            : frame.bytes
              ? new Uint8Array(frame.bytes)
              : new Uint8Array(0);
        const typeRef = frame.typeRef ?? {};
        const wireFormat = normalizeWireFormat(typeRef.wireFormat ?? frame.wireFormat);
        const alignment = Number(
          frame.alignment ??
            (wireFormat === "aligned-binary" ? typeRef.requiredAlignment : 1) ??
            1,
        );
        if (!isPowerOfTwo(alignment)) {
          throw new RangeError(`Frame alignment ${alignment} must be a positive power of two.`);
        }
        if (
          wireFormat === "aligned-binary" &&
          Number(typeRef.byteLength ?? 0) !== payload.length
        ) {
          throw new RangeError(
            `Aligned frame byteLength ${typeRef.byteLength ?? 0} does not match payload length ${payload.length}.`,
          );
        }
        let typeDescriptorIdx = FLOW_INVALID_INDEX;
        const explicitType =
          wireFormat === "aligned-binary" ||
          [
            "schemaName", "fileIdentifier", "rootTypeName", "schemaVersion",
            "schemaHash", "byteLength", "fixedStringLength", "requiredAlignment",
          ].some((field) => typeRef[field] !== undefined && typeRef[field] !== null);
        if (explicitType) {
          for (let index = 0; index < this.typeDescriptorCount; index += 1) {
            const descriptor = this.getEdgeDescriptor(index);
            if (!typeRefMatchesDescriptor(typeRef, descriptor, wireFormat)) continue;
            typeDescriptorIdx = index;
            break;
          }
          if (typeDescriptorIdx === FLOW_INVALID_INDEX) {
            throw new Error("Trigger frame does not match any compiled exact SDS identity.");
          }
        }
        const ownershipName = normalizeOwnership(frame.ownership);
        const mutabilityName = normalizeMutability(frame.mutability);
        if (mutabilityName !== "immutable" && ownershipName !== "transferred") {
          throw new Error("Mutable aligned frames require transferred ownership.");
        }
        const payloadPtr =
          payload.length > 0
            ? allocAlignedBytes(payload, alignment, allocations)
            : 0;
        const portPtr = frame.portId ? allocCString(frame.portId, allocations) : 0;
        const framePtr = allocTracked(
          FRAME_DESCRIPTOR_SIZE,
          allocations,
          "frame descriptor",
        );
        const frameId = BigInt(frame.frameId ?? frame.traceToken ?? nextExternalFrameId++);
        writeFrameDescriptor(framePtr, {
          typeDescriptorIdx,
          portIdPtr: portPtr,
          alignment,
          offset: payloadPtr,
          size: payload.length,
          streamId: frame.streamId ?? 0,
          sequence: frame.sequence ?? 0,
          traceToken: frameId,
          endOfStream: frame.endOfStream === true,
          occupied: true,
          wireFormat: WireFormatCode[wireFormat],
          ownership: OwnershipCode[ownershipName],
          mutability: MutabilityCode[mutabilityName],
        });
        const enqueued = call("enqueue_trigger_frame", triggerIndex, framePtr) | 0;
        if (enqueued < 0) {
          throw new Error(`Flow runtime rejected trigger frame (${enqueued}).`);
        }
        return enqueued;
      } finally {
        releaseAllocations(allocations);
      }
    },

    /**
     * Drain the flow: mirrors the Go host loop. handlers maps
     * "pluginId:methodId" (or dependencyId / nodeId / methodId) to
     * async ({nodeIndex, pluginId, methodId, dependencyId, nodeId, frames})
     * -> { statusCode?, outputs?: [{portId, bytes, ...}] }.
     */
    async drain(handlers = {}, options = {}) {
      const maxIterations = options.maxIterations ?? 1000;
      const result = { iterations: 0, nodesInvoked: 0, handlersSkipped: 0 };
      // In-wasm scheduler loop (loop C.5c): artifacts exporting
      // space_data_module_runtime_drain_linked run all ready linked-direct
      // nodes inside ONE call; the host loop then only services host-model
      // nodes. Older artifacts fall back to per-node driving below.
      const drainLinked = exportFn(exports, "space_data_module_runtime_drain_linked");

      for (let i = 0; i < maxIterations; i++) {
        if (drainLinked) {
          const dispatched = drainLinked(maxIterations) | 0;
          if (dispatched > 0) {
            result.nodesInvoked += dispatched;
            result.iterations += dispatched;
          }
        }
        const nodeIndex = call("get_ready_node_index") >>> 0;
        if (nodeIndex === FLOW_INVALID_INDEX) break;
        result.iterations++;

        const consumed = call("begin_node_invocation", nodeIndex, options.frameBudget ?? 64);
        if (consumed < 0) {
          call("complete_node_invocation", nodeIndex);
          continue;
        }
        const descPtr = call("get_current_invocation_descriptor") >>> 0;
        if (!descPtr || descPtr === FLOW_INVALID_INDEX) {
          call("complete_node_invocation", nodeIndex);
          continue;
        }
        const inv = readU32Fields(descPtr, INVOCATION_DESCRIPTOR_FIELDS);
        const pluginId = readCString(inv.pluginIdPtr);
        const methodId = readCString(inv.methodIdPtr);
        let dependencyId = "";
        let nodeId = "";
        let dispatchModel = "";
        if (inv.dispatchDescriptorIdx !== FLOW_INVALID_INDEX) {
          const dd = this.getNodeDispatchDescriptor(inv.dispatchDescriptorIdx);
          dependencyId = dd.dependencyId;
          nodeId = dd.nodeId;
          dispatchModel = dd.dispatchModel;
        }

        const handler =
          handlers[`${pluginId}:${methodId}`] ??
          handlers[dependencyId] ??
          handlers[nodeId] ??
          handlers[methodId] ??
          null;

        if (!handler) {
          // No host handler: linked-direct nodes run entirely inside the
          // artifact — do NOT copy their (possibly large) input frames out of
          // linear memory just to discard them (loop C.5c copy elimination;
          // mirrors the Go host's drain).
          result.handlersSkipped++;
          if (dispatchModel === "linked-direct") {
            call("dispatch_current_invocation_direct", options.frameBudget ?? 64);
            call("complete_node_invocation", nodeIndex);
            result.nodesInvoked++;
            continue;
          }
          call("complete_node_invocation", nodeIndex);
          continue;
        }

        const frames = [];
        for (let f = 0; f < inv.frameCount; f++) {
          const fd = readFrameDescriptor(inv.framesPtr + f * FRAME_DESCRIPTOR_SIZE);
          if (!fd.occupied) continue;
          const typeDescriptor = this.getTypeDescriptor(fd.typeDescriptorIdx);
          const wireFormat = fd.wireFormat === 1 ? "aligned-binary" : "flatbuffer";
          const typeRef = buildFrameTypeRef(typeDescriptor, wireFormat);
          frames.push({
            portId: readCString(fd.portIdPtr),
            bytes: fd.size > 0 && fd.offset > 0 ? bytesAt(fd.offset, fd.size) : new Uint8Array(0),
            typeRef,
            wireFormat,
            alignment: fd.alignment,
            ownership: OWNERSHIP_NAMES[fd.ownership] ?? "unknown",
            mutability: MUTABILITY_NAMES[fd.mutability] ?? "unknown",
            frameId: fd.traceToken,
            arenaGeneration: fd.ingressIndex,
            streamId: fd.streamId,
            sequence: fd.sequence,
            endOfStream: fd.endOfStream,
          });
        }

        let handlerResult;
        try {
          handlerResult = (await handler({
            nodeIndex, pluginId, methodId, dependencyId, nodeId, frames,
          })) ?? {};
        } catch (error) {
          handlerResult = { statusCode: -1, error };
        }

        const outputs = Array.isArray(handlerResult.outputs) ? handlerResult.outputs : [];
        const allocations = [];
        let framesPtr = 0;
        try {
          if (outputs.length > 0) {
            framesPtr = allocTracked(
              outputs.length * FRAME_DESCRIPTOR_SIZE,
              allocations,
              "invocation output descriptors",
            );
            outputs.forEach((out, idx) => {
              const payload =
                out.bytes instanceof Uint8Array
                  ? out.bytes
                  : new Uint8Array(out.bytes ?? []);
              const outputTypeRef = out.typeRef ?? {};
              const outputWireFormat = normalizeWireFormat(
                outputTypeRef.wireFormat ?? out.wireFormat,
              );
              let typeDescriptorIdx = FLOW_INVALID_INDEX;
              let hasOutgoingPort = false;
              for (let edgeIndex = 0; edgeIndex < this.edgeCount; edgeIndex += 1) {
                const edge = this.getEdgeDescriptor(edgeIndex);
                if (edge.fromNode !== nodeIndex || edge.fromPort !== out.portId) continue;
                hasOutgoingPort = true;
                if (!typeRefMatchesDescriptor(outputTypeRef, edge, outputWireFormat)) continue;
                typeDescriptorIdx = edgeIndex;
                break;
              }
              if (hasOutgoingPort && typeDescriptorIdx === FLOW_INVALID_INDEX) {
                throw new Error(
                  `Output frame on port "${out.portId ?? ""}" does not match the compiled exact SDS identity.`,
                );
              }
              const alignment = Number(
                out.alignment ??
                  (outputWireFormat === "aligned-binary"
                    ? outputTypeRef.requiredAlignment
                    : 1) ??
                  1,
              );
              if (!isPowerOfTwo(alignment)) {
                throw new RangeError(
                  `Frame alignment ${alignment} must be a positive power of two.`,
                );
              }
              if (
                outputWireFormat === "aligned-binary" &&
                Number(outputTypeRef.byteLength ?? 0) !== payload.length
              ) {
                throw new RangeError(
                  `Aligned frame byteLength ${outputTypeRef.byteLength ?? 0} does not match payload length ${payload.length}.`,
                );
              }
              const ownershipName = normalizeOwnership(out.ownership);
              const mutabilityName = normalizeMutability(out.mutability);
              if (mutabilityName !== "immutable" && ownershipName !== "transferred") {
                throw new Error("Mutable aligned frames require transferred ownership.");
              }
              writeFrameDescriptor(framesPtr + idx * FRAME_DESCRIPTOR_SIZE, {
                ingressIndex: call("get_current_invocation_generation") >>> 0,
                typeDescriptorIdx,
                portIdPtr: out.portId ? allocCString(out.portId, allocations) : 0,
                alignment,
                offset:
                  payload.length > 0
                    ? allocAlignedBytes(payload, alignment, allocations)
                    : 0,
                size: payload.length,
                streamId: out.streamId ?? 0,
                sequence: out.sequence ?? 0,
                traceToken: BigInt(out.frameId ?? nextExternalFrameId++),
                endOfStream: out.endOfStream === true,
                occupied: true,
                wireFormat: WireFormatCode[outputWireFormat],
                ownership: OwnershipCode[ownershipName],
                mutability: MutabilityCode[mutabilityName],
                lifetime: 1,
              });
            });
          }
          const applied = call(
            "apply_node_invocation_result",
            nodeIndex,
            handlerResult.statusCode ?? 0,
            handlerResult.backlogRemaining ?? 0,
            handlerResult.yielded ? 1 : 0,
            framesPtr,
            outputs.length,
          ) | 0;
          if (applied < 0) {
            throw new Error(`Flow runtime rejected invocation outputs (${applied}).`);
          }
        } finally {
          releaseAllocations(allocations);
          call("complete_node_invocation", nodeIndex);
        }
        result.nodesInvoked++;
      }
      return result;
    },
  };

  return host;
}
