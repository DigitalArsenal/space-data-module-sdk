/**
 * Shared browser-safe ABI constants, descriptor codecs, and isomorphic node
 * binding helpers used by both the V8 flow hosts (`flowRuntimeHost.js`,
 * `isomorphicFlowHost.js`) and the native WasmEdge flow host
 * (`wasmedgeFlowHost.js`).
 *
 * One authoritative home so the V8 and WasmEdge hosts never drift on struct
 * offsets, wire-format normalization, or signed-CONFIG invariants.
 */

import { decodePlgManifest } from "../manifest/plgCodec.js";
import {
  isPayloadSchemaHashValid,
  normalizePayloadSchemaHash,
} from "../manifest/typeRefs.js";

export const FLOW_INVALID_INDEX = 0xffffffff;

export const FRAME_DESCRIPTOR_SIZE = 48;
export const INVOCATION_DESCRIPTOR_SIZE = 24;
export const DISPATCH_DESCRIPTOR_SIZE = 60;
export const DEPENDENCY_DESCRIPTOR_SIZE = 72;
export const EDGE_DESCRIPTOR_SIZE = 68;
export const DESCRIPTOR_ABI_GENERATION = 2;
export const NODE_STATE_SIZE = 32;
export const INGRESS_STATE_SIZE = 24;
export const ROUTING_STATE_SIZE = 32;

export const WireFormatCode = Object.freeze({
  flatbuffer: 0,
  "aligned-binary": 1,
});

export const OwnershipCode = Object.freeze({
  "host-owned": 0,
  "plugin-owned": 1,
  transferred: 2,
});

export const MutabilityCode = Object.freeze({
  immutable: 0,
  mutable: 1,
  "single-writer-mutable": 1,
  "append-only": 2,
});

export const OWNERSHIP_NAMES = Object.freeze([
  "host-owned",
  "plugin-owned",
  "transferred",
]);

export const MUTABILITY_NAMES = Object.freeze([
  "immutable",
  "single-writer-mutable",
  "append-only",
]);

export function normalizeWireFormat(value) {
  const normalized = String(value ?? "").toLowerCase().replace(/_/g, "-");
  if (value === 1 || normalized === "aligned-binary") return "aligned-binary";
  if (
    value === 0 ||
    value === undefined ||
    value === null ||
    normalized === "" ||
    normalized === "flatbuffer"
  ) {
    return "flatbuffer";
  }
  throw new TypeError(`Unsupported frame wire format: ${String(value)}.`);
}

export function normalizeOwnership(value) {
  const normalized = String(value ?? "host-owned")
    .toLowerCase()
    .replace(/_/g, "-");
  if (
    value === 1 ||
    normalized === "plugin-owned" ||
    normalized === "producer-owned"
  ) {
    return "plugin-owned";
  }
  if (value === 2 || normalized === "transferred" || normalized === "shared") {
    return "transferred";
  }
  if (value === 0 || normalized === "host-owned" || normalized === "borrowed") {
    return "host-owned";
  }
  throw new TypeError(`Unsupported frame ownership: ${String(value)}.`);
}

export function normalizeMutability(value) {
  const normalized = String(value ?? "immutable")
    .toLowerCase()
    .replace(/_/g, "-");
  if (value === 2 || normalized === "append-only") return "append-only";
  if (
    value === 1 ||
    normalized === "mutable" ||
    normalized === "single-writer-mutable"
  ) {
    return "single-writer-mutable";
  }
  if (value === 0 || normalized === "immutable") return "immutable";
  throw new TypeError(`Unsupported frame mutability: ${String(value)}.`);
}

export function isPowerOfTwo(value) {
  return (
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 0xffff &&
    (value & (value - 1)) === 0
  );
}

