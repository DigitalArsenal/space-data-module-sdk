// http.request_batch, end to end (stack #2391): ONE module.wasm, browser and native WasmEdge, live hosts.
//
//   The SDK compiler (clang wasm32-wasip1-threads, wasi-sequential) builds a fetch module whose one method turns every
//   "request" frame (HttpRequest) into a "response" frame (HttpResponse) through space_data_module_http.hpp
//   (sdm_http::fetch). The module runs:
//     - browser: Chromium headless shell, cross-origin isolated, in the worker harness; the BrowserHost on the page
//       answers its hostcalls (fetch); answers larger than the 4 MiB SAB channel cross in chunks;
//     - WasmEdge: the SDK's pinned native runner, its hostcalls relayed (--sdm-hostcall-fd) to a NodeHost here.
//   Both fetch from one fake upstream that answers after a per-request delay, so the requests complete out of order,
//   and counts the requests in flight. Each lane runs at threads 1 and 4, batched (the host serves
//   http.request_batch, bound 4) and sequential (the host's host.listOperations leaves the operation out, so the
//   module falls back to one http.request each). The clock hook is scripted (Date.now fixed in every host realm).
//
//   Asserted: request-order responses (CONTEXT i on response i) although the upstream completed them in another
//   order; a 503 answered and a timeout failed in place (STATUS 0, "timeout: timed out after 150 ms"); a 5 MiB body
//   intact; at most 4 requests in flight and exactly 4 at the peak when batched, 1 when sequential; every run's
//   response bytes identical - browser == WasmEdge at threads 1 and 4, batched == sequential; and the batched
//   wall time below the sequential one.
//
//   node scripts/e2e/http-request-batch.mjs
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright-core";

import { cleanupCompilation, compileModuleFromSource } from "../../src/compiler/compileModule.js";
import { createAsyncHostDispatcher } from "../../src/host/abi.js";
import { loadModule } from "../../src/host/isomorphicLoader.js";
import { createNodeHost } from "../../src/host/nodeHost.js";
import { decodePluginInvokeResponse, encodePluginInvokeRequest } from "../../src/invoke/codec.js";
import { decodeHttpResponse, encodeFlowNotice, encodeHttpRequest } from "../../src/standards/runtimeContracts.js";
import { resolveHeadlessShell } from "../../src/testing/headlessShell.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXED_NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const BOUND = 4;
const THREADS = [1, 4];
const THREAD_ENV = "SDM_PARITY_THREADS";
const BIG = 5 * 1024 * 1024;
let stage = "setup";

// ---- the module -------------------------------------------------------------------------------------------------
const GUEST = `
#include <cstring>
#include <vector>
#include "space_data_module_invoke.h"
#include "space_data_module_http.hpp"

extern "C" int request(void) {
  std::vector<const sdn::runtime::HttpRequest*> requests;
  const uint32_t count = plugin_get_input_count();
  for (uint32_t i = 0; i < count; i++) {
    const plugin_input_frame_t* frame = plugin_get_input_frame(i);
    if (!frame || !frame->port_id || std::strcmp(frame->port_id, "request") != 0) continue;
    flatbuffers::Verifier verifier(frame->payload, frame->payload_length);
    if (!sdn::runtime::VerifyHttpRequestBuffer(verifier)) {
      plugin_set_error("invalid-request", "a request frame is not an HttpRequest");
      return 1;
    }
    requests.push_back(sdn::runtime::GetHttpRequest(frame->payload));
  }
  for (const auto& response : sdm_http::fetch(requests)) {
    if (plugin_push_output_ex("response", "HttpResponse.fbs", sdn::runtime::HttpResponseIdentifier(), PLUGIN_PAYLOAD_WIRE_FORMAT_FLATBUFFER,
                              "HttpResponse", 0, 0, response.data(), static_cast<uint32_t>(response.size())) < 0) return 1;
  }
  return 0;
}
`;
const typeSet = (setId, schemaName, fileIdentifier, rootTypeName) => [{ setId, allowedTypes: [{ schemaName, fileIdentifier, rootTypeName, wireFormat: "flatbuffer" }] }];
const MANIFEST = {
  pluginId: "com.digitalarsenal.e2e.http-request-batch",
  name: "http.request_batch E2E fetch module",
  version: "0.1.0",
  description: "Every HttpRequest frame answered by one HttpResponse frame, in request order, through sdm_http::fetch.",
  pluginFamily: "infrastructure",
  capabilities: ["http"],
  externalInterfaces: [],
  invokeSurfaces: ["direct"],
  runtimeTargets: ["browser", "wasmedge"],
  sequentialJustification: { kind: "caller-level-parallelism", detail: "One blocking http.request_batch per invocation: the host runs the requests concurrently; the guest never spawns a thread." },
  methods: [{
    methodId: "request", displayName: "Request",
    inputPorts: [{ portId: "request", acceptedTypeSets: typeSet("req", "HttpRequest.fbs", "HREQ", "HttpRequest"), minStreams: 1, maxStreams: 100, required: true }],
    outputPorts: [{ portId: "response", acceptedTypeSets: typeSet("res", "HttpResponse.fbs", "HRSP", "HttpResponse"), minStreams: 1, maxStreams: 100, required: true }],
    maxBatch: 100, drainPolicy: "drain-until-yield",
  }],
};

