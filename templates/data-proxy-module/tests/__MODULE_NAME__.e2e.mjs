/**
 * __MODULE_NAME__ end to end, on the ONE built artifact (dist/isomorphic/module.wasm):
 *
 *   1. validateArtifactWithStandards at this module's spacedatastandards.org pin (the data_proxy family
 *      contract included);
 *   2. its ML-DSA-65 signature, when the build signed it (signer=test is the SDK test key), and the
 *      guest-link object (dist/guest-link) its flows link it from;
 *   3. the same module bytes on the browser lane (Chromium headless shell, COOP/COEP, SharedArrayBuffer)
 *      and native WasmEdge (the SDK's pinned version), at thread counts 1 and 4: identical exit classes and
 *      byte-identical responses, through the SDK parity harness, in two rounds as the flows run them: round
 *      1 describes, probes and plans; round 2 folds and translates the upstream fixture against round 1's
 *      own outputs (the $DSR, each probe's and each request's CONTEXT). SDM_PARITY_LANES adds
 *      docker-wasmedge where a Docker daemon runs;
 *   4. the outputs, decoded with the SDK's runtime codecs and the SDS JavaScript classes, against the
 *      published GFZ rows of the fixture (tests/fixtures, retrieved from kp.gfz.de on 2026-12-14T15:32:49Z;
 *      its sunspot column is blanked to -1 because SN is CC BY-NC 4.0 and the module never reads it), and
 *      the request grammar: the SDK's canonical encoder (space-data-module-sdk/proxy) in, the module's $QRP out;
 *   5. the proxy flow's route: api.basePath + each route path is /api/v1/source/<SOURCE_ID>/records, the
 *      SOURCE_ID describe emits; and validators: the upstream request carries only the module's headers, and
 *      a second identical request plans the same upstream request and still returns the same records;
 *   6. the answers the flow's foundation/http-respond gives these outputs (its module.wasm from
 *      SDM_HTTP_RESPOND_WASM, else ../../foundation/http-respond in the modules repository), browser ==
 *      WasmEdge: the page's weak ETAG revalidates (304) from W/"<sha256>", "<sha256>" in a list and "*"; a
 *      refusal is max-age=60 and an upstream failure no-store (stack #2446).
 *
 *   node tests/__MODULE_NAME__.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import * as flatbuffers from "flatbuffers";
import { SDK_TEST_SIGNER_PUBLIC_KEY_HEX, verifyModuleArtifact } from "space-data-module-sdk/bundle";
import { validateArtifactWithStandards } from "space-data-module-sdk/compliance";
import { decodeHttpResponse as decodeHtr, encodeHttpRequest as encodeHtq } from "space-data-module-sdk/http";
import { decodePluginInvokeResponse } from "space-data-module-sdk/invoke";
import { encodeProxyQuery, proxyRecordsPath } from "space-data-module-sdk/proxy";
import { decodeHttpRequest, encodeHttpResponse, encodeModuleConfig, encodeTimerTick } from "space-data-module-sdk/runtime-contracts";
import { defaultParityLaneRunners, normalizeParityFixture, runParityHarness } from "space-data-module-sdk/testing";
import { DSR } from "spacedatastandards.org/lib/js/DSR/main.js";
import { QRP, QRPFilterT, QRPT, qrpFilterOp, qrpKind } from "spacedatastandards.org/lib/js/QRP/main.js";
import { SPW } from "spacedatastandards.org/lib/js/SPW/main.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const standardsRoot = path.dirname(require.resolve("spacedatastandards.org/package.json"));
const wasmPath = path.join(root, "dist", "isomorphic", "module.wasm");
const manifest = JSON.parse(await fs.readFile(path.join(root, "plugin-manifest.json"), "utf8"));
const provenance = JSON.parse(await fs.readFile(path.join(root, "dist", "build-provenance.json"), "utf8"));
const probeFlow = JSON.parse(await fs.readFile(path.join(root, "flows", "__MODULE_NAME__-probe.flow.json"), "utf8"));
const proxyFlow = JSON.parse(await fs.readFile(path.join(root, "flows", "__MODULE_NAME__-proxy.flow.json"), "utf8"));
const artifact = new Uint8Array(await fs.readFile(wasmPath));
const respondWasmPath = process.env.SDM_HTTP_RESPOND_WASM ?? path.join(root, "..", "..", "foundation", "http-respond", "dist", "isomorphic", "module.wasm");
const lanes = (process.env.SDM_PARITY_LANES ?? "browser,wasmedge").split(",").map((lane) => lane.trim());
const spwVersion = /^\/\/ Version: (\S+)$/m.exec(await fs.readFile(path.join(standardsRoot, "schema/SPW/main.fbs"), "utf8"))[1];

const sourceId = "__MODULE_NAME__";
const fixture = await fs.readFile(path.join(root, "tests", "fixtures", "gfz-kp-ap-f107-nowcast.txt"));
const fixtureSha256 = createHash("sha256").update(fixture).digest("hex");
const sourceUrl = "https://kp.gfz.de/fileadmin/files_for_gfz_cms/Kp_ap_Ap_SN_F107_nowcast.txt";
const since1932 = "https://kp.gfz.de/fileadmin/files_for_gfz_cms/Kp_ap_Ap_SN_F107_since_1932.txt";
const retrievedMs = Date.UTC(2026, 11, 14, 15, 32, 49);
const lastModified = "Mon, 14 Dec 2026 15:17:39 GMT";
const day = (d) => Date.UTC(2026, 11, d);

// ---- frames ---------------------------------------------------------------------------------------------
const type = (schemaName, fileIdentifier, rootTypeName) => ({ schemaName, fileIdentifier, rootTypeName, wireFormat: "flatbuffer" });
const frame = (portId, typeRef, payload) => ({ portId, typeRef, payload });
// The node runs the probe at INTERVAL_MS (here 60 s, not the flow's 3 h default): REFRESH_CADENCE_S states it.
const timerTick = (intervalMs) => frame("tick", type("TimerTick.fbs", "TICK", "TimerTick"),
  encodeTimerTick({ triggerId: "probe", scheduledMs: retrievedMs, firedMs: retrievedMs, sequence: 1, intervalMs }));
const tick = timerTick(60_000);
const config = (values) => frame("config", type("ModuleConfig.fbs", "MCFG", "ModuleConfig"), encodeModuleConfig(values));
const htq = (request) => frame("http", type("HttpRequestAbi.fbs", "$HTQ", "HttpRequest"),
  encodeHtq({ path: proxyRecordsPath(sourceId), remote: "198.51.100.7:44321", ...request }));
const qrp = (fields, sizePrefixed) => {
  const t = new QRPT();
  Object.assign(t, fields);
  const builder = new flatbuffers.Builder(256);
  const offset = t.pack(builder);
  if (sizePrefixed) QRP.finishSizePrefixedQRPBuffer(builder, offset);
  else QRP.finishQRPBuffer(builder, offset);
  return builder.asUint8Array().slice();
};
const response = (portId, status, context, body = fixture) => frame(portId, type("HttpResponse.fbs", "HRSP", "HttpResponse"),
  encodeHttpResponse({ url: sourceUrl, status, retrievedMs, body, context,
    headers: { "content-type": "text/plain; charset=utf-8", "last-modified": lastModified } }));
const source = (payload) => frame("source", type("DSR.fbs", "$DSR", "DSR"), payload);

// The request grammar, encoded by the SDK's canonical encoder.
const getQuery = encodeProxyQuery({ SCHEMA_NAME: "SPW", FROM_EPOCH_MS: day(12), LIMIT: 2 });
assert.equal(getQuery, `SCHEMA_NAME=SPW&FROM_EPOCH_MS=${day(12)}&LIMIT=2`);
const filterQuery = encodeProxyQuery({ SCHEMA_NAME: "SPW", FILTERS: [{ FIELD: "DATE", OP: "In", VALUE: "2026-12-12,2026-12-14" }] });
assert.equal(filterQuery, "SCHEMA_NAME=SPW&FILTERS=DATE:In:2026-12-12%2C2026-12-14");

const round1 = [
  { id: "describe", expect: "ok", request: { methodId: "describe", inputs: [tick] } },
  { id: "describe-subsecond", expect: "ok", request: { methodId: "describe", inputs: [timerTick(1_500)] } },
  { id: "describe-config", expect: "ok", request: { methodId: "describe", inputs: [config({ source_url: since1932, timeout_ms: 60000 })] } },
  { id: "probe", expect: "ok", request: { methodId: "probe_requests", inputs: [tick] } },
  { id: "plan-get", expect: "ok", request: { methodId: "plan_request",
    inputs: [htq({ method: "GET", query: getQuery, headers: { "if-none-match": "\"client-validator\"" } })] } },
  // If-None-Match compares weakly: W/ dropped, a list kept in order (a member that is no entity-tag left out), "*".
  { id: "plan-get-weak", expect: "ok", request: { methodId: "plan_request",
    inputs: [htq({ method: "GET", query: getQuery, headers: { "if-none-match": "W/\"client-validator\"" } })] } },
  { id: "plan-get-list", expect: "ok", request: { methodId: "plan_request",
    inputs: [htq({ method: "GET", query: getQuery, headers: { "if-none-match": " W/\"stale\", junk,\"client-validator\" " } })] } },
  { id: "plan-get-star", expect: "ok", request: { methodId: "plan_request",
    inputs: [htq({ method: "GET", query: getQuery, headers: { "if-none-match": "*" } })] } },
  // The same request again: validators are the module's, so it plans the same upstream request.
  { id: "plan-get-again", expect: "ok", request: { methodId: "plan_request",
    inputs: [htq({ method: "GET", query: getQuery, headers: { "if-none-match": "\"client-validator\"" } })] } },
  { id: "plan-get-filter", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ method: "GET", query: filterQuery })] } },
  { id: "plan-post", expect: "ok", request: { methodId: "plan_request",
    inputs: [htq({ method: "POST", body: qrp({ SCHEMA_NAME: "SPW", CURSOR: "2026-12-12" }, true) })] } },
  { id: "plan-query", expect: "ok", request: { methodId: "plan_request",
    inputs: [frame("query", type("QRP.fbs", "$QRP", "QRP"), qrp({ SCHEMA_NAME: "SPW", TO_EPOCH_MS: BigInt(day(12)) }, false))] } },
  // Refusals are $QRP Errors on "refusal" (exit 0): their bytes are compared too.
  { id: "refuse-parameter", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ query: "SCHEMA_NAME=SPW&format=json" })] } },
  { id: "refuse-number", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ query: "SCHEMA_NAME=SPW&LIMIT=007" })] } },
  { id: "refuse-schema", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ query: "SCHEMA_NAME=OMM" })] } },
  { id: "refuse-limit", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ query: "SCHEMA_NAME=SPW&LIMIT=1001" })] } },
  { id: "refuse-filter", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ query: "SCHEMA_NAME=SPW&FILTERS=KP1:Gt:10" })] } },
  { id: "refuse-method", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ method: "DELETE", query: "SCHEMA_NAME=SPW" })] } },
  { id: "refuse-route", expect: "ok", request: { methodId: "plan_request", inputs: [htq({ path: "/api/v1/source/other/records", query: "SCHEMA_NAME=SPW" })] } },
  { id: "refuse-post-field", expect: "ok", request: { methodId: "plan_request",
    inputs: [htq({ method: "POST", body: qrp({ SCHEMA_NAME: "SPW", SQL: "SELECT 1" }, true) })] } },
  // A module refusal (exit 0, status != 0) and a frame the SDK refuses before the module runs.
  { id: "config-refused", expect: "ok", request: { methodId: "probe_requests", inputs: [tick, config({ timeout_ms: 500 })] } },
  { id: "foreign-frame", expect: "guest-error", request: { methodId: "translate", inputs: [htq({ query: "SCHEMA_NAME=SPW" })] } },
];

let stage = "artifact";
async function parity(name, cases, modulePath = wasmPath) {
  const plan = await normalizeParityFixture({ name, threadCounts: [1, 4], cases });
  const stdout = {};
  const laneRunners = Object.fromEntries(lanes.map((lane) => [lane, async (context) => {
    const runs = await defaultParityLaneRunners[lane](context);
    for (const run of runs) stdout[`${lane}/${run.caseId}/${run.threadCount}`] = run.stdout;
    return runs;
  }]));
  const result = await runParityHarness({ wasmPath: modulePath, plan, lanes, laneRunners, timeoutMs: 240_000 });
  assert.equal(result.ok, true, JSON.stringify(result.failures, null, 2));
  for (const run of result.runs) assert.equal(run.exitClass, cases.find((c) => c.id === run.caseId).expect, `${run.lane}/${run.caseId}`);
  console.log(`PASS parity ${name}: ${lanes.join(" == ")} at threads 1,4: ${result.runs.length} runs, ${result.comparisons} comparisons, ` +
    `module sha256 ${result.moduleSha256.slice(0, 16)}, WasmEdge ${result.pin}`);
  return (caseId) => {
    const decoded = decodePluginInvokeResponse(stdout[`${lanes[0]}/${caseId}/1`]);
    return { decoded, port: (portId) => decoded.outputs.find((f) => f.portId === portId)?.payload };
  };
}
const unpackDsr = (bytes) => DSR.getRootAsDSR(new flatbuffers.ByteBuffer(bytes)).unpack();
const unpackQrp = (bytes, sizePrefixed) => {
  const bb = new flatbuffers.ByteBuffer(bytes);
  return (sizePrefixed ? QRP.getSizePrefixedRootAsQRP(bb) : QRP.getRootAsQRP(bb)).unpack();
};
const frames = (stream) => {
  const out = [];
  for (let offset = 0; offset < stream.length;) {
    const size = new DataView(stream.buffer, stream.byteOffset + offset, 4).getUint32(0, true);
    out.push(stream.subarray(offset, offset + 4 + size));
    offset += 4 + size;
  }
  return out;
};

// The published rows: Kp in tenths (0+ is 3, 1- is 7), ap, Ap, F10.7 observed and adjusted; -1 is missing.
const rows = {
  "2026-12-12": { nd: 21, kp: [20, 33, 20, 13, 3, 7, 17, 7], ap: [7, 18, 7, 5, 2, 3, 6, 3], apAvg: 6, obs: 106.2, adj: 102.9 },
  "2026-12-13": { nd: 22, kp: [7, 0, 0, 0, 0, 3, 3, 13], ap: [3, 0, 0, 0, 0, 2, 2, 5], apAvg: 2, obs: 105.4, adj: 102.1 },
  "2026-12-14": { nd: 23, kp: [23, 23, 17, 20, 17, -1, -1, -1], ap: [9, 9, 6, 7, 6, -1, -1, -1], apAvg: -1, obs: -1, adj: -1 },
};

try {
  stage = "validateArtifactWithStandards";
  const report = await validateArtifactWithStandards({ manifest, wasmBytes: artifact, standardsRoot, sourceName: "plugin-manifest.json" });
  assert.equal(report.ok, true, JSON.stringify(report.issues, null, 2));
  const warnings = report.issues.filter((issue) => issue.severity === "warning");
  assert.deepEqual([...new Set(warnings.map((issue) => issue.code))], ["no-aligned-peer"], "only the variable-length-record note");
  console.log(`PASS validateArtifactWithStandards (spacedatastandards.org ${provenance.spacedatastandards}, family data_proxy): 0 errors, ` +
    `${warnings.length} no-aligned-peer notes (variable-length records)`);

  stage = "signature";
  if (provenance.signed) {
    const verdict = await verifyModuleArtifact(artifact, { requireSignature: true,
      trustedPublicKeys: [SDK_TEST_SIGNER_PUBLIC_KEY_HEX, provenance.signer.publicKeyHex] });
    assert.equal(verdict.verified, true);
    console.log(`PASS signature ${verdict.algorithm} keyId=${verdict.keyId} signer=${verdict.testSigner ? "test" : "other"}`);
  } else {
    console.log("NOTE unsigned build (node build.mjs --unsigned): no signature to verify");
  }

  stage = "guest-link";
  const linkObject = await fs.readFile(path.join(root, "dist", "guest-link", "module-link.o"));
  const link = JSON.parse(await fs.readFile(path.join(root, "dist", "guest-link", "metadata.json"), "utf8"));
  assert.ok(linkObject.length > 0 && linkObject.subarray(0, 4).equals(Buffer.from([0, 0x61, 0x73, 0x6d])), "module-link.o is a wasm object");
  assert.equal(link.threadModel, manifest.threadModel);
  assert.equal(link.symbolPrefix, provenance.guestLink.symbolPrefix);
  assert.deepEqual(Object.keys(link.methodSymbols).sort(), manifest.methods.map((m) => m.methodId).sort());
  assert.equal(createHash("sha256").update(linkObject).digest("hex"), provenance.guestLink.objectSha256);
  console.log(`PASS guest-link dist/guest-link/module-link.o (${linkObject.length} B, ${link.threadModel}), ` +
    `methods ${Object.keys(link.methodSymbols).sort().join(", ")}`);

  stage = "parity round 1";
  const out1 = await parity("__MODULE_NAME__ describe/probe/plan", round1);

  stage = "describe";
  const described = out1("describe").port("source");
  const dsr = unpackDsr(described);
  assert.deepEqual(
    { id: dsr.SOURCE_ID, base: dsr.BASE_URL, license: dsr.LICENSE, kind: dsr.REVISION_KIND, status: dsr.STATUS, cadence: dsr.REFRESH_CADENCE_S,
      rate: dsr.RATE_LIMIT_PER_MIN, max: dsr.MAX_RECORDS_PER_RESPONSE, checked: Number(dsr.LAST_CHECKED_AT_MS),
      served: dsr.SERVED_TYPES.map((t) => [t.SCHEMA_CODE, t.SCHEMA_VERSION, t.HAS_UPSTREAM_RECORD_COUNT]) },
    { id: sourceId, base: sourceUrl, license: "CC-BY-4.0", kind: 4, status: 0, cadence: 60, rate: 30, max: 1000, checked: 0,
      served: [["SPW", spwVersion, false]] });
  // REFRESH_CADENCE_S is the cadence the node runs the probe at (the tick's INTERVAL_MS, rounded up to whole
  // seconds), never the module's or the flow's default: 60 s here against the flow's 3 h; 1.5 s states 2;
  // describe fired by no timer states 0, "not scheduled" (stack #2426).
  assert.notEqual(probeFlow.triggers[0].defaultIntervalMs, 60_000, "the tick's interval differs from the flow default");
  assert.equal(unpackDsr(out1("describe-subsecond").port("source")).REFRESH_CADENCE_S, 2);
  const untimed = unpackDsr(out1("describe-config").port("source"));
  assert.deepEqual([untimed.BASE_URL, untimed.REFRESH_CADENCE_S], [since1932, 0]);
  // The node mounts the proxy flow at the records route and joins each declared route to it: basePath + path
  // is that route exactly, or the route a browser calls has no anonymous access and no CORS.
  const recordsRoute = proxyRecordsPath(dsr.SOURCE_ID);
  assert.equal(proxyFlow.api.basePath, recordsRoute, "the proxy flow's api.basePath is the records route of SOURCE_ID");
  assert.deepEqual(proxyFlow.api.routes.map((route) => `${route.method} ${proxyFlow.api.basePath + route.path}`),
    [`GET ${recordsRoute}`, `POST ${recordsRoute}`], "every proxy route is the records route");
  console.log(`PASS describe: $DSR ${sourceId}, SPW ${spwVersion}, REFRESH_CADENCE_S = the tick's INTERVAL_MS (60000 ms -> 60, ` +
    `1500 ms -> 2, no tick -> 0; flow default ${probeFlow.triggers[0].defaultIntervalMs} ms not used), BASE_URL from config; ` +
    `proxy flow basePath + route = ${recordsRoute} (GET, POST) = proxyRecordsPath(SOURCE_ID)`);

  stage = "probe";
  const probe = decodeHttpRequest(out1("probe").port("requests"));
  assert.deepEqual({ method: probe.method, url: probe.url, headers: probe.headers, timeoutMs: probe.timeoutMs, maxBytes: probe.maxBytes },
    { method: "GET", url: sourceUrl, headers: { accept: "text/plain" }, timeoutMs: 30000, maxBytes: 8 * 1024 * 1024 });
  const target = DSR.getSizePrefixedRootAsDSR(new flatbuffers.ByteBuffer(probe.context)).unpack();
  assert.deepEqual([target.SOURCE_ID, target.SERVED_TYPES.length], [sourceId, 0], "a source-level probe");
  const refusedConfig = out1("config-refused").decoded;
  assert.deepEqual([refusedConfig.statusCode !== 0, refusedConfig.errorCode, refusedConfig.errorMessage, refusedConfig.outputs.length],
    [true, "invalid-config", "config.timeout_ms must be a whole Number from 1000 to 120000", 0]);
  console.log("PASS probe_requests: one GET of BASE_URL, CONTEXT = size-prefixed $DSR target; config timeout_ms 500 refused");

  stage = "plan";
  const planned = {};
  for (const [caseId, want] of [
    ["plan-get", { SCHEMA_NAME: "SPW", FROM: day(12), TO: 0, LIMIT: 2, CURSOR: null, FILTERS: [], ETAG: "\"client-validator\"" }],
    ["plan-get-weak", { SCHEMA_NAME: "SPW", FROM: day(12), TO: 0, LIMIT: 2, CURSOR: null, FILTERS: [], ETAG: "\"client-validator\"" }],
    ["plan-get-list", { SCHEMA_NAME: "SPW", FROM: day(12), TO: 0, LIMIT: 2, CURSOR: null, FILTERS: [], ETAG: "\"stale\", \"client-validator\"" }],
    ["plan-get-star", { SCHEMA_NAME: "SPW", FROM: day(12), TO: 0, LIMIT: 2, CURSOR: null, FILTERS: [], ETAG: "*" }],
    ["plan-get-filter", { SCHEMA_NAME: "SPW", FROM: 0, TO: 0, LIMIT: 100, CURSOR: null, FILTERS: [["DATE", qrpFilterOp.In, "2026-12-12,2026-12-14"]], ETAG: null }],
    ["plan-post", { SCHEMA_NAME: "SPW", FROM: 0, TO: 0, LIMIT: 100, CURSOR: "2026-12-12", FILTERS: [], ETAG: null }],
    ["plan-query", { SCHEMA_NAME: "SPW", FROM: 0, TO: day(12), LIMIT: 100, CURSOR: null, FILTERS: [], ETAG: null }],
  ]) {
    const { decoded, port } = out1(caseId);
    assert.deepEqual(decoded.outputs.map((f) => f.portId), ["upstream"], caseId);
    const request = decodeHttpRequest(port("upstream"));
    assert.deepEqual([request.method, request.url, request.timeoutMs], ["GET", sourceUrl, 30000], caseId);
    const q = unpackQrp(request.context, true);
    assert.deepEqual({ SCHEMA_NAME: q.SCHEMA_NAME, FROM: Number(q.FROM_EPOCH_MS), TO: Number(q.TO_EPOCH_MS), LIMIT: q.LIMIT, CURSOR: q.CURSOR,
      FILTERS: q.FILTERS.map((f) => [f.FIELD, f.OP, f.VALUE]), ETAG: q.ETAG, KIND: q.KIND }, { ...want, KIND: qrpKind.Request }, caseId);
    planned[caseId] = request.context;
  }
  // Validators are the module's: the upstream request names only the module's headers (the client's
  // If-None-Match stays in the $QRP), and an identical request plans byte-identical upstream bytes.
  assert.deepEqual(decodeHttpRequest(out1("plan-get").port("upstream")).headers, { accept: "text/plain" }, "no validator upstream");
  assert.deepEqual(Buffer.from(out1("plan-get-again").port("upstream")), Buffer.from(out1("plan-get").port("upstream")), "plan-get-again");
  planned["plan-get-again"] = decodeHttpRequest(out1("plan-get-again").port("upstream")).context;
  for (const [caseId, status, code, message] of [
    ["refuse-parameter", 400, "invalid-query", "unsupported query parameter: format"],
    ["refuse-number", 400, "invalid-query", "LIMIT must be a decimal uint32"],
    ["refuse-schema", 404, "not-found", `source ${sourceId} serves no OMM`],
    ["refuse-limit", 400, "invalid-query", "LIMIT is at most 1000"],
    ["refuse-filter", 400, "unsupported-filter", "this source filters on DATE only (Eq, Ne, Lt, Lte, Gt, Gte, In), not KP1:Gt"],
    ["refuse-method", 405, "method-not-allowed", "DELETE is not served (GET, HEAD or POST)"],
    ["refuse-route", 404, "no-route", `no route /api/v1/source/other/records (this source serves /source/${sourceId}/records)`],
    ["refuse-post-field", 400, "invalid-query", "POST $QRP sets a field this source does not serve (only SCHEMA_NAME, FROM_EPOCH_MS, TO_EPOCH_MS, LIMIT, CURSOR, FILTERS)"],
  ]) {
    const { decoded, port } = out1(caseId);
    assert.deepEqual([decoded.statusCode, decoded.outputs.map((f) => f.portId)], [0, ["refusal"]], caseId);
    const error = unpackQrp(port("refusal"), false);
    assert.deepEqual([error.KIND, error.HTTP_STATUS, error.ERROR_CODE, error.MESSAGE], [qrpKind.Error, status, code, message], caseId);
  }
  console.log("PASS plan_request: GET (encodeProxyQuery: FROM_EPOCH_MS, LIMIT, FILTERS In; If-None-Match -> ETAG, W/ dropped: " +
    "W/\"v\" -> \"v\", a list -> its entity-tags \", \"-joined, * -> *), POST size-prefixed $QRP " +
    "and a direct $QRP decode to the same request in its upstream CONTEXT; the upstream request carries only accept (no validator) " +
    "and a second identical GET plans identical upstream bytes; 8 refusals as $QRP Errors (400 x5, 404 x2, 405); " +
    "a foreign frame on translate is a guest-error on every lane");

  const round2 = [
    { id: "fold-ok", expect: "ok", request: { methodId: "fold_probe", inputs: [response("response", 200, probe.context), source(described)] } },
    { id: "fold-down", expect: "ok", request: { methodId: "fold_probe", inputs: [response("response", 404, probe.context), source(described)] } },
    { id: "translate-get", expect: "ok", request: { methodId: "translate", inputs: [response("response", 200, planned["plan-get"])] } },
    { id: "translate-get-again", expect: "ok", request: { methodId: "translate", inputs: [response("response", 200, planned["plan-get-again"])] } },
    { id: "translate-filter", expect: "ok", request: { methodId: "translate", inputs: [response("response", 200, planned["plan-get-filter"])] } },
    { id: "translate-post", expect: "ok", request: { methodId: "translate", inputs: [response("response", 200, planned["plan-post"])] } },
    { id: "translate-query", expect: "ok", request: { methodId: "translate", inputs: [response("response", 200, planned["plan-query"])] } },
    { id: "translate-upstream-404", expect: "ok", request: { methodId: "translate", inputs: [response("response", 404, planned["plan-get"])] } },
    // An upstream 304 (an empty body) is never served as an empty page.
    { id: "translate-upstream-304", expect: "ok", request: { methodId: "translate",
      inputs: [response("response", 304, planned["plan-get-again"], new Uint8Array(0))] } },
  ];
  stage = "parity round 2";
  const out2 = await parity("__MODULE_NAME__ fold/translate", round2);

  stage = "fold_probe";
  const ok = unpackDsr(out2("fold-ok").port("source"));
  assert.deepEqual(
    { status: ok.STATUS, kind: ok.REVISION_KIND, revision: ok.REVISION, lastModified: ok.LAST_MODIFIED, updated: Number(ok.UPSTREAM_UPDATED_AT_MS),
      checked: Number(ok.LAST_CHECKED_AT_MS), error: ok.LAST_ERROR,
      served: ok.SERVED_TYPES.map((t) => [t.SCHEMA_CODE, t.HAS_UPSTREAM_RECORD_COUNT, Number(t.UPSTREAM_RECORD_COUNT), Number(t.UPSTREAM_UPDATED_AT_MS)]) },
    { status: 1, kind: 4, revision: lastModified, lastModified, updated: Date.parse(lastModified), checked: retrievedMs, error: null,
      served: [["SPW", true, 3, Date.parse(lastModified)]] });
  const down = unpackDsr(out2("fold-down").port("source"));
  assert.deepEqual([down.STATUS, down.LAST_ERROR, Number(down.LAST_ERROR_AT_MS), Number(down.LAST_CHECKED_AT_MS), down.REVISION, down.SERVED_TYPES[0].HAS_UPSTREAM_RECORD_COUNT],
    [3, "source answered HTTP 404", retrievedMs, retrievedMs, null, false]);
  console.log(`PASS fold_probe: OK (REVISION = Last-Modified, UPSTREAM_UPDATED_AT_MS ${Date.parse(lastModified)}, SPW 3 days, LAST_CHECKED_AT_MS = RETRIEVED_MS); ` +
    "HTTP 404 -> DOWN with LAST_ERROR");

  stage = "translate";
  const recordsOf = (caseId) => {
    const { decoded, port } = out2(caseId);
    assert.deepEqual(decoded.outputs.map((f) => f.portId), ["decision", "page"], caseId);
    const [head, ...records] = frames(port("page"));
    const header = unpackQrp(head, true);
    return { decision: unpackQrp(port("decision"), false), header, records: records.map((r) => SPW.getSizePrefixedRootAsSPW(new flatbuffers.ByteBuffer(r))), bytes: records };
  };
  for (const [caseId, dates, next] of [
    ["translate-get", ["2026-12-12", "2026-12-13"], "2026-12-13"],
    ["translate-get-again", ["2026-12-12", "2026-12-13"], "2026-12-13"],
    ["translate-filter", ["2026-12-12", "2026-12-14"], null],
    ["translate-post", ["2026-12-13", "2026-12-14"], null],
    ["translate-query", ["2026-12-12"], null],
  ]) {
    const { decision, header, records, bytes } = recordsOf(caseId);
    assert.deepEqual(records.map((r) => r.DATE()), dates, caseId);
    const etag = `W/"${createHash("sha256").update(Buffer.concat(bytes)).digest("hex")}"`;
    assert.deepEqual([header.KIND, header.SCHEMA_NAME, header.FILE_IDENTIFIER, header.RECORD_COUNT, header.NEXT_CURSOR, header.ETAG, Number(header.AS_OF_MS), Number(header.STORED)],
      [qrpKind.Page, "SPW", "$SPW", dates.length, next, etag, retrievedMs, 0], caseId);
    assert.deepEqual([decision.KIND, decision.SCHEMA_NAME, decision.LIMIT], [qrpKind.Request, "SPW", header.LIMIT], caseId);
    for (const r of records) {
      const want = rows[r.DATE()];
      const kp = [r.KP1(), r.KP2(), r.KP3(), r.KP4(), r.KP5(), r.KP6(), r.KP7(), r.KP8()];
      assert.deepEqual(
        { bsrn: r.BSRN(), nd: r.ND(), kp, kpSum: r.KP_SUM(), ap: [r.AP1(), r.AP2(), r.AP3(), r.AP4(), r.AP5(), r.AP6(), r.AP7(), r.AP8()],
          apAvg: r.AP_AVG(), obs: r.F107_OBS(), adj: r.F107_ADJ(), isn: r.ISN() },
        { bsrn: 2636, nd: want.nd, kp: want.kp, kpSum: want.kp.includes(-1) ? -1 : want.kp.reduce((a, b) => a + b, 0), ap: want.ap,
          apAvg: want.apAvg, obs: Math.fround(want.obs), adj: Math.fround(want.adj), isn: -1 }, `${caseId} ${r.DATE()}`);
      const pvn = r.PROVENANCE();
      assert.deepEqual(
        { license: pvn.LICENSE_ID(), url: pvn.SOURCE_URL(), version: pvn.SOURCE_VERSION(), at: pvn.RETRIEVED_AT(), sha: pvn.SOURCE_SHA256(), bytes: Number(pvn.SOURCE_BYTES()) },
        { license: "CC-BY-4.0", url: sourceUrl, version: lastModified, at: "2026-12-14T15:32:49.000Z", sha: fixtureSha256, bytes: fixture.length }, `${caseId} PVN`);
    }
  }
  assert.equal(recordsOf("translate-get").decision.ETAG, "\"client-validator\"", "the client's validator rides the decision");
  for (const portId of ["decision", "page"]) {
    assert.deepEqual(Buffer.from(out2("translate-get-again").port(portId)), Buffer.from(out2("translate-get").port(portId)),
      `a second identical request returns the same ${portId}`);
  }
  const failed = out2("translate-upstream-404");
  assert.deepEqual(failed.decoded.outputs.map((f) => f.portId), ["decision"]);
  const upstreamError = unpackQrp(failed.port("decision"), false);
  assert.deepEqual([upstreamError.KIND, upstreamError.HTTP_STATUS, upstreamError.ERROR_CODE, upstreamError.MESSAGE],
    [qrpKind.Error, 502, "upstream-failed", "source answered HTTP 404"]);
  const notModified = out2("translate-upstream-304");
  assert.deepEqual(notModified.decoded.outputs.map((f) => f.portId), ["decision"], "an upstream 304 is no page");
  const notModifiedError = unpackQrp(notModified.port("decision"), false);
  assert.deepEqual([notModifiedError.KIND, notModifiedError.HTTP_STATUS, notModifiedError.ERROR_CODE, notModifiedError.MESSAGE],
    [qrpKind.Error, 502, "upstream-failed", "source answered HTTP 304"]);
  console.log("PASS translate: $QRP page header + size-prefixed $SPW against the published GFZ rows (LIMIT 2 from 2026-12-12 with " +
    "NEXT_CURSOR, FILTERS DATE In, CURSOR, TO_EPOCH_MS), ETAG = W/\"SHA-256 of the records\", STORED 0; a second identical request " +
    "returns the same 2 records (decision and page byte-identical); upstream 404 and an empty upstream 304 -> $QRP Error 502, no page");

  // What the flow's foundation/http-respond answers for these outputs: the client's If-None-Match reaches it as the
  // decision's ETAG, in the form plan_request gives it (asserted above), here set to the page's own tag.
  stage = "respond";
  const page = recordsOf("translate-get");
  const pageTag = page.header.ETAG;
  const strongForm = pageTag.slice(2);
  const decisionWith = (ETAG) => {
    const decision = unpackQrp(out2("translate-get").port("decision"), false);
    decision.ETAG = ETAG;
    const builder = new flatbuffers.Builder(256);
    QRP.finishQRPBuffer(builder, decision.pack(builder));
    return builder.asUint8Array().slice();
  };
  const qrpType = type("QRP.fbs", "$QRP", "QRP");
  const respond = (id, decision, withPage = true) => ({ id, expect: "ok", request: { methodId: "respond_query",
    inputs: [frame("decision", qrpType, decision), ...(withPage ? [frame("page", qrpType, out2("translate-get").port("page"))] : [])] } });
  const answers = {
    "page": [200, pageTag, undefined],
    "revalidate-weak": [304, pageTag, undefined],
    "revalidate-list": [304, pageTag, undefined],
    "revalidate-star": [304, pageTag, undefined],
    "refuse-400": [400, undefined, "max-age=60"],
    "refuse-404": [404, undefined, "max-age=60"],
    "refuse-405": [405, undefined, "max-age=60"],
    "upstream-502": [502, undefined, "no-store"],
  };
  const outR = await parity("__MODULE_NAME__ foundation/http-respond", [
    respond("page", out2("translate-get").port("decision")),
    respond("revalidate-weak", decisionWith(strongForm)),
    respond("revalidate-list", decisionWith(`"stale", ${strongForm}`)),
    respond("revalidate-star", decisionWith("*")),
    respond("refuse-400", out1("refuse-parameter").port("refusal"), false),
    respond("refuse-404", out1("refuse-schema").port("refusal"), false),
    respond("refuse-405", out1("refuse-method").port("refusal"), false),
    respond("upstream-502", failed.port("decision"), false),
  ], respondWasmPath);
  for (const [caseId, want] of Object.entries(answers)) {
    const { decoded, port } = outR(caseId);
    assert.deepEqual([decoded.statusCode, decoded.outputs.map((f) => f.portId)], [0, ["response"]], caseId);
    const http = decodeHtr(port("response"));
    const header = (name) => http.headers.find((h) => h.name === name)?.value;
    assert.deepEqual([http.status, header("etag"), header("cache-control")], want, caseId);
    if (caseId === "page") assert.deepEqual(Buffer.from(http.body), Buffer.from(out2("translate-get").port("page")), "the page stream verbatim");
  }
  console.log(`PASS respond: foundation/http-respond answers the page 200 with ETag ${pageTag.slice(0, 12)}...", 304 for the ` +
    "client's W/ tag (\"<sha256>\" in the decision), a list holding it and *; 400 / 404 / 405 refusals Cache-Control max-age=60, " +
    "the upstream failure 502 no-store");
  console.log("E2E PASS");
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.message}`);
  process.exitCode = 1;
}
