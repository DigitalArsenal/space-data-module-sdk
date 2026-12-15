import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as flatbuffers from "flatbuffers";
import { ATM } from "spacedatastandards.org/lib/js/ATM/ATM.js";

import {
  cleanupCompilation,
  compileModuleFromSource,
} from "../src/compiler/compileModule.js";
import {
  ModuleSignatureError,
  signModuleArtifact,
  verifyModuleArtifact,
} from "../src/bundle/signing.js";
import { createSingleFileBundle } from "../src/bundle/wasm.js";
import { compileFlowProgram } from "../src/flow/flowCompiler.js";
import {
  FLOW_INVALID_INDEX,
  createFlowRuntimeHost,
  createIsomorphicFlowRuntimeHost,
  createWasmEdgeFlowRuntimeHost,
  detectWasmEdgeRuntime,
  isWasmEdgeAvailable,
} from "../src/flow/index.js";
import { normalizeManifestForSdnFlow } from "../src/flow/normalize.js";
import {
  decodePlgManifest,
  encodePlgManifest,
} from "../src/manifest/plgCodec.js";
import { extractPublicationRecordCollection } from "../src/transport/records.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_KEYPAIR = JSON.parse(
  await readFile(
    path.join(__dirname, "support", "dev-module-signing-keypair.json"),
    "utf8",
  ),
);

const ATM_SCHEMA_HASH = Object.freeze([
  0x0f, 0xef, 0xdc, 0xa4, 0xbb, 0xcb, 0x78, 0x57,
  0xe9, 0x34, 0x03, 0xdd, 0x11, 0xf2, 0x9a, 0x67,
  0x8d, 0x45, 0x4a, 0xb7, 0x1b, 0x14, 0x38, 0x57,
  0x15, 0xc5, 0x2f, 0x6a, 0x72, 0xdd, 0x77, 0xec,
]);

const ATM_IDENTITY = Object.freeze({
  schemaName: "ATM.fbs",
  fileIdentifier: "$ATM",
  schemaVersion: "1.0.2",
  schemaHash: ATM_SCHEMA_HASH,
  rootTypeName: "ATM",
});

function encodeAtm(model, year) {
  const builder = new flatbuffers.Builder(64);
  const root = ATM.createATM(builder, model, year);
  ATM.finishATMBuffer(builder, root);
  return builder.asUint8Array().slice();
}

function decodeAtm(bytes) {
  const bb = new flatbuffers.ByteBuffer(new Uint8Array(bytes));
  assert.equal(ATM.bufferHasIdentifier(bb), true, "expected $ATM file identifier");
  const atm = ATM.getRootAsATM(bb);
  return { model: atm.MODEL(), year: atm.YEAR() };
}

function atmPort(portId, required = true) {
  return {
    portId,
    required,
    minStreams: required ? 1 : 0,
    maxStreams: 1,
    acceptedTypeSets: [
      {
        setId: `${portId}-atm`,
        allowedTypes: [{ ...ATM_IDENTITY, wireFormat: "flatbuffer" }],
      },
    ],
  };
}

const ATM_PATCH_CPP = `
static bool read_atm_fields(const uint8_t *buf, uint32_t len, int8_t *out_model, int32_t *out_year) {
  if (!buf || len < 16) return false;
  if (memcmp(buf + 4, "$ATM", 4) != 0) return false;
  uint32_t root = 0;
  memcpy(&root, buf, 4);
  if (root + 4 > len) return false;
  int32_t vtable_rel = 0;
  memcpy(&vtable_rel, buf + root, 4);
  if (vtable_rel <= 0 || (uint32_t)vtable_rel > root) return false;
  uint32_t vtable = root - (uint32_t)vtable_rel;
  if (vtable + 8 > len) return false;
  uint16_t vtable_size = 0, model_off = 0, year_off = 0;
  memcpy(&vtable_size, buf + vtable, 2);
  if (vtable_size < 8) return false;
  memcpy(&model_off, buf + vtable + 4, 2);
  memcpy(&year_off, buf + vtable + 6, 2);
  *out_model = (model_off && root + model_off + 1 <= len) ? (int8_t)buf[root + model_off] : 0;
  int32_t year = 0;
  if (year_off && root + year_off + 4 <= len) memcpy(&year, buf + root + year_off, 4);
  *out_year = year;
  return true;
}

static bool patch_atm_fields(uint8_t *buf, uint32_t len, int8_t model_delta, int32_t year_delta) {
  if (!buf || len < 16) return false;
  if (memcmp(buf + 4, "$ATM", 4) != 0) return false;
  uint32_t root = 0;
  memcpy(&root, buf, 4);
  if (root + 4 > len) return false;
  int32_t vtable_rel = 0;
  memcpy(&vtable_rel, buf + root, 4);
  if (vtable_rel <= 0 || (uint32_t)vtable_rel > root) return false;
  uint32_t vtable = root - (uint32_t)vtable_rel;
  if (vtable + 8 > len) return false;
  uint16_t vtable_size = 0, model_off = 0, year_off = 0;
  memcpy(&vtable_size, buf + vtable, 2);
  if (vtable_size < 8) return false;
  memcpy(&model_off, buf + vtable + 4, 2);
  memcpy(&year_off, buf + vtable + 6, 2);
  if (!model_off || !year_off || root + model_off + 1 > len || root + year_off + 4 > len) {
    return false;
  }
  buf[root + model_off] = (uint8_t)((int8_t)buf[root + model_off] + model_delta);
  int32_t year = 0;
  memcpy(&year, buf + root + year_off, 4);
  year += year_delta;
  memcpy(buf + root + year_off, &year, 4);
  return true;
}
`;

