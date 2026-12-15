// Flow ingress queued_frames, end to end (stack #2458): ONE compiled flow, three hosts.
//
//   A trigger's FlowIngressRuntimeState.queued_frames counts the frames it put in node queues until an invocation
//   takes them. The SDN host reads it after every timer and HTTP run: non-zero means "left N unconsumed ingress
//   frame(s)", logged as a warning, and the instance is reset. Before the fix the counter only ever grew, so every
//   run warned and reset.
//
//   The SDK compiler builds a linked-direct module (methods pass: in -> out; join: in + aux -> out), and the flow
//   compiler links it into one flow: trigger "fanout" -> pass-a.in and pass-b.in (two bindings), trigger "half" ->
//   join.in (join also needs aux, so that frame cannot run), every out -> a host sink. The same signed flow runs on:
//     - browser: Chromium headless shell, the SDK's browser flow host (createFlowRuntimeHost from src/flow/browser.js);
//     - V8: the same host in Node;
//     - WasmEdge: the SDK's native flow host (createWasmEdgeFlowRuntimeHost).
//   Script: a fanout frame (queued 2 -> drained 0), a frameless fanout fire (the SDN's EnqueueTrigger path; queued 2 ->
//   0), a half frame (queued 1 -> still 1: residue no node could take), resetState (0).
//
//   Asserted: queued_frames after each step as above; every lane's node/ingress/routing state and sink bytes identical
//   (browser == V8 == WasmEdge).
//
//   node scripts/e2e/flow-ingress-queued.mjs
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import * as flatbuffers from "flatbuffers";
import { chromium } from "playwright-core";
import { ATM } from "spacedatastandards.org/lib/js/ATM/ATM.js";

import { signModuleArtifact } from "../../src/bundle/signing.js";
import { cleanupCompilation, compileModuleFromSource } from "../../src/compiler/compileModule.js";
import { compileFlowProgram } from "../../src/flow/flowCompiler.js";
import { createFlowRuntimeHost, createWasmEdgeFlowRuntimeHost, detectWasmEdgeRuntime } from "../../src/flow/index.js";
import { normalizeManifestForSdnFlow } from "../../src/flow/normalize.js";
import { resolveHeadlessShell } from "../../src/testing/headlessShell.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const DEV_KEYPAIR = JSON.parse(await fs.readFile(path.join(root, "test", "support", "dev-module-signing-keypair.json"), "utf8"));
const ATM_IDENTITY = {
  schemaName: "ATM.fbs",
  fileIdentifier: "$ATM",
  schemaVersion: "1.0.2",
  schemaHash: [
    0x0f, 0xef, 0xdc, 0xa4, 0xbb, 0xcb, 0x78, 0x57, 0xe9, 0x34, 0x03, 0xdd, 0x11, 0xf2, 0x9a, 0x67,
    0x8d, 0x45, 0x4a, 0xb7, 0x1b, 0x14, 0x38, 0x57, 0x15, 0xc5, 0x2f, 0x6a, 0x72, 0xdd, 0x77, 0xec,
  ],
  rootTypeName: "ATM",
};
const atmPort = (portId) => ({
  portId, required: true, minStreams: 1, maxStreams: 1,
  acceptedTypeSets: [{ setId: `${portId}-atm`, allowedTypes: [{ ...ATM_IDENTITY, wireFormat: "flatbuffer" }] }],
});
const encodeAtm = (model, year) => {
  const builder = new flatbuffers.Builder(64);
  ATM.finishATMBuffer(builder, ATM.createATM(builder, model, year));
  return builder.asUint8Array().slice();
};
const hex = (bytes) => Buffer.from(bytes).toString("hex");

const MANIFEST = {
  pluginId: "test.ingress-queued.stage",
  name: "Ingress queued stage",
  version: "1.0.0",
  pluginFamily: "foundation",
  capabilities: [],
  externalInterfaces: [],
  invokeSurfaces: ["direct"],
  runtimeTargets: ["browser", "wasmedge"],
  methods: [
    { methodId: "pass", displayName: "Pass", inputPorts: [atmPort("in")], outputPorts: [atmPort("out")], maxBatch: 1, drainPolicy: "single-shot" },
    { methodId: "join", displayName: "Join", inputPorts: [atmPort("in"), atmPort("aux")], outputPorts: [atmPort("out")], maxBatch: 1, drainPolicy: "single-shot" },
  ],
  schemasUsed: [],
  abiVersion: 1,
};
// pass copies its frame to "out" (a frameless fire carries no payload: nothing to copy); join is never ready here.
const GUEST = `
#include <stdint.h>
#include "space_data_module_invoke.h"
extern "C" int pass(void) {
  const plugin_input_frame_t *frame = plugin_get_input_frame(0);
  if (!frame) return 400;
  if (!frame->payload || frame->payload_length == 0) return 0;
  return plugin_push_output("out", "ATM.fbs", "$ATM", frame->payload, frame->payload_length) < 0 ? 402 : 0;
}
extern "C" int join(void) { return 409; }
`;