// ---- the fake upstream ------------------------------------------------------------------------------------------
// GET /upstream/<i>?delay=<ms>&status=<code>&size=<bytes>: answered after `delay`, a deterministic body.
// The timed-out request goes last: nothing starts after its abort, so the upstream's count is exact.
const PLAN = [
  { delay: 420, status: 200 }, { delay: 360, status: 200 }, { delay: 300, status: 503 }, { delay: 240, status: 200 },
  { delay: 120, status: 200, size: BIG }, { delay: 60, status: 200 }, { delay: 10, status: 200 }, { delay: 900, status: 200, timeoutMs: 150 },
];
const bodyOf = (i, size) => {
  if (!size) return Buffer.from(`answer ${i} `.repeat(8 + i));
  const out = Buffer.alloc(size);
  for (let k = 0; k < size; k++) out[k] = (k * 31 + i) & 0xff;
  return out;
};
let inFlight = 0, peak = 0, completed = [];
const upstreamHandler = (request, response) => {
  const url = new URL(request.url, "http://upstream");
  const i = Number(url.pathname.split("/").pop());
  const delay = Number(url.searchParams.get("delay")), status = Number(url.searchParams.get("status")), size = Number(url.searchParams.get("size") || 0);
  inFlight++;
  peak = Math.max(peak, inFlight);
  let open = true;
  const leave = () => { if (open) { open = false; inFlight--; } };
  response.on("close", leave);
  const timer = setTimeout(() => {
    leave();
    completed.push(i);
    const body = bodyOf(i, size);
    response.sendDate = false;
    response.writeHead(status, { "content-type": "application/octet-stream", "content-length": body.length, "x-upstream-index": String(i),
      "cross-origin-resource-policy": "same-origin" });
    response.end(body);
  }, delay);
  response.on("close", () => clearTimeout(timer));
  request.on("aborted", leave);
};
const requestsFor = (base) => PLAN.map((p, i) => encodeHttpRequest({
  url: `${base}/upstream/${i}?delay=${p.delay}&status=${p.status}${p.size ? `&size=${p.size}` : ""}`,
  headers: { accept: "application/octet-stream", "x-request-index": String(i) },
  timeoutMs: p.timeoutMs ?? 30_000,
  context: encodeFlowNotice({ kind: "info", reason: `request ${i}` }),
}));
const invokeBytes = (requests) => encodePluginInvokeRequest({ methodId: "request", inputs: requests.map((payload) => ({
  portId: "request", typeRef: { schemaName: "HttpRequest.fbs", fileIdentifier: "HREQ", rootTypeName: "HttpRequest", wireFormat: "flatbuffer" }, payload })) });

// The host's dispatch, or the same host with http.request_batch left out of host.listOperations (the fallback).
function withoutBatch(dispatch) {
  return async (operation, params) => {
    const value = await dispatch(operation, params);
    return operation === "host.listOperations" ? value.filter((op) => op !== "http.request_batch") : value;
  };
}

