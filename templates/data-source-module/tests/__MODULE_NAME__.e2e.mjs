/**
 * __MODULE_NAME__ end to end, on the ONE built artifact (dist/isomorphic/module.wasm):
 *
 *   1. validateArtifactWithStandards at this module's spacedatastandards.org pin;
 *   2. its ML-DSA-65 signature, when the build signed it (signer=test is the SDK test key), and the
 *      guest-link object (dist/guest-link) a flow links it from;
 *   3. the same module bytes on the browser lane (Chromium headless shell, COOP/COEP,
 *      SharedArrayBuffer) and native WasmEdge (the SDK's pinned version), at thread counts 1
 *      and 4: identical exit classes and byte-identical responses, through the SDK parity
 *      harness. SDM_PARITY_LANES adds docker-wasmedge where a Docker daemon runs;
 *   4. the outputs, decoded with the SDK's runtime codecs and the SDS JavaScript classes,
 *      against the published GFZ rows of the fixture (tests/fixtures, retrieved from
 *      kp.gfz.de on 2026-12-14T15:32:49Z; its sunspot column is blanked to -1 because SN is
 *      CC BY-NC 4.0 and the module never reads it).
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
import { decodePluginInvokeResponse } from "space-data-module-sdk/invoke";
import {
  decodeFlowNotice,
  decodeHttpRequest,
  decodeIngestRequest,
  encodeHttpResponse,
  encodeModuleConfig,
  encodeTimerTick,
} from "space-data-module-sdk/runtime-contracts";
import { defaultParityLaneRunners, normalizeParityFixture, runParityHarness } from "space-data-module-sdk/testing";
import { SPW } from "spacedatastandards.org/lib/js/SPW/main.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const standardsRoot = path.dirname(require.resolve("spacedatastandards.org/package.json"));
const wasmPath = path.join(root, "dist", "isomorphic", "module.wasm");
const manifest = JSON.parse(await fs.readFile(path.join(root, "plugin-manifest.json"), "utf8"));
const provenance = JSON.parse(await fs.readFile(path.join(root, "dist", "build-provenance.json"), "utf8"));
const artifact = new Uint8Array(await fs.readFile(wasmPath));
const lanes = (process.env.SDM_PARITY_LANES ?? "browser,wasmedge").split(",").map((lane) => lane.trim());

const fixture = await fs.readFile(path.join(root, "tests", "fixtures", "gfz-kp-ap-f107-nowcast.txt"));
const sourceUrl = "https://kp.gfz.de/fileadmin/files_for_gfz_cms/Kp_ap_Ap_SN_F107_nowcast.txt";
const retrievedMs = Date.UTC(2026, 11, 14, 15, 32, 49);
const lastModified = "Mon, 14 Dec 2026 15:17:39 GMT";
const type = (schemaName, fileIdentifier, rootTypeName) => ({ schemaName, fileIdentifier, rootTypeName, wireFormat: "flatbuffer" });
const tick = { portId: "tick", typeRef: type("TimerTick.fbs", "TICK", "TimerTick"),
  payload: encodeTimerTick({ triggerId: "daily", scheduledMs: retrievedMs, firedMs: retrievedMs, sequence: 1 }) };
const config = (values) => ({ portId: "config", typeRef: type("ModuleConfig.fbs", "MCFG", "ModuleConfig"), payload: encodeModuleConfig(values) });
const response = (status) => ({ portId: "response", typeRef: type("HttpResponse.fbs", "HRSP", "HttpResponse"),
  payload: encodeHttpResponse({ url: sourceUrl, status, retrievedMs, body: fixture,
    headers: { "content-type": "text/plain; charset=utf-8", "last-modified": lastModified } }) });

const cases = [
  { id: "plan-default", expect: "ok", request: { methodId: "plan_requests", inputs: [tick] } },
  { id: "plan-config", expect: "ok", request: { methodId: "plan_requests",
    inputs: [tick, config({ source_url: "https://kp.gfz.de/fileadmin/files_for_gfz_cms/Kp_ap_Ap_SN_F107_since_1932.txt", timeout_ms: 60000 })] } },
  { id: "plan-config-refused", expect: "ok", request: { methodId: "plan_requests", inputs: [tick, config({ timeout_ms: 500 })] } },
  { id: "parse-complete-days", expect: "ok", request: { methodId: "parse_records", inputs: [response(200)] } },
  { id: "parse-partial-days", expect: "ok", request: { methodId: "parse_records", inputs: [response(200), config({ include_partial_days: true })] } },
  // A refusal is an in-band error response (exit 0, status != 0): its bytes are compared too.
  { id: "parse-http-404", expect: "ok", request: { methodId: "parse_records", inputs: [response(404)] } },
];

// The published rows: Kp in tenths (0+ is 3, 1- is 7), ap, Ap, F10.7 observed and adjusted; -1 is missing.
const rows = {
  "2026-12-12": { nd: 21, kp: [20, 33, 20, 13, 3, 7, 17, 7], ap: [7, 18, 7, 5, 2, 3, 6, 3], apAvg: 6, obs: 106.2, adj: 102.9 },
  "2026-12-13": { nd: 22, kp: [7, 0, 0, 0, 0, 3, 3, 13], ap: [3, 0, 0, 0, 0, 2, 2, 5], apAvg: 2, obs: 105.4, adj: 102.1 },
  "2026-12-14": { nd: 23, kp: [23, 23, 17, 20, 17, -1, -1, -1], ap: [9, 9, 6, 7, 6, -1, -1, -1], apAvg: -1, obs: -1, adj: -1 },
};

let stage = "artifact";
try {
  stage = "validateArtifactWithStandards";
  const report = await validateArtifactWithStandards({ manifest, wasmBytes: artifact, standardsRoot, sourceName: "plugin-manifest.json" });
  assert.equal(report.ok, true, JSON.stringify(report.issues, null, 2));
  const warnings = report.issues.filter((issue) => issue.severity === "warning");
  assert.deepEqual([...new Set(warnings.map((issue) => issue.code))], ["no-aligned-peer"], "only the variable-length-record note");
  console.log(`PASS validateArtifactWithStandards (spacedatastandards.org ${provenance.spacedatastandards}): 0 errors, ` +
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

  stage = "parity";
  const plan = await normalizeParityFixture({ name: "__MODULE_NAME__", threadCounts: [1, 4], cases });
  const stdout = {};
  const laneRunners = Object.fromEntries(lanes.map((lane) => [lane, async (context) => {
    const runs = await defaultParityLaneRunners[lane](context);
    for (const run of runs) stdout[`${lane}/${run.caseId}/${run.threadCount}`] = run.stdout;
    return runs;
  }]));
  const parity = await runParityHarness({ wasmPath, plan, lanes, laneRunners, timeoutMs: 240_000 });
  assert.equal(parity.ok, true, JSON.stringify(parity.failures, null, 2));
  for (const run of parity.runs) {
    assert.equal(run.exitClass, cases.find((c) => c.id === run.caseId).expect, `${run.lane}/${run.caseId}`);
  }
  console.log(`PASS parity ${lanes.join(" == ")} at threads 1,4: ${parity.runs.length} runs, ${parity.comparisons} comparisons, ` +
    `module sha256 ${parity.moduleSha256.slice(0, 16)}, WasmEdge ${parity.pin}`);

  const out = (caseId) => {
    const decoded = decodePluginInvokeResponse(stdout[`${lanes[0]}/${caseId}/1`]);
    return { decoded, port: (portId) => decoded.outputs.find((frame) => frame.portId === portId)?.payload };
  };

  stage = "plan outputs";
  for (const [caseId, url, timeoutMs] of [["plan-default", sourceUrl, 30000],
    ["plan-config", "https://kp.gfz.de/fileadmin/files_for_gfz_cms/Kp_ap_Ap_SN_F107_since_1932.txt", 60000]]) {
    const request = decodeHttpRequest(out(caseId).port("request"));
    assert.deepEqual({ method: request.method, url: request.url, headers: request.headers, timeoutMs: request.timeoutMs, maxBytes: request.maxBytes },
      { method: "GET", url, headers: { accept: "text/plain" }, timeoutMs, maxBytes: 8 * 1024 * 1024 }, caseId);
  }
  const badConfig = out("plan-config-refused").decoded;
  assert.deepEqual([badConfig.statusCode !== 0, badConfig.errorCode, badConfig.errorMessage, badConfig.outputs.length],
    [true, "invalid-config", "config.timeout_ms must be a whole Number from 1000 to 120000", 0]);

  stage = "parse outputs";
  const sha256 = createHash("sha256").update(fixture).digest("hex");
  for (const [caseId, days] of [["parse-complete-days", ["2026-12-12", "2026-12-13"]],
    ["parse-partial-days", ["2026-12-12", "2026-12-13", "2026-12-14"]]]) {
    const { port } = out(caseId);
    const stream = port("records");
    const records = [];
    for (let offset = 0; offset < stream.length;) {
      const size = new DataView(stream.buffer, stream.byteOffset + offset, 4).getUint32(0, true);
      records.push(SPW.getSizePrefixedRootAsSPW(new flatbuffers.ByteBuffer(stream.subarray(offset, offset + 4 + size))));
      offset += 4 + size;
    }
    assert.deepEqual(records.map((r) => r.DATE()), days, caseId);
    for (const r of records) {
      const want = rows[r.DATE()];
      const kp = [r.KP1(), r.KP2(), r.KP3(), r.KP4(), r.KP5(), r.KP6(), r.KP7(), r.KP8()];
      const kpSum = want.kp.includes(-1) ? -1 : want.kp.reduce((a, b) => a + b, 0);
      assert.deepEqual(
        { bsrn: r.BSRN(), nd: r.ND(), kp, kpSum: r.KP_SUM(), ap: [r.AP1(), r.AP2(), r.AP3(), r.AP4(), r.AP5(), r.AP6(), r.AP7(), r.AP8()],
          apAvg: r.AP_AVG(), obs: r.F107_OBS(), adj: r.F107_ADJ(), isn: r.ISN(), dataType: r.F107_DATA_TYPE() },
        { bsrn: 2636, nd: want.nd, kp: want.kp, kpSum, ap: want.ap, apAvg: want.apAvg, obs: Math.fround(want.obs), adj: Math.fround(want.adj),
          isn: -1, dataType: 0 }, `${caseId} ${r.DATE()}`);
      const pvn = r.PROVENANCE();
      assert.deepEqual(
        { license: pvn.LICENSE_ID(), url: pvn.SOURCE_URL(), version: pvn.SOURCE_VERSION(), at: pvn.RETRIEVED_AT(), sha: pvn.SOURCE_SHA256(), bytes: Number(pvn.SOURCE_BYTES()) },
        { license: "CC-BY-4.0", url: sourceUrl, version: lastModified, at: "2026-12-14T15:32:49.000Z", sha: sha256, bytes: fixture.length }, `${caseId} PVN`);
    }
    const meta = decodeIngestRequest(port("meta"));
    assert.equal(meta.schema, "SPW.fbs");
    assert.deepEqual([meta.tags.providerId, meta.tags.sourceName, meta.tags.batchId, meta.tags.license], ["gfz", "__MODULE_NAME__", sha256, "CC-BY-4.0"]);
    assert.deepEqual([meta.provenance.sourceSha256, meta.provenance.normalizedCount, meta.provenance.contentType, meta.provenance.retrievedMs],
      [sha256, days.length, "text/plain; charset=utf-8", retrievedMs]);
    const notice = decodeFlowNotice(port("report"));
    assert.deepEqual([notice.count, notice.items], [days.length,
      [`first=${days[0]}`, `last=${days.at(-1)}`, `skipped-partial-days=${3 - days.length}`]]);
  }

  stage = "refusal";
  const refused = decodePluginInvokeResponse(stdout[`${lanes[0]}/parse-http-404/1`]);
  assert.notEqual(refused.statusCode, 0);
  assert.deepEqual([refused.errorCode, refused.errorMessage, refused.outputs.length], ["source-refused", "source answered HTTP 404", 0]);
  console.log("PASS outputs: HttpRequest x2 (config source_url + timeout_ms; timeout_ms 500 refused), $SPW 2 complete + 1 partial day " +
    "against the published GFZ rows, IngestRequest, FlowNotice, HTTP 404 refused");
  console.log("E2E PASS");
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.message}`);
  process.exitCode = 1;
}