export function bytesEqual(left, right) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function typeRefMatchesDescriptor(typeRef = {}, descriptor, wireFormat) {
  if (typeRef.schemaName && typeRef.schemaName !== descriptor.schemaName) {
    return false;
  }
  if (
    typeRef.fileIdentifier &&
    typeRef.fileIdentifier !== descriptor.fileIdentifier
  ) {
    return false;
  }
  if (
    typeRef.rootTypeName &&
    typeRef.rootTypeName !== descriptor.rootTypeName
  ) {
    return false;
  }
  if (
    typeRef.schemaVersion &&
    typeRef.schemaVersion !== descriptor.schemaVersion
  ) {
    return false;
  }

  const schemaHashInput = typeRef.schemaHash;
  if (schemaHashInput !== undefined && schemaHashInput !== null) {
    if (!isPayloadSchemaHashValid(schemaHashInput)) return false;
    const schemaHash = normalizePayloadSchemaHash(schemaHashInput);
    if (
      schemaHash?.length > 0 &&
      !bytesEqual(schemaHash, descriptor.schemaHash)
    ) {
      return false;
    }
  }

  if (wireFormat === "aligned-binary") {
    if (!descriptor.alignedEligible) return false;
    if (Number(typeRef.byteLength ?? 0) !== descriptor.alignedByteLength) {
      return false;
    }
    if (
      Number(typeRef.requiredAlignment ?? 0) !==
      descriptor.alignedRequiredAlignment
    ) {
      return false;
    }
    if (
      typeRef.fixedStringLength !== undefined &&
      Number(typeRef.fixedStringLength) !== descriptor.alignedFixedStringLength
    ) {
      return false;
    }
  }
  return true;
}

export function assertDescriptorAbiGeneration(generation) {
  if (generation === DESCRIPTOR_ABI_GENERATION) return;
  throw new Error(
    `flow artifact descriptor ABI generation ${generation} does not match this host's ` +
      `${DESCRIPTOR_ABI_GENERATION}. Its edge descriptors are a different size, so reading ` +
      "them here would return silently wrong types, ports and layouts. Recompile the flow " +
      "with this SDK (v1 carries no back-compat shim for descriptor layouts).",
  );
}

const REC_TRAILER_FOOTER_LENGTH = 8;
const REC_TRAILER_MAGIC = [0x24, 0x52, 0x45, 0x43]; // "$REC"

export function stripPublicationTrailer(bytes) {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length < REC_TRAILER_FOOTER_LENGTH
  ) {
    return bytes;
  }
  const footer = bytes.length - REC_TRAILER_FOOTER_LENGTH;
  for (let i = 0; i < 4; i += 1) {
    if (bytes[footer + 4 + i] !== REC_TRAILER_MAGIC[i]) return bytes;
  }
  const recLength =
    (bytes[footer] |
      (bytes[footer + 1] << 8) |
      (bytes[footer + 2] << 16) |
      (bytes[footer + 3] << 24)) >>>
    0;
  const payloadLength = footer - recLength;
  if (recLength === 0 || payloadLength < 0) return bytes;
  return bytes.subarray(0, payloadLength);
}

export function writeFrameDescriptorToDataView(v, ptr, frame) {
  v.setUint32(ptr + 0, frame.ingressIndex ?? 0, true);
  v.setUint32(ptr + 4, frame.typeDescriptorIdx ?? FLOW_INVALID_INDEX, true);
  v.setUint32(ptr + 8, frame.portIdPtr ?? 0, true);
  v.setUint32(ptr + 12, frame.alignment ?? 1, true);
  v.setUint32(ptr + 16, frame.offset ?? 0, true);
  v.setUint32(ptr + 20, frame.size ?? 0, true);
  v.setUint32(ptr + 24, frame.streamId ?? 0, true);
  v.setUint32(ptr + 28, frame.sequence ?? 0, true);
  v.setBigUint64(ptr + 32, BigInt(frame.traceToken ?? 0), true);
  v.setUint8(ptr + 40, frame.endOfStream ? 1 : 0);
  v.setUint8(ptr + 41, frame.occupied === false ? 0 : 1);
  v.setUint8(ptr + 42, frame.wireFormat ?? 0);
  v.setUint8(ptr + 43, frame.ownership ?? 0);
  v.setUint8(ptr + 44, frame.mutability ?? 0);
  v.setUint8(ptr + 45, frame.lifetime ?? 0);
  v.setUint16(ptr + 46, 0, true);
}