// One lane's script; `host` is any SDK flow host. Returns what it saw, plain JSON (bigints as strings).
const LANE_SCRIPT = `async (host, fanoutBytes, halfBytes, typeRef) => {
  const plain = (value) => JSON.parse(JSON.stringify(value, (k, v) => (typeof v === "bigint" ? String(v) : v)));
  const snapshot = () => {
    const nodes = [];
    for (let i = 0; i < host.nodeCount; i += 1) nodes.push(host.getNodeState(i));
    const ingresses = [];
    for (let i = 0; i < host.triggerCount; i += 1) ingresses.push(host.getIngressState(i));
    return plain({ nodes, ingresses, routing: host.getRoutingState() });
  };
  const queued = () => { const out = []; for (let i = 0; i < host.triggerCount; i += 1) out.push(host.getIngressState(i).queuedFrames); return out; };
  const sink = [];
  const handlers = { "test.ingress-queued.sink:collect": ({ frames }) => { for (const f of frames) sink.push(Array.from(f.bytes, (b) => b.toString(16).padStart(2, "0")).join("")); return { statusCode: 0 }; } };
  const steps = [];
  const step = async (name, enqueue) => {
    enqueue();
    const before = queued();
    const drain = await host.drain(handlers);
    steps.push({ name, before, after: queued(), drain: plain(drain), state: snapshot() });
  };
  await step("fanout frame", () => host.enqueueTriggerFrame(0, { portId: "in", bytes: fanoutBytes, typeRef }));
  await step("fanout frameless", () => host.enqueueTrigger(0));
  await step("half frame", () => host.enqueueTriggerFrame(1, { portId: "in", bytes: halfBytes, typeRef }));
  host.resetState();
  steps.push({ name: "resetState", before: null, after: queued(), drain: null, state: snapshot() });
  return { steps, sink };
}`;
const runLane = eval(LANE_SCRIPT);