// ---- the browser page -------------------------------------------------------------------------------------------
async function browserBundles() {
  const clock = `Date.now = () => ${FIXED_NOW};`;
  const page = await build({
    stdin: {
      contents: `
import { createAsyncHostDispatcher } from ${JSON.stringify(path.join(root, "src/host/abi.js"))};
import { createBrowserHost } from ${JSON.stringify(path.join(root, "src/host/browserHost.js"))};
import { createWorkerModuleHarness } from ${JSON.stringify(path.join(root, "src/host/workerModuleHarness.js"))};
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
window.runLane = async ({ requestBase64, threads, batched, bound, threadEnv }) => {
  const host = createBrowserHost({ capabilities: ["http"], httpBatchConcurrency: bound });
  const base = createAsyncHostDispatcher(host);
  const dispatchHost = batched ? base : async (operation, params) => {
    const value = await base(operation, params);
    return operation === "host.listOperations" ? value.filter((op) => op !== "http.request_batch") : value;
  };
  const wasm = new Uint8Array(await (await fetch("/module.wasm")).arrayBuffer());
  const harness = await createWorkerModuleHarness({ wasmSource: wasm, host, dispatchHost, workerUrl: new URL("/worker.js", location.href).href,
    harnessOptions: { surface: "direct", maxThreads: threads, env: { [threadEnv]: String(threads) } } });
  try {
    const started = performance.now();
    const out = new Uint8Array(await harness.invokeRaw(b64(requestBase64)));
    const ms = performance.now() - started;
    let s = ""; for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode(...out.subarray(i, i + 0x8000));
    return { responseBase64: btoa(s), ms };
  } finally { await harness.destroy(); }
};`,
      resolveDir: root, sourcefile: "http-request-batch-page.js",
    },
    banner: { js: clock }, bundle: true, write: false, format: "esm", platform: "browser", target: ["chrome110"],
    external: ["node:*", "hd-wallet-wasm"], logLevel: "silent",
  });
  const worker = await build({
    entryPoints: [path.join(root, "src/host/workerModuleHarnessWorker.js")],
    banner: { js: clock }, bundle: true, write: false, format: "esm", platform: "browser", target: ["chrome110"],
    external: ["node:*", "hd-wallet-wasm"], logLevel: "silent",
  });
  return { page: page.outputFiles[0].text, worker: worker.outputFiles[0].text };
}