export function readFrameDescriptorFromDataView(v, ptr) {
  return {
    ingressIndex: v.getUint32(ptr + 0, true),
    typeDescriptorIdx: v.getUint32(ptr + 4, true),
    portIdPtr: v.getUint32(ptr + 8, true),
    alignment: v.getUint32(ptr + 12, true),
    offset: v.getUint32(ptr + 16, true),
    size: v.getUint32(ptr + 20, true),
    streamId: v.getUint32(ptr + 24, true),
    sequence: v.getUint32(ptr + 28, true),
    traceToken: v.getBigUint64(ptr + 32, true),
    endOfStream: v.getUint8(ptr + 40) !== 0,
    occupied: v.getUint8(ptr + 41) !== 0,
    wireFormat: v.getUint8(ptr + 42),
    ownership: v.getUint8(ptr + 43),
    mutability: v.getUint8(ptr + 44),
    lifetime: v.getUint8(ptr + 45),
  };
}

export function readU32FieldsFromDataView(v, ptr, names) {
  const out = {};
  for (let i = 0; i < names.length; i += 1) {
    out[names[i]] = v.getUint32(ptr + i * 4, true);
  }
  return out;
}

export function buildFrameTypeRef(typeDescriptor, wireFormat) {
  if (!typeDescriptor) return null;
  return {
    schemaName: typeDescriptor.schemaName,
    fileIdentifier: typeDescriptor.fileIdentifier,
    ...(typeDescriptor.schemaVersion
      ? { schemaVersion: typeDescriptor.schemaVersion }
      : {}),
    ...(typeDescriptor.schemaHash.length > 0
      ? { schemaHash: typeDescriptor.schemaHash }
      : {}),
    rootTypeName: typeDescriptor.rootTypeName,
    wireFormat,
    ...(wireFormat === "aligned-binary"
      ? {
          byteLength: typeDescriptor.alignedByteLength,
          ...(typeDescriptor.alignedFixedStringLength > 0
            ? { fixedStringLength: typeDescriptor.alignedFixedStringLength }
            : {}),
          requiredAlignment: typeDescriptor.alignedRequiredAlignment,
        }
      : {}),
  };
}

export const NODE_DISPATCH_DESCRIPTOR_FIELDS = Object.freeze([
  "nodeIdPtr",
  "nodeIndex",
  "dependencyIdPtr",
  "dependencyIndex",
  "pluginIdPtr",
  "methodIdPtr",
  "dispatchModelPtr",
  "entrypointPtr",
  "manifestBytesSymbolPtr",
  "manifestSizeSymbolPtr",
  "initSymbolPtr",
  "destroySymbolPtr",
  "mallocSymbolPtr",
  "freeSymbolPtr",
  "streamInvokeSymbolPtr",
]);

export const DEPENDENCY_DESCRIPTOR_FIELDS = Object.freeze([
  "dependencyIdPtr",
  "pluginIdPtr",
  "versionPtr",
  "sha256Ptr",
  "signaturePtr",
  "signerPublicKeyPtr",
  "entrypointPtr",
  "manifestBytesSymbolPtr",
  "manifestSizeSymbolPtr",
  "initSymbolPtr",
  "destroySymbolPtr",
  "mallocSymbolPtr",
  "freeSymbolPtr",
  "streamInvokeSymbolPtr",
  "wasmBytesPtr",
  "wasmSize",
  "manifestBytesPtr",
  "manifestSize",
]);

export const EDGE_DESCRIPTOR_FIELDS = Object.freeze([
  "fromNode",
  "fromPortPtr",
  "toNode",
  "toPortPtr",
  "schemaNamePtr",
  "fileIdentifierPtr",
  "schemaVersionPtr",
  "schemaHashPtr",
  "schemaHashSize",
  "rootTypeNamePtr",
  "canonicalFallbackAvailable",
  "alignedEligible",
  "alignedLayoutFields",
  "alignedByteLength",
  "alignedFixedStringLength",
  "alignedRequiredAlignment",
  "opaque",
]);

export const INVOCATION_DESCRIPTOR_FIELDS = Object.freeze([
  "nodeIndex",
  "dispatchDescriptorIdx",
  "pluginIdPtr",
  "methodIdPtr",
  "framesPtr",
  "frameCount",
]);

export function exactArtifactBytes(source) {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  if (Array.isArray(source)) return new Uint8Array(source);
  throw new TypeError(
    "Isomorphic artifacts and PLG byte vectors must be exact Uint8Array-compatible bytes.",
  );
}