function collectHostSnapshot(host) {
  const nodes = [];
  for (let i = 0; i < host.nodeCount; i += 1) {
    const s = host.getNodeState(i);
    nodes.push({
      invocationCount: s.invocationCount,
      consumedFrames: s.consumedFrames,
      queuedFrames: s.queuedFrames,
      backlogRemaining: s.backlogRemaining,
      lastStatus: s.lastStatus,
      ready: s.ready,
      yielded: s.yielded,
    });
  }
  const ingresses = [];
  for (let i = 0; i < host.triggerCount; i += 1) {
    ingresses.push(host.getIngressState(i));
  }
  return {
    nodes,
    ingresses,
    routing: host.getRoutingState(),
  };
}

test("Phase 4A REQ-07 E2E: native WasmEdge compiled-flow host matches V8 byte-for-byte on linked-direct and mixed isomorphic flows and enforces tamper rejections", async (t) => {
  const detected = detectWasmEdgeRuntime();
  assert.equal(
    detected.available,
    true,
    `Native WasmEdge runtime must be available: ${detected.reason}`,
  );
  assert.equal(isWasmEdgeAvailable(), true);
  assert.ok(detected.version, "WasmEdge version should be detected");

  // -------------------------------------------------------------------------
  // 1. Compile reusable linked-direct C++ module (two ATM transform methods)
  // -------------------------------------------------------------------------
  const linkedManifest = {
    pluginId: "test.wasmedge.linked-stage",
    name: "WasmEdge Linked Stage",
    version: "1.0.0",
    pluginFamily: "foundation",
    capabilities: [],
    externalInterfaces: [],
    invokeSurfaces: ["direct"],
    runtimeTargets: ["browser", "wasmedge"],
    methods: [
      {
        methodId: "stage_one",
        displayName: "Stage One",
        inputPorts: [atmPort("input", true)],
        outputPorts: [atmPort("mid", true)],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
      {
        methodId: "stage_two",
        displayName: "Stage Two",
        inputPorts: [atmPort("mid", true)],
        outputPorts: [atmPort("out", true)],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
    schemasUsed: [],
    abiVersion: 1,
  };

  const linkedCompilation = await compileModuleFromSource({
    threadModel: "single-thread",
    keepTempDir: true,
    manifest: linkedManifest,
    language: "c++",
    sourceCode: `
#include <stdint.h>
#include <string.h>
#include "space_data_module_invoke.h"
${ATM_PATCH_CPP}
static int run_stage(const char *out_port, int8_t model_delta, int32_t year_delta) {
  const plugin_input_frame_t *frame = plugin_get_input_frame(0);
  if (!frame || !frame->payload || frame->payload_length > 256) return 400;
  uint8_t buf[256];
  memcpy(buf, frame->payload, frame->payload_length);
  if (!patch_atm_fields(buf, frame->payload_length, model_delta, year_delta)) return 401;
  return plugin_push_output(out_port, "ATM.fbs", "$ATM", buf, frame->payload_length) < 0 ? 402 : 0;
}
extern "C" int stage_one(void) { return run_stage("mid", 1, 10); }
extern "C" int stage_two(void) { return run_stage("out", 2, 100); }
`,
  });
  t.after(() => cleanupCompilation(linkedCompilation));

  const linkedDependency = {
    pluginId: linkedManifest.pluginId,
    manifest: linkedManifest,
    normalized: normalizeManifestForSdnFlow(linkedManifest),
    guestLink: {
      objectBytes: linkedCompilation.guestLink.objectBytes,
      metadata: {
        symbolPrefix: linkedCompilation.guestLink.symbolPrefix,
        methodSymbols: linkedCompilation.guestLink.methodSymbols,
      },
    },
    wasmPath: linkedCompilation.outputPath,
  };

  // -------------------------------------------------------------------------
  // 2. Compile & sign linked-direct flow with committed dev ML-DSA-65 keypair
  // -------------------------------------------------------------------------
  const linkedFlowDoc = {
    programId: "test.wasmedge.linked-direct.flow",
    name: "WasmEdge Linked-Direct Flow",
    version: "1.0.0",
    nodes: [
      {
        nodeId: "stage-1",
        pluginId: linkedManifest.pluginId,
        methodId: "stage_one",
        kind: "transform",
      },
      {
        nodeId: "stage-2",
        pluginId: linkedManifest.pluginId,
        methodId: "stage_two",
        kind: "transform",
      },
      {
        nodeId: "sink",
        pluginId: "test.wasmedge.sink",
        methodId: "collect",
        kind: "sink",
      },
    ],
    edges: [
      { fromNodeId: "stage-1", fromPortId: "mid", toNodeId: "stage-2", toPortId: "mid" },
      { fromNodeId: "stage-2", fromPortId: "out", toNodeId: "sink", toPortId: "out" },
    ],
    triggers: [{ triggerId: "ingest", kind: "manual" }],
    triggerBindings: [
      { triggerId: "ingest", targetNodeId: "stage-1", targetPortId: "input" },
    ],
    requiredPlugins: [linkedManifest.pluginId],
  };

  const compiledLinkedFlow = await compileFlowProgram({
    flow: linkedFlowDoc,
    dependencies: new Map([[linkedManifest.pluginId, linkedDependency]]),
  });
  const signedLinkedFlow = await signModuleArtifact(compiledLinkedFlow.wasmBytes, {
    privateKeySeedHex: DEV_KEYPAIR.privateKeySeedHex,
    keyId: DEV_KEYPAIR.keyId,
    signatureScope: "publication",
  });
  const devSignaturePolicy = {
    trustedPublicKeys: [DEV_KEYPAIR.publicKeyHex],
    requireSignature: true,
  };

  // Run linked-direct flow on V8 and native WasmEdge and assert byte parity
  const v8LinkedHost = await createFlowRuntimeHost({
    wasmSource: signedLinkedFlow.wasmBytes,
  });
  const weLinkedHost = await createWasmEdgeFlowRuntimeHost({
    wasmSource: signedLinkedFlow.wasmBytes,
    verifySignature: devSignaturePolicy,
  });
  t.after(() => weLinkedHost.destroy());

  assert.equal(weLinkedHost.runtime, "wasmedge");
  assert.equal(weLinkedHost.wasmedgeVersion, detected.version);
  assert.equal(weLinkedHost.nodeCount, v8LinkedHost.nodeCount);
  assert.equal(weLinkedHost.edgeCount, v8LinkedHost.edgeCount);
  assert.equal(weLinkedHost.triggerCount, v8LinkedHost.triggerCount);
  assert.equal(weLinkedHost.dependencyCount, v8LinkedHost.dependencyCount);
  for (let i = 0; i < weLinkedHost.nodeCount; i += 1) {
    const weDD = weLinkedHost.getNodeDispatchDescriptor(i);
    const v8DD = v8LinkedHost.getNodeDispatchDescriptor(i);
    assert.equal(weDD.nodeId, v8DD.nodeId);
    assert.equal(weDD.pluginId, v8DD.pluginId);
    assert.equal(weDD.methodId, v8DD.methodId);
    assert.equal(weDD.dispatchModel, v8DD.dispatchModel);
  }
  for (let i = 0; i < weLinkedHost.dependencyCount; i += 1) {
    const weDep = weLinkedHost.getDependencyDescriptor(i);
    const v8Dep = v8LinkedHost.getDependencyDescriptor(i);
    assert.equal(weDep.pluginId, v8Dep.pluginId);
    assert.equal(weDep.version, v8Dep.version);
    assert.equal(weDep.sha256, v8Dep.sha256);
  }

  for (const [idx, inputAtm] of [
    encodeAtm(1, 2026),
    encodeAtm(2, 2030),
  ].entries()) {
    const v8Outputs = [];
    const weOutputs = [];
    const frame = {
      portId: "input",
      bytes: inputAtm,
      typeRef: { ...ATM_IDENTITY, wireFormat: "flatbuffer" },
      streamId: 7,
      sequence: idx + 1,
      frameId: BigInt(100 + idx),
    };

    v8LinkedHost.enqueueTriggerFrame(0, frame);
    assert.equal(v8LinkedHost.getIngressState(0).queuedFrames, 1, "a queued trigger frame counts until a node takes it");
    const v8Drain = await v8LinkedHost.drain({
      "test.wasmedge.sink:collect": ({ frames }) => {
        v8Outputs.push(...frames);
        return { statusCode: 0 };
      },
    });

    const weDrain = await weLinkedHost.run(0, frame, {
      "test.wasmedge.sink:collect": ({ frames }) => {
        weOutputs.push(...frames);
        return { statusCode: 0 };
      },
    });

    assert.deepEqual(weDrain, v8Drain, "linked-direct drain stats must match V8");
    assert.equal(weOutputs.length, 1);
    assert.equal(v8Outputs.length, 1);
    assert.deepEqual(
      weOutputs[0].bytes,
      v8Outputs[0].bytes,
      "linked-direct output FlatBuffer must be byte-identical across V8 and WasmEdge",
    );
    assert.equal(weOutputs[0].portId, v8Outputs[0].portId);
    assert.deepEqual(
      decodeAtm(weOutputs[0].bytes),
      { model: idx + 4, year: (idx === 0 ? 2026 : 2030) + 110 },
    );
    assert.deepEqual(
      collectHostSnapshot(weLinkedHost),
      collectHostSnapshot(v8LinkedHost),
      "linked-direct node/ingress/routing state must match V8",
    );
    // Stack #2458: the trigger's frame was consumed, so its ingress queued_frames is back to 0 on both hosts (the SDN
    // host warns "left N unconsumed ingress frame(s)" and resets the instance when it is not).
    assert.equal(weLinkedHost.getIngressState(0).queuedFrames, 0, "WasmEdge: ingress queued_frames 0 after the run");
    assert.equal(v8LinkedHost.getIngressState(0).queuedFrames, 0, "V8: ingress queued_frames 0 after the run");
  }

  // Verify resetState() and zero memory growth across repeated invocations
  weLinkedHost.resetState();
  v8LinkedHost.resetState();
  assert.deepEqual(
    collectHostSnapshot(weLinkedHost),
    collectHostSnapshot(v8LinkedHost),
  );
  assert.equal(weLinkedHost.getReadyNodeIndex(), FLOW_INVALID_INDEX);
  const memBefore = weLinkedHost.getMemoryByteLength();
  for (let r = 0; r < 16; r += 1) {
    await weLinkedHost.run(0, {
      portId: "input",
      bytes: encodeAtm(1, 2026 + r),
      typeRef: { ...ATM_IDENTITY, wireFormat: "flatbuffer" },
    }, {
      "test.wasmedge.sink:collect": () => ({ statusCode: 0 }),
    });
  }
  assert.equal(
    weLinkedHost.getMemoryByteLength(),
    memBefore,
    "transient WasmEdge flow frames must not leak linear memory",
  );

  // -------------------------------------------------------------------------
  // 3. Compile & sign isomorphic child + mixed linked-direct/isomorphic
  //    multi-trigger flow with signed CONFIG and hostcalls
  // -------------------------------------------------------------------------
  const isoManifest = {
    pluginId: "test.wasmedge.iso-transform",
    name: "WasmEdge Isomorphic ATM Transform",
    version: "1.0.0",
    pluginFamily: "foundation",
    capabilities: [],
    externalInterfaces: [],
    invokeSurfaces: ["direct"],
    runtimeTargets: ["browser", "wasmedge"],
    methods: [
      {
        methodId: "transform",
        displayName: "Transform ATM",
        inputPorts: [atmPort("request", true), atmPort("config", false)],
        outputPorts: [atmPort("response", true)],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
    schemasUsed: [],
    abiVersion: 1,
  };

  const isoCompilation = await compileModuleFromSource({
    threadModel: "single-thread",
    manifest: isoManifest,
    language: "c++",
    allowUndefinedImports: true,
    sourceCode: `
#include <stdint.h>
#include <string.h>
#include "space_data_module_invoke.h"
__attribute__((import_module("space_data_module_host"), import_name("call")))
extern int space_data_module_host_call(
  const char *operation_ptr,
  int operation_len,
  const char *payload_ptr,
  int payload_len
);
${ATM_PATCH_CPP}
static int32_t invocation_count = 0;
extern "C" int transform(void) {
  static const char op[] = "test.observe";
  if (space_data_module_host_call(op, (int)(sizeof(op) - 1), nullptr, 0) != 0) {
    return 410;
  }
  const int32_t req_idx = plugin_find_input_index("request", 0);
  const int32_t cfg_idx = plugin_find_input_index("config", 0);
  const plugin_input_frame_t *req =
    req_idx < 0 ? nullptr : plugin_get_input_frame((uint32_t)req_idx);
  const plugin_input_frame_t *cfg =
    cfg_idx < 0 ? nullptr : plugin_get_input_frame((uint32_t)cfg_idx);
  if (!req || !req->payload || req->payload_length > 256) return 411;
  if (!cfg || !cfg->payload) return 412;
  int8_t cfg_model = 0;
  int32_t cfg_year = 0;
  if (!read_atm_fields(cfg->payload, cfg->payload_length, &cfg_model, &cfg_year)) {
    return 413;
  }
  invocation_count += 1;
  uint8_t out_buf[256];
  memcpy(out_buf, req->payload, req->payload_length);
  if (!patch_atm_fields(out_buf, req->payload_length, cfg_model, cfg_year + invocation_count)) {
    return 414;
  }
  return plugin_push_output("response", "ATM.fbs", "$ATM", out_buf, req->payload_length) < 0 ? 415 : 0;
}
`,
  });
  t.after(() => cleanupCompilation(isoCompilation));

  const signedIsoChild = await signModuleArtifact(isoCompilation.wasmBytes, {
    privateKeySeedHex: DEV_KEYPAIR.privateKeySeedHex,
    keyId: DEV_KEYPAIR.keyId,
    signatureScope: "publication",
  });
  const isoChildSha256 = createHash("sha256")
    .update(signedIsoChild.wasmBytes)
    .digest("hex");

  const isoDependency = {
    pluginId: isoManifest.pluginId,
    manifest: isoManifest,
    normalized: normalizeManifestForSdnFlow(isoManifest),
    guestLink: null,
    wasmPath: "/not-linked/iso-transform.wasm",
    artifactBytes: signedIsoChild.wasmBytes,
    publisherRecord: {
      algorithm: "ml-dsa-65",
      keyId: DEV_KEYPAIR.keyId,
      publicKeyHex: DEV_KEYPAIR.publicKeyHex,
      developmentOnly: false,
    },
  };

  const configNodeA = encodeAtm(1, 100);
  const configNodeB = encodeAtm(2, 200);

  const mixedFlowDoc = {
    programId: "test.wasmedge.mixed-isomorphic.flow",
    name: "WasmEdge Mixed Linked + Isomorphic Flow",
    version: "1.0.0",
    nodes: [
      {
        nodeId: "pre",
        pluginId: linkedManifest.pluginId,
        methodId: "stage_one",
        kind: "transform",
      },
      {
        nodeId: "iso-a",
        pluginId: isoManifest.pluginId,
        methodId: "transform",
        kind: "transform",
        dispatchModel: "isomorphic",
        config: configNodeA,
        artifact: {
          path: "nodes/iso-a/module.wasm",
          sha256: isoChildSha256,
          publisher: "nodes/iso-a/publisher.json",
        },
      },
      {
        nodeId: "iso-b",
        pluginId: isoManifest.pluginId,
        methodId: "transform",
        kind: "transform",
        dispatchModel: "isomorphic",
        config: configNodeB,
        artifact: {
          path: "nodes/iso-b/module.wasm",
          sha256: isoChildSha256,
          publisher: "nodes/iso-b/publisher.json",
        },
      },
      {
        nodeId: "sink-a",
        pluginId: "test.wasmedge.sink-a",
        methodId: "collect",
        kind: "sink",
      },
      {
        nodeId: "sink-b",
        pluginId: "test.wasmedge.sink-b",
        methodId: "collect",
        kind: "sink",
      },
    ],
    edges: [
      { fromNodeId: "pre", fromPortId: "mid", toNodeId: "iso-a", toPortId: "request" },
      { fromNodeId: "iso-a", fromPortId: "response", toNodeId: "sink-a", toPortId: "response" },
      { fromNodeId: "iso-a", fromPortId: "response", toNodeId: "iso-b", toPortId: "request" },
      { fromNodeId: "iso-b", fromPortId: "response", toNodeId: "sink-b", toPortId: "response" },
    ],
    triggers: [
      { triggerId: "primary", kind: "manual" },
      { triggerId: "direct-b", kind: "manual" },
      { triggerId: "tamper-config", kind: "manual" },
    ],
    triggerBindings: [
      { triggerId: "primary", targetNodeId: "pre", targetPortId: "input" },
      { triggerId: "direct-b", targetNodeId: "iso-b", targetPortId: "request" },
      { triggerId: "tamper-config", targetNodeId: "iso-a", targetPortId: "config" },
    ],
    requiredPlugins: [linkedManifest.pluginId, isoManifest.pluginId],
  };

  const compiledMixedFlow = await compileFlowProgram({
    flow: mixedFlowDoc,
    dependencies: new Map([
      [linkedManifest.pluginId, linkedDependency],
      [isoManifest.pluginId, isoDependency],
    ]),
    allowTestSigner: true,
  });
  const signedMixedFlow = await signModuleArtifact(compiledMixedFlow.wasmBytes, {
    privateKeySeedHex: DEV_KEYPAIR.privateKeySeedHex,
    keyId: DEV_KEYPAIR.keyId,
    signatureScope: "publication",
  });

  // -------------------------------------------------------------------------
  // 4. Execute identical mixed flow + multi-trigger binary FlatBuffer inputs
  //    on V8 (`createIsomorphicFlowRuntimeHost`) and native WasmEdge
  //    (`createWasmEdgeFlowRuntimeHost`), asserting byte-for-byte parity
  // -------------------------------------------------------------------------
  const v8Hostcalls = [];
  const weHostcalls = [];

  const v8MixedHost = await createIsomorphicFlowRuntimeHost({
    wasmSource: signedMixedFlow.wasmBytes,
    verifySignature: devSignaturePolicy,
    children: [
      {
        pluginId: isoManifest.pluginId,
        wasmSource: signedIsoChild.wasmBytes,
        manifest: isoManifest,
        verifySignature: devSignaturePolicy,
        hostcallDispatch(operation, params) {
          v8Hostcalls.push({ operation, params });
          return { accepted: true };
        },
      },
    ],
  });
  t.after(() => v8MixedHost.destroy());

  const weMixedHost = await createWasmEdgeFlowRuntimeHost({
    wasmSource: signedMixedFlow.wasmBytes,
    verifySignature: devSignaturePolicy,
    children: [
      {
        pluginId: isoManifest.pluginId,
        wasmSource: signedIsoChild.wasmBytes,
        manifest: isoManifest,
        verifySignature: devSignaturePolicy,
        hostcallDispatch(operation, params) {
          weHostcalls.push({ operation, params });
          return { accepted: true };
        },
      },
    ],
  });
  t.after(() => weMixedHost.destroy());

  // Confirm isolated per-node child records on native WasmEdge
  const weChildA = weMixedHost.children.get("iso-a");
  const weChildB = weMixedHost.children.get("iso-b");
  assert.ok(weChildA && weChildB);
  assert.notEqual(
    weChildA.harness.instanceId,
    weChildB.harness.instanceId,
    "iso-a and iso-b must run in separate WasmEdge module instances",
  );
  assert.equal(weChildA.sha256, isoChildSha256);
  assert.equal(weChildB.sha256, isoChildSha256);
  assert.deepEqual(weChildA.config, configNodeA);
  assert.deepEqual(weChildB.config, configNodeB);

  const runMixedTrigger = async (host, triggerIndex, portId, payload, frameId) => {
    const sinkFrames = new Map();
    host.enqueueTriggerFrame(triggerIndex, {
      portId,
      bytes: payload,
      typeRef: { ...ATM_IDENTITY, wireFormat: "flatbuffer" },
      frameId,
    });
    const drainResult = await host.drain({
      handlers: {
        "test.wasmedge.sink-a:collect": ({ frames }) => {
          sinkFrames.set("sink-a", frames.map((f) => f.bytes));
          return { statusCode: 0 };
        },
        "test.wasmedge.sink-b:collect": ({ frames }) => {
          sinkFrames.set("sink-b", frames.map((f) => f.bytes));
          return { statusCode: 0 };
        },
      },
    });
    return { drainResult, sinkFrames };
  };

  // Trigger 0 ("primary"): pre (+1/+10) -> iso-a (+1/+101) -> iso-b (+2/+201)
  const trigger0Input = encodeAtm(1, 2000);
  const v8Run0 = await runMixedTrigger(v8MixedHost, 0, "input", trigger0Input, 1n);
  const weRun0 = await runMixedTrigger(weMixedHost, 0, "input", trigger0Input, 1n);

  assert.deepEqual(weRun0.drainResult, v8Run0.drainResult);
  assert.deepEqual(
    weRun0.sinkFrames.get("sink-a"),
    v8Run0.sinkFrames.get("sink-a"),
    "Trigger 0 sink-a FlatBuffer bytes must match V8 byte-for-byte",
  );
  assert.deepEqual(
    weRun0.sinkFrames.get("sink-b"),
    v8Run0.sinkFrames.get("sink-b"),
    "Trigger 0 sink-b FlatBuffer bytes must match V8 byte-for-byte",
  );
  assert.deepEqual(decodeAtm(weRun0.sinkFrames.get("sink-a")[0]), {
    model: 1 + 1 + 1,
    year: 2000 + 10 + 100 + 1,
  });
  assert.deepEqual(decodeAtm(weRun0.sinkFrames.get("sink-b")[0]), {
    model: 1 + 1 + 1 + 2,
    year: 2000 + 10 + 100 + 1 + 200 + 1,
  });
  assert.deepEqual(
    collectHostSnapshot(weMixedHost),
    collectHostSnapshot(v8MixedHost),
    "Trigger 0 host runtime states must match V8",
  );

  // Trigger 1 ("direct-b"): routes directly to iso-b (invocation_count is now 2!) -> sink-b
  const trigger1Input = encodeAtm(3, 3000);
  const v8Run1 = await runMixedTrigger(v8MixedHost, 1, "request", trigger1Input, 2n);
  const weRun1 = await runMixedTrigger(weMixedHost, 1, "request", trigger1Input, 2n);

  assert.deepEqual(weRun1.drainResult, v8Run1.drainResult);
  assert.equal(weRun1.sinkFrames.has("sink-a"), false);
  assert.deepEqual(
    weRun1.sinkFrames.get("sink-b"),
    v8Run1.sinkFrames.get("sink-b"),
    "Trigger 1 sink-b FlatBuffer bytes must match V8 byte-for-byte",
  );
  assert.deepEqual(decodeAtm(weRun1.sinkFrames.get("sink-b")[0]), {
    model: 3 + 2,
    year: 3000 + 200 + 2,
  });
  assert.deepEqual(
    collectHostSnapshot(weMixedHost),
    collectHostSnapshot(v8MixedHost),
    "Trigger 1 multi-trigger host runtime states must match V8",
  );
  assert.deepEqual(weHostcalls, v8Hostcalls);
  assert.equal(weHostcalls.length, 3);

  // Stack #2458: ingress queued_frames counts a trigger's frames until a node takes them. Every frame of triggers 0
  // and 1 was consumed: 0 on both hosts. A frame that cannot run (iso-a's optional config without its required
  // request) stays counted, the same on both, until resetState.
  const ingressQueued = (host) => collectHostSnapshot(host).ingresses.map((s) => s.queuedFrames);
  assert.deepEqual(ingressQueued(weMixedHost), [0, 0, 0], "WasmEdge: every consumed trigger frame leaves queued_frames 0");
  assert.deepEqual(ingressQueued(v8MixedHost), [0, 0, 0], "V8: every consumed trigger frame leaves queued_frames 0");
  const stalledConfig = {
    portId: "config",
    bytes: encodeAtm(9, 9999),
    typeRef: { ...ATM_IDENTITY, wireFormat: "flatbuffer" },
    frameId: 600n,
  };
  for (const host of [v8MixedHost, weMixedHost]) {
    host.enqueueTriggerFrame(2, stalledConfig);
    await host.drain({
      handlers: {
        "test.wasmedge.sink-a:collect": () => ({ statusCode: 0 }),
        "test.wasmedge.sink-b:collect": () => ({ statusCode: 0 }),
      },
    });
  }
  assert.deepEqual(ingressQueued(weMixedHost), [0, 0, 1], "WasmEdge: a frame no node could take stays counted");
  assert.deepEqual(collectHostSnapshot(weMixedHost), collectHostSnapshot(v8MixedHost), "stalled residue state must match V8");
  weMixedHost.resetState();
  v8MixedHost.resetState();
  assert.deepEqual(ingressQueued(weMixedHost), [0, 0, 0]);
  assert.deepEqual(collectHostSnapshot(weMixedHost), collectHostSnapshot(v8MixedHost));

  // -------------------------------------------------------------------------
  // 5. Negative tamper rejections on native WasmEdge
  // -------------------------------------------------------------------------

  // 5a. Child artifact SHA-256 mismatch refused
  const tamperedChildBytes = signedIsoChild.wasmBytes.slice();
  tamperedChildBytes[tamperedChildBytes.length - 12] ^= 0xff;
  await assert.rejects(
    createWasmEdgeFlowRuntimeHost({
      wasmSource: signedMixedFlow.wasmBytes,
      verifySignature: devSignaturePolicy,
      children: [
        {
          pluginId: isoManifest.pluginId,
          wasmSource: tamperedChildBytes,
          manifest: isoManifest,
          verifySignature: devSignaturePolicy,
        },
      ],
    }).then((unexpected) => unexpected.destroy()),
    /hash mismatch/i,
    "Child SHA-256 mismatch must be refused",
  );

  // 5b. Untrusted parent ML-DSA-65 signature refused
  const wrongPublicKey = "00".repeat(1952);
  await assert.rejects(
    createWasmEdgeFlowRuntimeHost({
      wasmSource: signedMixedFlow.wasmBytes,
      verifySignature: {
        trustedPublicKeys: [wrongPublicKey],
        requireSignature: true,
      },
      children: [
        {
          pluginId: isoManifest.pluginId,
          wasmSource: signedIsoChild.wasmBytes,
          manifest: isoManifest,
          verifySignature: devSignaturePolicy,
        },
      ],
    }).then((unexpected) => unexpected.destroy()),
    (error) =>
      error instanceof ModuleSignatureError && error.code === "untrusted_signer",
    "Untrusted parent ML-DSA-65 signature must be refused",
  );

  // 5c. Tampered parent artifact signature refused
  const tamperedParentBytes = signedMixedFlow.wasmBytes.slice();
  tamperedParentBytes[16] ^= 0x55;
  await assert.rejects(
    createWasmEdgeFlowRuntimeHost({
      wasmSource: tamperedParentBytes,
      verifySignature: devSignaturePolicy,
      children: [
        {
          pluginId: isoManifest.pluginId,
          wasmSource: signedIsoChild.wasmBytes,
          manifest: isoManifest,
          verifySignature: devSignaturePolicy,
        },
      ],
    }).then((unexpected) => unexpected.destroy()),
    (error) => error instanceof ModuleSignatureError,
    "Tampered parent ML-DSA-65 signature must be refused",
  );

  // 5d. Tampered parent trailer manifest (unsigned CONFIG override) refused
  const signedTrailer = extractPublicationRecordCollection(
    signedMixedFlow.wasmBytes,
  );
  const trailerManifest = decodePlgManifest(
    new Uint8Array(
      signedTrailer.mbl.entries.find((e) => e.entryId === "manifest").payload,
    ),
  );
  const trailerIsoA = trailerManifest.flowNodes.find((n) => n.nodeId === "iso-a");
  trailerIsoA.config = encodeAtm(9, 999);
  const alteredParentFlow = (
    await createSingleFileBundle({
      wasmBytes: new Uint8Array(signedTrailer.payloadBytes),
      manifestBytes: encodePlgManifest(trailerManifest),
      signature: signedMixedFlow.signature,
    })
  ).wasmBytes;
  assert.equal(
    (await verifyModuleArtifact(alteredParentFlow, devSignaturePolicy)).verified,
    true,
  );
  await assert.rejects(
    createWasmEdgeFlowRuntimeHost({
      wasmSource: alteredParentFlow,
      verifySignature: devSignaturePolicy,
      children: [
        {
          pluginId: isoManifest.pluginId,
          wasmSource: signedIsoChild.wasmBytes,
          manifest: isoManifest,
          verifySignature: devSignaturePolicy,
        },
      ],
    }).then((unexpected) => unexpected.destroy()),
    (error) =>
      error instanceof ModuleSignatureError &&
      error.code === "trailer_manifest_mismatch",
    "Tampered unsigned parent trailer manifest must be refused",
  );

  // 5e. Untrusted child ML-DSA-65 signature refused (even when SHA-256 matches)
  await assert.rejects(
    createWasmEdgeFlowRuntimeHost({
      wasmSource: signedMixedFlow.wasmBytes,
      verifySignature: devSignaturePolicy,
      children: [
        {
          pluginId: isoManifest.pluginId,
          wasmSource: signedIsoChild.wasmBytes,
          manifest: isoManifest,
          verifySignature: {
            trustedPublicKeys: [wrongPublicKey],
            requireSignature: true,
          },
        },
      ],
    }).then((unexpected) => unexpected.destroy()),
    (error) =>
      error instanceof ModuleSignatureError && error.code === "untrusted_signer",
    "Untrusted child ML-DSA-65 signature must be refused",
  );

  // 5f. Missing isomorphic child artifact refused
  await assert.rejects(
    createWasmEdgeFlowRuntimeHost({
      wasmSource: signedMixedFlow.wasmBytes,
      verifySignature: devSignaturePolicy,
      children: [],
    }).then((unexpected) => unexpected.destroy()),
    /missing exact isomorphic child artifact/i,
    "Missing isomorphic child artifact must be refused",
  );

  // 5g. Custom handler attempting to override node-scoped isomorphic dispatch refused
  await assert.rejects(
    weMixedHost.drain({
      handlers: {
        [`${isoManifest.pluginId}:transform`]: () => ({ statusCode: 0 }),
      },
    }),
    /cannot override node-scoped isomorphic dispatch/i,
  );

  // 5h. Invocation attempting to override signed node CONFIG refused
  const beforeOverrideHostcalls = weHostcalls.length;
  weMixedHost.enqueueTriggerFrame(2, {
    portId: "config",
    bytes: encodeAtm(9, 9999),
    typeRef: { ...ATM_IDENTITY, wireFormat: "flatbuffer" },
    frameId: 500n,
  });
  weMixedHost.enqueueTriggerFrame(0, {
    portId: "input",
    bytes: encodeAtm(1, 2000),
    typeRef: { ...ATM_IDENTITY, wireFormat: "flatbuffer" },
    frameId: 501n,
  });
  await assert.rejects(
    weMixedHost.drain({
      handlers: {
        "test.wasmedge.sink-a:collect": () => ({ statusCode: 0 }),
        "test.wasmedge.sink-b:collect": () => ({ statusCode: 0 }),
      },
    }),
    /cannot override its signed CONFIG input/i,
    "Invocation attempting to override signed node CONFIG must be refused",
  );
  assert.equal(
    weHostcalls.length,
    beforeOverrideHostcalls,
    "Child WASM must never be invoked when a frame attempts to override signed CONFIG",
  );
});