let stage = "compile";
let compilation, browser, server;
try {
  const detected = detectWasmEdgeRuntime();
  assert.equal(detected.available, true, `native WasmEdge: ${detected.reason}`);
  compilation = await compileModuleFromSource({ manifest: MANIFEST, sourceCode: GUEST, language: "c++", threadModel: "single-thread" });
  const flow = {
    programId: "test.ingress-queued-flow",
    name: "Ingress queued flow",
    version: "1.0.0",
    nodes: [
      { nodeId: "pass-a", pluginId: MANIFEST.pluginId, methodId: "pass", kind: "transform" },
      { nodeId: "pass-b", pluginId: MANIFEST.pluginId, methodId: "pass", kind: "transform" },
      { nodeId: "join", pluginId: MANIFEST.pluginId, methodId: "join", kind: "transform" },
      { nodeId: "sink", pluginId: "test.ingress-queued.sink", methodId: "collect", kind: "sink" },
    ],
    edges: [
      { fromNodeId: "pass-a", fromPortId: "out", toNodeId: "sink", toPortId: "out" },
      { fromNodeId: "pass-b", fromPortId: "out", toNodeId: "sink", toPortId: "out" },
      { fromNodeId: "join", fromPortId: "out", toNodeId: "sink", toPortId: "out" },
    ],
    triggers: [{ triggerId: "fanout", kind: "manual" }, { triggerId: "half", kind: "manual" }],
    triggerBindings: [
      { triggerId: "fanout", targetNodeId: "pass-a", targetPortId: "in" },
      { triggerId: "fanout", targetNodeId: "pass-b", targetPortId: "in" },
      { triggerId: "half", targetNodeId: "join", targetPortId: "in" },
    ],
    requiredPlugins: [MANIFEST.pluginId],
  };
  const dependency = {
    pluginId: MANIFEST.pluginId,
    manifest: MANIFEST,
    normalized: normalizeManifestForSdnFlow(MANIFEST),
    guestLink: {
      objectBytes: compilation.guestLink.objectBytes,
      metadata: { symbolPrefix: compilation.guestLink.symbolPrefix, methodSymbols: compilation.guestLink.methodSymbols },
    },
    wasmPath: compilation.outputPath,
  };
  const compiled = await compileFlowProgram({ flow, dependencies: new Map([[MANIFEST.pluginId, dependency]]) });
  const signed = await signModuleArtifact(compiled.wasmBytes, {
    privateKeySeedHex: DEV_KEYPAIR.privateKeySeedHex, keyId: DEV_KEYPAIR.keyId, signatureScope: "publication",
  });
  const flowBytes = signed.wasmBytes;
  console.log(`PASS compile: one flow (${flowBytes.length} B): fanout -> pass-a.in + pass-b.in, half -> join.in (join also needs aux)`);

  const fanoutBytes = encodeAtm(3, 2026);
  const halfBytes = encodeAtm(4, 2027);
  const typeRef = { ...ATM_IDENTITY, wireFormat: "flatbuffer" };

  stage = "v8";
  const v8Host = await createFlowRuntimeHost({ wasmSource: flowBytes });
  const v8 = await runLane(v8Host, fanoutBytes, halfBytes, typeRef);

  stage = "wasmedge";
  const weHost = await createWasmEdgeFlowRuntimeHost({
    wasmSource: flowBytes,
    verifySignature: { trustedPublicKeys: [DEV_KEYPAIR.publicKeyHex], requireSignature: true },
  });
  let we;
  try {
    we = await runLane(weHost, fanoutBytes, halfBytes, typeRef);
  } finally {
    await weHost.destroy();
  }

  stage = "browser";
  const page = await build({
    stdin: {
      contents: `
import { createFlowRuntimeHost } from ${JSON.stringify(path.join(root, "src/flow/browser.js"))};
const runLane = ${LANE_SCRIPT};
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
window.runFlowLane = async ({ fanout, half, typeRef }) => {
  const wasm = new Uint8Array(await (await fetch("/flow.wasm")).arrayBuffer());
  const host = await createFlowRuntimeHost({ wasmSource: wasm });
  return runLane(host, b64(fanout), b64(half), typeRef);
};`,
      resolveDir: root, sourcefile: "flow-ingress-queued-page.js",
    },
    bundle: true, write: false, format: "esm", platform: "browser", target: ["chrome110"],
    external: ["node:*", "hd-wallet-wasm"], logLevel: "silent",
  });
  server = http.createServer((request, response) => {
    const send = (type, body) => { response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); response.end(body); };
    if (request.url === "/") return send("text/html", '<!doctype html><title>flow ingress queued E2E</title><script type="module" src="/page.js"></script>');
    if (request.url === "/page.js") return send("text/javascript", page.outputFiles[0].text);
    if (request.url === "/flow.wasm") return send("application/wasm", Buffer.from(flowBytes));
    response.writeHead(404); response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ executablePath: await resolveHeadlessShell(), headless: true });
  const tab = await browser.newPage();
  const pageErrors = [];
  tab.on("pageerror", (error) => pageErrors.push(error.message));
  await tab.goto(`http://127.0.0.1:${server.address().port}/`);
  await tab.waitForFunction(() => typeof window.runFlowLane === "function");
  const chrome = await tab.evaluate((args) => window.runFlowLane(args), {
    fanout: Buffer.from(fanoutBytes).toString("base64"), half: Buffer.from(halfBytes).toString("base64"), typeRef,
  });
  assert.deepEqual(pageErrors, []);

  stage = "assert";
  const expected = [
    ["fanout frame", [2, 0], [0, 0]],
    ["fanout frameless", [2, 0], [0, 0]],
    ["half frame", [0, 1], [0, 1]],
    ["resetState", null, [0, 0]],
  ];
  for (const [lane, run] of [["browser", chrome], ["V8", v8], ["WasmEdge", we]]) {
    assert.deepEqual(run.steps.map((s) => [s.name, s.before, s.after]), expected, `${lane}: ingress queued_frames per step`);
    assert.deepEqual(run.sink, [hex(fanoutBytes), hex(fanoutBytes)], `${lane}: both fanout copies reached the sink`);
  }
  assert.deepEqual(chrome, we, "browser == WasmEdge: every step's node/ingress/routing state and the sink bytes");
  assert.deepEqual(v8, we, "V8 == WasmEdge");
  console.log("PASS ingress queued_frames: fanout frame 2 -> 0 after the run, frameless fanout fire 2 -> 0, " +
    "half frame (join lacks aux) 1 -> 1 (residue no node could take), resetState 0; a drained run leaves 0, so the SDN " +
    "host's \"left N unconsumed ingress frame(s)\" warning and reset fire only on real residue");
  console.log(`PASS parity: browser (Chromium) == V8 == WasmEdge ${detected.version}: ${expected.length} steps of node/ingress/routing ` +
    `state and ${chrome.sink.length} sink frames byte-identical`);
  console.log("E2E PASS");
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.stack ?? error.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server?.close();
  if (compilation) await cleanupCompilation(compilation);
}