export function normalizePluginId(value) {
  const pluginId = String(value ?? "").trim();
  if (!pluginId) throw new TypeError("Isomorphic child pluginId is required.");
  return pluginId;
}

export function normalizeNodeId(value) {
  const nodeId = String(value ?? "").trim();
  if (!nodeId) throw new TypeError("Isomorphic flow nodeId is required.");
  return nodeId;
}

export function decodeCanonicalPlg(bytes, description) {
  try {
    return decodePlgManifest(bytes);
  } catch (error) {
    throw new Error(
      `${description} is not a decodable canonical PLG manifest: ${error?.message ?? error}`,
    );
  }
}

export function flowManifestNodes(manifest) {
  const nodes = new Map();
  for (const node of manifest?.flowNodes ?? []) {
    const nodeId = normalizeNodeId(node?.nodeId);
    if (nodes.has(nodeId)) {
      throw new Error(`Flow PLG declares duplicate node "${nodeId}".`);
    }
    nodes.set(nodeId, {
      nodeId,
      pluginId: normalizePluginId(node?.pluginId),
      config:
        node?.config === undefined || node?.config === null
          ? new Uint8Array(0)
          : exactArtifactBytes(node.config).slice(),
    });
  }
  return nodes;
}

export function canonicalConfigInput(manifest, methodId, nodeId) {
  const method = (manifest?.methods ?? []).find(
    (candidate) => candidate?.methodId === methodId,
  );
  const port = (method?.inputPorts ?? []).find(
    (candidate) => candidate?.portId === "config",
  );
  if (!port) {
    throw new Error(
      `Isomorphic node "${nodeId}" has signed CONFIG bytes, but child method "${methodId}" declares no generic config input port.`,
    );
  }
  const canonicalType = (port.acceptedTypeSets ?? [])
    .flatMap((typeSet) => typeSet?.allowedTypes ?? [])
    .find((typeRef) => {
      const wireFormat = String(typeRef?.wireFormat ?? "flatbuffer")
        .trim()
        .toLowerCase()
        .replace(/_/g, "-");
      return wireFormat === "flatbuffer";
    });
  if (!canonicalType) {
    throw new Error(
      `Isomorphic node "${nodeId}" config input has no canonical FlatBuffer representation.`,
    );
  }
  return {
    portId: port.portId,
    typeRef: { ...canonicalType, wireFormat: "flatbuffer" },
  };
}

export function configRequestFrame(configInput, config) {
  return {
    portId: configInput.portId,
    typeRef: configInput.typeRef,
    wireFormat: "flatbuffer",
    payload: config.slice(),
    ownership: "host-owned",
    mutability: "immutable",
  };
}

export function frameU32(value, label) {
  const numeric = Number(value ?? 0);
  if (!Number.isSafeInteger(numeric) || numeric < 0 || numeric > 0xffffffff) {
    throw new RangeError(`${label} must fit an unsigned 32-bit integer.`);
  }
  return numeric;
}

export function childRequestFrame(frame) {
  if (frame?.wireFormat === "aligned-binary") {
    throw new Error(
      "Separate isomorphic child instances require canonical FlatBuffer fallback; aligned frames need a proven shared arena.",
    );
  }
  return {
    portId: frame.portId,
    typeRef: frame.typeRef,
    payload: frame.bytes,
    streamId: frameU32(frame.streamId, "Input streamId"),
    sequence: frameU32(frame.sequence, "Input sequence"),
    endOfStream: frame.endOfStream,
    frameId: frame.frameId,
    ownership: "host-owned",
    mutability: "immutable",
  };
}

export function flowOutputFrame(frame) {
  const wireFormat =
    frame?.typeRef?.wireFormat ?? frame?.wireFormat ?? "flatbuffer";
  if (wireFormat === "aligned-binary") {
    throw new Error(
      "Separate isomorphic child instances must emit canonical FlatBuffer fallback unless a shared arena is proven.",
    );
  }
  return {
    portId: frame.portId,
    typeRef: frame.typeRef,
    bytes: frame.payload,
    wireFormat,
    streamId: frameU32(frame.streamId, "Output streamId"),
    sequence: frameU32(frame.sequence, "Output sequence"),
    endOfStream: frame.endOfStream,
    frameId: frame.frameId,
    ownership: "host-owned",
    mutability: "immutable",
  };
}