const work = await fs.mkdtemp(path.join(os.tmpdir(), "sdm-http-request-batch-"));
let compilation, browser, server;
try {
  stage = "compile";
  compilation = await compileModuleFromSource({ manifest: MANIFEST, sourceCode: GUEST, language: "c++", threadModel: "wasi-sequential", allowUndefinedImports: true });
  assert.equal(compilation.report?.ok, true, JSON.stringify(compilation.report?.issues ?? [], null, 2));
  const wasmPath = path.join(work, "module.wasm");
  await fs.writeFile(wasmPath, compilation.wasmBytes);
  console.log(`PASS compile: ${compilation.wasmBytes.length} B module.wasm (clang wasm32-wasip1-threads, wasi-sequential) through space_data_module_http.hpp`);

  stage = "serve";
  const bundles = await browserBundles();
  const isolation = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cache-Control": "no-store" };
  server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/upstream/")) return upstreamHandler(request, response);
    const send = (type, body) => { response.writeHead(200, { ...isolation, "Content-Type": type }); response.end(body); };
    if (url.pathname === "/") return send("text/html", '<!doctype html><title>http.request_batch E2E</title><script type="module" src="/page.js"></script>');
    if (url.pathname === "/page.js") return send("text/javascript", bundles.page);
    if (url.pathname === "/worker.js") return send("text/javascript", bundles.worker);
    if (url.pathname === "/module.wasm") return send("application/wasm", Buffer.from(compilation.wasmBytes));
    response.writeHead(404, isolation);
    response.end();
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const requestBytes = invokeBytes(requestsFor(base));

  stage = "browser";
  browser = await chromium.launch({ executablePath: await resolveHeadlessShell(), headless: true });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${base}/`);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true, "the page is cross-origin isolated");
  await page.waitForFunction(() => typeof window.runLane === "function");

  // The WasmEdge lane's host realm: this process, its clock scripted like the page's and the worker's.
  Date.now = () => FIXED_NOW;
  const runs = [];
  for (const threads of THREADS) {
    for (const batched of [true, false]) {
      for (const lane of ["browser", "wasmedge"]) {
        stage = `${lane} threads ${threads} ${batched ? "batched" : "sequential"}`;
        inFlight = 0; peak = 0; completed = [];
        let bytes, ms;
        if (lane === "browser") {
          const out = await page.evaluate((args) => window.runLane(args),
            { requestBase64: Buffer.from(requestBytes).toString("base64"), threads, batched, bound: BOUND, threadEnv: THREAD_ENV });
          bytes = new Uint8Array(Buffer.from(out.responseBase64, "base64"));
          ms = out.ms;
        } else {
          const host = createNodeHost({ capabilities: ["http"], httpBatchConcurrency: BOUND });
          const dispatch = createAsyncHostDispatcher(host);
          const harness = await loadModule({ wasmSource: wasmPath, host, hostcallDispatch: batched ? dispatch : withoutBatch(dispatch), serveHostcalls: true,
            surface: "direct", env: { [THREAD_ENV]: String(threads) }, enableThreads: threads > 1 });
          try {
            const started = performance.now();
            bytes = await harness.invokeRaw(requestBytes);
            ms = performance.now() - started;
          } finally {
            await harness.destroy();
          }
        }
        // The aborted request's upstream timer is still running: wait until the upstream is idle again.
        for (let waited = 0; inFlight > 0 && waited < 5000; waited += 20) await new Promise((r) => setTimeout(r, 20));
        runs.push({ lane, threads, batched, bytes, ms, peak, completed: completed.slice() });
      }
    }
  }
  assert.deepEqual(pageErrors, [], "browser page errors");

  stage = "responses";
  const reference = runs[0];
  const decoded = decodePluginInvokeResponse(reference.bytes);
  assert.equal(decoded.statusCode, 0, `${decoded.errorCode}: ${decoded.errorMessage}`);
  const responses = decoded.outputs.map((frame) => { assert.equal(frame.portId, "response"); return decodeHttpResponse(frame.payload); });
  assert.equal(responses.length, PLAN.length);
  responses.forEach((r, i) => {
    assert.deepEqual(r.context, encodeFlowNotice({ kind: "info", reason: `request ${i}` }), `response ${i} carries request ${i}'s CONTEXT`);
    if (PLAN[i].timeoutMs) {
      assert.deepEqual([r.status, r.error, r.body.length, r.retrievedMs], [0, `timeout: timed out after ${PLAN[i].timeoutMs} ms`, 0, 0], `response ${i} timed out in place`);
      return;
    }
    assert.deepEqual([r.status, r.error, r.retrievedMs, r.headers["x-upstream-index"]], [PLAN[i].status, "", FIXED_NOW, String(i)], `response ${i}`);
    assert.ok(Buffer.from(r.body).equals(bodyOf(i, PLAN[i].size)), `response ${i}'s body is the upstream's, byte for byte`);
  });
  console.log(`PASS responses: ${responses.length} in request order (CONTEXT i on response i), a 503 answered, request 7 failed in place ` +
    `("${responses[7].error}"), a ${BIG} B body intact`);

  stage = "order and bound";
  const expectedOrder = PLAN.map((_, i) => i);
  for (const run of runs) {
    const label = `${run.lane} threads ${run.threads} ${run.batched ? "batched" : "sequential"}`;
    if (run.batched) {
      assert.equal(run.peak, BOUND, `${label}: ${run.peak} requests in flight at the peak, the bound is ${BOUND}`);
      assert.notDeepEqual(run.completed, expectedOrder.filter((i) => !PLAN[i].timeoutMs), `${label}: the upstream completed in request order`);
    } else {
      assert.equal(run.peak, 1, `${label}: ${run.peak} requests in flight, sequential is one at a time`);
    }
  }
  const batchedRun = runs.find((run) => run.batched);
  console.log(`PASS bound: batched peak ${BOUND} in flight (bound ${BOUND}) on both lanes at threads 1 and 4, upstream completion order ` +
    `${batchedRun.completed.join(",")} (request order 0..7, 7 timed out); sequential fallback peak 1`);

  stage = "parity";
  for (const run of runs) {
    assert.ok(Buffer.from(run.bytes).equals(Buffer.from(reference.bytes)),
      `${run.lane} threads ${run.threads} ${run.batched ? "batched" : "sequential"} differs from ${reference.lane} threads ${reference.threads} batched`);
  }
  console.log(`PASS parity: ${runs.length} runs byte-identical (${reference.bytes.length} B response): browser == wasmedge at threads ` +
    `${THREADS.join(",")}, batched == sequential fallback`);

  stage = "timing";
  const timing = (lane, batched) => runs.filter((r) => r.lane === lane && r.batched === batched).map((r) => Math.round(r.ms));
  for (const lane of ["browser", "wasmedge"]) {
    for (const t of THREADS) {
      const b = runs.find((r) => r.lane === lane && r.threads === t && r.batched), s = runs.find((r) => r.lane === lane && r.threads === t && !r.batched);
      assert.ok(b.ms < s.ms, `${lane} threads ${t}: batched ${Math.round(b.ms)} ms is not below sequential ${Math.round(s.ms)} ms`);
    }
  }
  console.log(`PASS timing (wall ms of one invocation, this run, local fake upstream): browser batched ${timing("browser", true).join("/")} vs ` +
    `sequential ${timing("browser", false).join("/")}; wasmedge batched ${timing("wasmedge", true).join("/")} vs sequential ${timing("wasmedge", false).join("/")} ` +
    `(threads ${THREADS.join("/")})`);
  console.log("E2E PASS");
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.stack ?? error.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (server) await new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  if (compilation) await cleanupCompilation(compilation);
  await fs.rm(work, { recursive: true, force: true });
}
