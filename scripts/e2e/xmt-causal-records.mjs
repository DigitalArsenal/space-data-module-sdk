// E2E (spacedatanetwork-stack#2042): exercise published $XMT causal-rule,
// causal-freeze, causal-evidence recipe, and causal-recommendation report
// records through SDK standards resolution, typed ports, binary runtime
// storage/ingest, and persisted decode.
//
// Keeps MEASURED=false; zero selector, threshold, or domain policy lives in
// the SDK. No local schema override.
//
// usage: node scripts/e2e/xmt-causal-records.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { posix } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import * as flatbuffers from "flatbuffers";
import { FlatcRunner } from "flatc-wasm/runner";
import { XMT, XMTT } from "spacedatastandards.org/lib/js/XMT/XMT.js";
import { XMTAvailableContentT } from "spacedatastandards.org/lib/js/XMT/XMTAvailableContent.js";
import { XMTRecordRefT } from "spacedatastandards.org/lib/js/XMT/XMTRecordRef.js";
import { XMTMeasuredErrorT } from "spacedatastandards.org/lib/js/XMT/XMTMeasuredError.js";
import { XMTCausalSourceClassT } from "spacedatastandards.org/lib/js/XMT/XMTCausalSourceClass.js";
import { XMTCausalRegimeT } from "spacedatastandards.org/lib/js/XMT/XMTCausalRegime.js";
import { XMTCausalRuleLeadT } from "spacedatastandards.org/lib/js/XMT/XMTCausalRuleLead.js";
import { XMTCausalRuleCellT } from "spacedatastandards.org/lib/js/XMT/XMTCausalRuleCell.js";
import { XMTCausalRuleT } from "spacedatastandards.org/lib/js/XMT/XMTCausalRule.js";
import { XMTCausalTuningCandidateT } from "spacedatastandards.org/lib/js/XMT/XMTCausalTuningCandidate.js";
import { XMTCausalFreezeT } from "spacedatastandards.org/lib/js/XMT/XMTCausalFreeze.js";
import { XMTCausalProductT } from "spacedatastandards.org/lib/js/XMT/XMTCausalProduct.js";
import { XMTCausalScoreT } from "spacedatastandards.org/lib/js/XMT/XMTCausalScore.js";
import { XMTCausalPolicyT } from "spacedatastandards.org/lib/js/XMT/XMTCausalPolicy.js";
import { XMTCausalRecommendationT } from "spacedatastandards.org/lib/js/XMT/XMTCausalRecommendation.js";
import { XMTSelectionPolicyT } from "spacedatastandards.org/lib/js/XMT/XMTSelectionPolicy.js";
import { XMTIntegrateRecipeT } from "spacedatastandards.org/lib/js/XMT/XMTIntegrateRecipe.js";
import { XMTIntegratedObjectT } from "spacedatastandards.org/lib/js/XMT/XMTIntegratedObject.js";
import { XMTIntegrateReportT } from "spacedatastandards.org/lib/js/XMT/XMTIntegrateReport.js";
import { XMTReasonCountT } from "spacedatastandards.org/lib/js/XMT/XMTReasonCount.js";
import { xmtAssessmentCategory } from "spacedatastandards.org/lib/js/XMT/xmtAssessmentCategory.js";
import { xmtReferenceCategory } from "spacedatastandards.org/lib/js/XMT/xmtReferenceCategory.js";
import { xmtAccuracyOutcome } from "spacedatastandards.org/lib/js/XMT/xmtAccuracyOutcome.js";
import { xmtRecommendationBasis } from "spacedatastandards.org/lib/js/XMT/xmtRecommendationBasis.js";
import { xmtRecordKind } from "spacedatastandards.org/lib/js/XMT/xmtRecordKind.js";
import { xmtObjectOutcome } from "spacedatastandards.org/lib/js/XMT/xmtObjectOutcome.js";

import { compileModuleFromSource } from "../../src/compiler/compileModule.js";
import { validateArtifactWithStandards } from "../../src/compliance/index.js";
import {
  loadStandardsCatalog,
  resolveStandardsTypeRef,
  validateManifestAgainstStandardsCatalog,
} from "../../src/standards/index.js";
import { decodePluginManifest } from "../../src/manifest/index.js";
import { SDS_MANIFEST_SECTION_NAME } from "../../src/bundle/constants.js";
import { listWasmCustomSections } from "../../src/bundle/wasm.js";
import { decodePluginInvokeResponse } from "../../src/invoke/index.js";
import {
  createFlatBufferStreamIngestor,
  createFlatSqlRuntimeStore,
} from "../../src/runtime-host/index.js";
import { createCidV1Raw } from "../../src/transport/index.js";
import {
  formatParityReport,
  normalizeParityFixture,
  runParityHarness,
} from "../../src/testing/parityHarness.js";
import { defaultParityLaneRunners } from "../../src/testing/parityLanes.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const schemaRoot = new URL("../../node_modules/spacedatastandards.org/schema/", import.meta.url);

const XMT_TYPE = {
  schemaName: "XMT.fbs",
  fileIdentifier: "$XMT",
  rootTypeName: "XMT",
  wireFormat: "flatbuffer",
};
const typeSet = (setId, type) => ({ setId, allowedTypes: [type] });

const manifest = {
  pluginId: "com.digitalarsenal.e2e.xmt-causal-port",
  name: "XMT causal port",
  version: "0.1.0",
  pluginFamily: "analysis",
  capabilities: [],
  externalInterfaces: [],
  invokeSurfaces: ["direct", "command"],
  runtimeTargets: ["browser", "wasmedge"],
  sequentialJustification: {
    kind: "pure-transform",
    detail: "E2E fixture: pure single-shot pass-through with no domain selector or thread spawning.",
  },
  methods: [
    {
      methodId: "echo_xmt",
      displayName: "Echo XMT",
      inputPorts: [
        {
          portId: "causal_in",
          acceptedTypeSets: [typeSet("xmt", XMT_TYPE)],
          minStreams: 1,
          maxStreams: 1,
          required: true,
        },
      ],
      outputPorts: [
        {
          portId: "causal_out",
          acceptedTypeSets: [typeSet("xmt", XMT_TYPE)],
          minStreams: 1,
          maxStreams: 1,
          required: true,
        },
      ],
      maxBatch: 1,
      drainPolicy: "single-shot",
    },
  ],
};

// Pure byte-preserving pass-through: no selector, threshold, or domain policy.
const sourceCode = `
#include "space_data_module_invoke.h"
int echo_xmt(void) {
  const plugin_input_frame_t *frame = plugin_get_input_frame(0);
  if (!frame) {
    plugin_set_error("missing-frame", "No XMT frame was provided.");
    return 3;
  }
  return plugin_push_output("causal_out", "XMT.fbs", "$XMT", frame->payload, frame->payload_length) < 0 ? 1 : 0;
}
`;

function atLeast(version, minimum) {
  const a = String(version).split(".").map(Number);
  const b = String(minimum).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function packXmt(record) {
  const builder = new flatbuffers.Builder(1024);
  builder.finish(record.pack(builder), "$XMT");
  return Uint8Array.from(builder.asUint8Array());
}

function sizePrefix(payload) {
  const frame = new Uint8Array(payload.length + 4);
  new DataView(frame.buffer).setUint32(0, payload.length, true);
  frame.set(payload, 4);
  return frame;
}

async function compileXmtSchema(flatc) {
  const entry = "XMT/main.fbs";
  const seen = new Set();
  async function mount(file) {
    if (seen.has(file)) return;
    seen.add(file);
    const text = await readFile(new URL(file, schemaRoot), "utf8");
    flatc.mountFile("/" + file, text);
    for (const [, relative] of text.matchAll(/^\s*include\s+"([^"]+)";/gm)) {
      await mount(posix.join(posix.dirname(file), relative));
    }
  }
  await mount(entry);
  const out = "/out/XMT";
  flatc.mountFile(out + "/.keep", "");
  const result = flatc.runCommand(["--binary", "--schema", "-o", out, "/" + entry]);
  assert.equal(result.code, 0, result.stderr);
  return {
    name: "XMT",
    fileIdentifier: "$XMT",
    bfbs: flatc.readFile(out + "/main.bfbs").slice(),
  };
}

async function buildCausalFixtures() {
  const tRuleAvail = BigInt(Date.UTC(2026, 11, 1, 0, 0, 0));
  const tFreeze = BigInt(Date.UTC(2026, 11, 5, 12, 0, 0));
  const tOrigin = BigInt(Date.UTC(2026, 11, 8, 0, 0, 0));
  const tTarget = BigInt(Date.UTC(2026, 11, 9, 0, 0, 0));
  const tRefAvail = BigInt(Date.UTC(2026, 11, 9, 6, 0, 0));
  const tScoreAvail = BigInt(Date.UTC(2026, 11, 9, 8, 0, 0));
  const tAsOf = BigInt(Date.UTC(2026, 11, 10, 0, 0, 0));

  const selectorCid = await createCidV1Raw(Buffer.from("sdk-e2e-selector-artifact"));
  const producerCid = await createCidV1Raw(Buffer.from("sdk-e2e-producer-artifact"));
  const scorerCid = await createCidV1Raw(Buffer.from("sdk-e2e-scorer-artifact"));
  const configCid = await createCidV1Raw(Buffer.from("sdk-e2e-pcf-config"));
  const inputCid = await createCidV1Raw(Buffer.from("sdk-e2e-run-input"));
  const scoreInputCid = await createCidV1Raw(Buffer.from("sdk-e2e-eop-input"));

  const predBytes = Buffer.from("sdk-e2e-omm-product");
  const refBytes = Buffer.from("sdk-e2e-oem-reference");
  const predRef = new XMTRecordRefT(
    xmtRecordKind.Omm,
    sha256Hex(predBytes),
    await createCidV1Raw(predBytes),
  );
  const refRef = new XMTRecordRefT(
    xmtRecordKind.Oem,
    sha256Hex(refBytes),
    await createCidV1Raw(refBytes),
  );
  const producerSha = sha256Hex(Buffer.from("sdk-e2e-producer-wasm"));
  const propagatorSha = sha256Hex(Buffer.from("sdk-e2e-propagator-wasm"));

  // 1. $XMT CAUSAL_RULE record
  const ruleXmt = new XMTT();
  ruleXmt.CAUSAL_RULE = new XMTCausalRuleT(
    "catalog-serve/6",
    6,
    [new XMTCausalSourceClassT("public-gp", ["spacetrack", "celestrak"])],
    [new XMTCausalRegimeT("leo-circular", Number.NaN, 11.25, 16.5, Number.NaN, 2000)],
    [
      new XMTCausalRuleCellT(
        "public-gp",
        "leo-circular",
        ["spacetrack"],
        [new XMTCausalRuleLeadT(0, 24, "ap"), new XMTCausalRuleLeadT(24, 120, "sgp4xp")],
      ),
    ],
    [new XMTCausalRuleLeadT(0, 120, "sgp4")],
  );
  const rulePayload = packXmt(ruleXmt);
  const ruleFrame = sizePrefix(rulePayload);
  const ruleCid = await createCidV1Raw(ruleFrame);

  // 2. $XMT CAUSAL_FREEZE record
  const freezeXmt = new XMTT();
  freezeXmt.CAUSAL_FREEZE = new XMTCausalFreezeT(
    "catalog-serve-causal/1",
    tFreeze,
    new XMTAvailableContentT(ruleCid, tRuleAvail),
    new XMTAvailableContentT(selectorCid, tRuleAvail),
    new XMTAvailableContentT(producerCid, tRuleAvail),
    [new XMTAvailableContentT(inputCid, tRuleAvail)],
    10,
    [
      new XMTCausalTuningCandidateT(5, true, 12),
      new XMTCausalTuningCandidateT(10, true, 8),
      new XMTCausalTuningCandidateT(20, false, 0),
    ],
    [sha256Hex(Buffer.from('"norad:25544"'))],
  );
  const freezePayload = packXmt(freezeXmt);
  const freezeFrame = sizePrefix(freezePayload);
  const freezeCid = await createCidV1Raw(freezeFrame);

  // 3. $XMT INTEGRATE_RECIPE carrying XMTCausalPolicy + causal evidence rows
  const currentProduct = new XMTCausalProductT(
    "norad:25544",
    "ap",
    "spacetrack",
    predRef,
    tOrigin,
    producerSha,
    propagatorSha,
    new XMTAvailableContentT(configCid, tRuleAvail),
    [new XMTAvailableContentT(inputCid, tOrigin)],
    true,
    false,
  );
  const causalScore = new XMTCausalScoreT(
    currentProduct,
    tOrigin,
    tTarget,
    refRef,
    tRefAvail,
    xmtReferenceCategory.PreciseOrbit,
    false,
    xmtAssessmentCategory.Forecast,
    xmtAccuracyOutcome.Scored,
    0.412,
    tScoreAvail,
    new XMTAvailableContentT(scorerCid, tRuleAvail),
    [new XMTAvailableContentT(scoreInputCid, tRefAvail)],
  );
  const recipeXmt = new XMTT();
  recipeXmt.INTEGRATE_RECIPE = new XMTIntegrateRecipeT(
    tAsOf,
    null,
    new XMTSelectionPolicyT(
      Number.NaN,
      30,
      7,
      ["spacetrack"],
      [],
      0,
      new XMTCausalPolicyT(
        new XMTAvailableContentT(ruleCid, tRuleAvail),
        new XMTAvailableContentT(freezeCid, tFreeze),
        [currentProduct],
        [causalScore],
        1,
        [new XMTAvailableContentT(selectorCid, tRuleAvail)],
      ),
    ),
    null,
  );
  const recipePayload = packXmt(recipeXmt);
  const recipeFrame = sizePrefix(recipePayload);
  const recipeCid = await createCidV1Raw(recipeFrame);

  // 4. $XMT INTEGRATE_REPORT carrying XMTCausalRecommendation with MEASURED=false
  const reportXmt = new XMTT();
  const recommendation = new XMTCausalRecommendationT(
    0,
    24,
    "ap",
    "ap",
    xmtRecommendationBasis.ObjectScores,
    "public-gp:leo-circular",
    xmtReferenceCategory.PreciseOrbit,
    10,
    [
      new XMTMeasuredErrorT(
        "spacetrack",
        "ap",
        "leo-circular",
        Number.NaN,
        0.412,
        10,
        "norad:25544",
        0.875,
        0,
        24,
      ),
    ],
    null,
    false, // MEASURED stays false per #2042
  );
  reportXmt.INTEGRATE_REPORT = new XMTIntegrateReportT(
    tAsOf,
    null,
    null,
    1,
    1,
    1,
    0,
    1,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    [],
    0,
    null,
    [
      new XMTIntegratedObjectT(
        "norad:25544",
        25544,
        "1998-067A",
        "ISS (ZARYA)",
        true,
        false,
        [],
        "leo-circular",
        [],
        xmtObjectOutcome.Selected,
        [recommendation],
      ),
    ],
    [],
    [],
    recipeCid,
    [new XMTReasonCountT("score-not-available-before-cutoff", 1)],
  );
  const reportPayload = packXmt(reportXmt);
  const reportFrame = sizePrefix(reportPayload);
  const reportCid = await createCidV1Raw(reportFrame);

  return {
    tRuleAvail,
    tFreeze,
    tOrigin,
    tTarget,
    tRefAvail,
    tScoreAvail,
    tAsOf,
    ruleCid,
    freezeCid,
    recipeCid,
    reportCid,
    predRef,
    refRef,
    producerSha,
    propagatorSha,
    records: [
      { kind: "CAUSAL_RULE", payload: rulePayload, frame: ruleFrame, cid: ruleCid },
      { kind: "CAUSAL_FREEZE", payload: freezePayload, frame: freezeFrame, cid: freezeCid },
      { kind: "INTEGRATE_RECIPE", payload: recipePayload, frame: recipeFrame, cid: recipeCid },
      { kind: "INTEGRATE_REPORT", payload: reportPayload, frame: reportFrame, cid: reportCid },
    ],
  };
}

function decodeAndCheckXmt(kind, payload, expected) {
  const copy = Uint8Array.from(payload);
  const bb = new flatbuffers.ByteBuffer(copy);
  assert.equal(XMT.bufferHasIdentifier(bb), true, `${kind}: buffer does not carry $XMT identifier`);
  const xmt = XMT.getRootAsXMT(bb);

  if (kind === "CAUSAL_RULE") {
    const rule = xmt.CAUSAL_RULE();
    assert.ok(rule, "CAUSAL_RULE arm missing");
    assert.equal(rule.NAME(), "catalog-serve/6");
    assert.equal(rule.VERSION(), 6);
    assert.equal(rule.sourceClassesLength(), 1);
    assert.equal(rule.SOURCE_CLASSES(0).NAME(), "public-gp");
    assert.equal(rule.regimesLength(), 1);
    assert.equal(rule.REGIMES(0).NAME(), "leo-circular");
    assert.equal(rule.cellsLength(), 1);
    assert.equal(rule.CELLS(0).LEADS(0).PRODUCT(), "ap");
    assert.equal(rule.defaultLeadsLength(), 1);
    assert.equal(rule.DEFAULT_LEADS(0).PRODUCT(), "sgp4");
  } else if (kind === "CAUSAL_FREEZE") {
    const freeze = xmt.CAUSAL_FREEZE();
    assert.ok(freeze, "CAUSAL_FREEZE arm missing");
    assert.equal(freeze.PROTOCOL(), "catalog-serve-causal/1");
    assert.equal(freeze.FROZEN_AT_MS(), expected.tFreeze);
    assert.equal(freeze.RULE().CID(), expected.ruleCid);
    assert.equal(freeze.RULE().AVAILABLE_AT_MS(), expected.tRuleAvail);
    assert.equal(freeze.MIN_SAMPLES(), 10);
    assert.equal(freeze.candidatesLength(), 3);
    assert.equal(freeze.CANDIDATES(1).MIN_SAMPLES(), 10);
    assert.equal(freeze.CANDIDATES(1).PASSED(), true);
    assert.equal(freeze.CANDIDATES(1).OBJECT_DECISIONS(), 8);
    assert.equal(freeze.tuningObjectSha256Length(), 1);
  } else if (kind === "INTEGRATE_RECIPE") {
    const recipe = xmt.INTEGRATE_RECIPE();
    assert.ok(recipe, "INTEGRATE_RECIPE arm missing");
    assert.equal(recipe.AS_OF_MS(), expected.tAsOf);
    const causal = recipe.SELECTION()?.CAUSAL();
    assert.ok(causal, "SELECTION.CAUSAL missing");
    assert.equal(causal.RULE().CID(), expected.ruleCid);
    assert.equal(causal.FREEZE().CID(), expected.freezeCid);
    assert.equal(causal.currentProductsLength(), 1);
    const product = causal.CURRENT_PRODUCTS(0);
    assert.equal(product.OBJECT_KEY(), "norad:25544");
    assert.equal(product.PRODUCT(), "ap");
    assert.equal(product.PRODUCER_SHA256(), expected.producerSha);
    assert.equal(product.PROPAGATOR_SHA256(), expected.propagatorSha);
    assert.equal(product.VALID(), true);
    assert.equal(product.REFUSED(), false);
    assert.equal(causal.scoresLength(), 1);
    const score = causal.SCORES(0);
    assert.equal(score.PREDICTION_ORIGIN_MS(), expected.tOrigin);
    assert.equal(score.TARGET_MS(), expected.tTarget);
    assert.equal(score.REFERENCE_AVAILABLE_AT_MS(), expected.tRefAvail);
    assert.equal(score.SCORE_AVAILABLE_AT_MS(), expected.tScoreAvail);
    assert.equal(score.REFERENCE_CLASS(), xmtReferenceCategory.PreciseOrbit);
    assert.equal(score.ASSESSMENT(), xmtAssessmentCategory.Forecast);
    assert.equal(score.OUTCOME(), xmtAccuracyOutcome.Scored);
    assert.equal(score.ERROR_3D_KM(), 0.412);
    assert.equal(score.REFERENCE().CID(), expected.refRef.CID);
    assert.equal(causal.SCORE_ROWS(), 1);
  } else if (kind === "INTEGRATE_REPORT") {
    const report = xmt.INTEGRATE_REPORT();
    assert.ok(report, "INTEGRATE_REPORT arm missing");
    assert.equal(report.AS_OF_MS(), expected.tAsOf);
    assert.equal(report.RECIPE_CID(), expected.recipeCid);
    assert.equal(report.causalRejectionsLength(), 1);
    assert.equal(report.CAUSAL_REJECTIONS(0).REASON(), "score-not-available-before-cutoff");
    assert.equal(report.CAUSAL_REJECTIONS(0).COUNT(), 1);
    assert.equal(report.objectsLength(), 1);
    const obj = report.OBJECTS(0);
    assert.equal(obj.KEY(), "norad:25544");
    assert.equal(obj.recommendationsLength(), 1);
    const rec = obj.RECOMMENDATIONS(0);
    assert.equal(rec.LEAD_START_HOURS(), 0);
    assert.equal(rec.LEAD_END_HOURS(), 24);
    assert.equal(rec.SELECTED_PRODUCT(), "ap");
    assert.equal(rec.AVAILABLE_PRODUCT(), "ap");
    assert.equal(rec.BASIS(), xmtRecommendationBasis.ObjectScores);
    assert.equal(rec.CELL(), "public-gp:leo-circular");
    assert.equal(rec.REFERENCE_CLASS(), xmtReferenceCategory.PreciseOrbit);
    assert.equal(rec.SAMPLES(), 10);
    assert.equal(rec.MEASURED(), false, "MEASURED must remain false");
    assert.equal(rec.scoresLength(), 1);
    assert.equal(rec.SCORES(0).OBJECT_KEY(), "norad:25544");
    assert.equal(rec.SCORES(0).MEDIAN_3D_KM(), 0.412);
    assert.equal(rec.SCORES(0).P95_3D_KM(), 0.875);
  } else {
    assert.fail(`unexpected fixture kind: ${kind}`);
  }
}

async function main() {
  const started = Date.now();
  const dir = await mkdtemp(path.join(os.tmpdir(), "sdm-xmt-causal-e2e-"));
  let rows;
  try {
    // --- 1. Pin & released tarball check (no local schema override) ------------------------------
    const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const pinned = pkg.dependencies["spacedatastandards.org"];
    const installed = JSON.parse(
      await readFile(require.resolve("spacedatastandards.org/package.json"), "utf8"),
    ).version;
    assert.match(pinned, /^\d+\.\d+\.\d+$/, `spacedatastandards.org must be pinned exactly, got ${pinned}`);
    assert.equal(installed, pinned, `installed spacedatastandards.org ${installed} != pinned ${pinned}`);
    assert.ok(atLeast(installed, "1.333.0"), `spacedatastandards.org ${installed} predates 1.333.0 (XMT causal records)`);
    const lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
    const resolved = lock?.packages?.["node_modules/spacedatastandards.org"]?.resolved ?? "";
    assert.match(resolved, /^https:\/\//, `package-lock.json must resolve spacedatastandards.org from a published tarball, got "${resolved}"`);
    console.log(`pin: spacedatastandards.org@${installed} pinned and resolved from published tarball`);

    // --- 2. SDK standards resolution -------------------------------------------------------------
    const catalog = await loadStandardsCatalog();
    const xmtCanonical = resolveStandardsTypeRef({ schemaName: "XMT.fbs", fileIdentifier: "$XMT" }, catalog);
    const xmtPathForm = resolveStandardsTypeRef({ schemaName: "XMT/main.fbs", fileIdentifier: "$XMT" }, catalog);
    assert.ok(xmtCanonical, "standards catalog missing XMT.fbs / $XMT");
    assert.equal(xmtCanonical.rootTypeName, "XMT");
    assert.equal(xmtPathForm?.schemaCode, "XMT");
    assert.ok(atLeast(xmtCanonical.version, "1.248.4"), `XMT version ${xmtCanonical.version} predates 1.248.4`);
    for (const token of [
      "table XMTCausalRule",
      "table XMTCausalFreeze",
      "table XMTCausalPolicy",
      "table XMTCausalProduct",
      "table XMTCausalScore",
      "table XMTCausalRecommendation",
    ]) {
      assert.ok(xmtCanonical.idl.includes(token), `XMT catalog IDL missing ${token}`);
    }
    const stdCheck = await validateManifestAgainstStandardsCatalog(manifest);
    assert.equal(stdCheck.issues.length, 0, `standards manifest check failed: ${JSON.stringify(stdCheck.issues)}`);
    console.log(`standards: $XMT (XMT.fbs / XMT/main.fbs, v${xmtCanonical.version}) resolved with all causal tables`);

    // --- 3. Typed $XMT ports: compile, embed $PLG, run browser + WasmEdge parity -----------------
    const validation = await validateArtifactWithStandards({ manifest });
    assert.equal(validation.ok, true, `typed $XMT manifest rejected: ${JSON.stringify(validation.errors)}`);
    const wasmPath = path.join(dir, "xmt-echo.wasm");
    const compiled = await compileModuleFromSource({
      manifest,
      sourceCode,
      language: "c",
      threadModel: "wasi-sequential",
      outputPath: wasmPath,
      compileCache: { dir: path.join(dir, "cache") },
    });
    assert.equal(compiled.report.ok, true, "compiled $XMT module failed artifact compliance");
    const section = listWasmCustomSections(compiled.wasmBytes).find(
      (entry) => entry.name === SDS_MANIFEST_SECTION_NAME,
    );
    assert.ok(section, "compiled module missing embedded $PLG manifest");
    const embedded = decodePluginManifest(section.dataBytes);
    const ports = (embedded.methods?.[0]?.inputPorts ?? []).concat(
      embedded.methods?.[0]?.outputPorts ?? [],
    );
    assert.equal(ports.length, 2);
    for (const port of ports) {
      const type = port.acceptedTypeSets?.[0]?.allowedTypes?.[0];
      assert.equal(type?.fileIdentifier, "$XMT");
      assert.equal(type?.schemaName, "XMT.fbs");
    }

    const fixtures = await buildCausalFixtures();
    const ruleRec = fixtures.records[0];
    const reportRec = fixtures.records[3];
    const plan = await normalizeParityFixture({
      name: "xmt-causal-echo",
      cases: [
        {
          id: "causal-rule",
          request: {
            methodId: "echo_xmt",
            inputs: [
              {
                portId: "causal_in",
                payloadBase64: Buffer.from(ruleRec.payload).toString("base64"),
                typeRef: XMT_TYPE,
              },
            ],
          },
        },
        {
          id: "causal-report",
          request: {
            methodId: "echo_xmt",
            inputs: [
              {
                portId: "causal_in",
                payloadBase64: Buffer.from(reportRec.payload).toString("base64"),
                typeRef: XMT_TYPE,
              },
            ],
          },
        },
      ],
    });
    const captured = [];
    const laneRunners = Object.fromEntries(
      ["browser", "wasmedge"].map((lane) => [
        lane,
        async (context) => {
          const runs = await defaultParityLaneRunners[lane](context);
          captured.push(...runs.map((run) => ({ ...run, lane })));
          return runs;
        },
      ]),
    );
    const parityReport = await runParityHarness({
      wasmPath,
      plan,
      lanes: ["browser", "wasmedge"],
      laneRunners,
      log: (line) => console.error(line),
    });
    assert.equal(parityReport.ok, true, formatParityReport(parityReport));
    assert.equal(captured.length, 4);
    for (const run of captured) {
      const response = decodePluginInvokeResponse(run.stdout);
      assert.equal(response.statusCode, 0, `${run.lane}/${run.caseId}: status ${response.statusCode}`);
      const outBytes = new Uint8Array(response.outputs[0].payload);
      const expectedRec = run.caseId === "causal-rule" ? ruleRec : reportRec;
      assert.equal(Buffer.compare(Buffer.from(outBytes), Buffer.from(expectedRec.payload)), 0);
      decodeAndCheckXmt(expectedRec.kind, outBytes, fixtures);
    }
    console.log(
      `ports: ${compiled.wasmBytes.length} B module passed browser + WasmEdge parity for $XMT CAUSAL_RULE and INTEGRATE_REPORT (MEASURED=false)`,
    );

    // --- 4. Binary runtime storage/ingest + durable reopen + persisted decode --------------------
    const flatc = await FlatcRunner.init();
    const xmtSchema = await compileXmtSchema(flatc);
    const storeOptions = { engine: { root: path.join(dir, "store") }, schemas: [xmtSchema] };
    rows = createFlatSqlRuntimeStore(storeOptions);
    const ingestor = createFlatBufferStreamIngestor({ rows });
    const stream = Buffer.concat(fixtures.records.map((item) => item.frame));
    for (let at = 0; at < stream.length; at += 19) {
      await ingestor.pushBytes(stream.subarray(at, at + 19));
    }
    await ingestor.finish();
    assert.equal(ingestor.stats.framesAppended, fixtures.records.length);

    const listed = await rows.listRows("$XMT");
    assert.equal(listed.length, fixtures.records.length);

    // Deduplication check: re-appending identical binary payloads returns the same durable handles.
    const handles = [];
    for (const [index, item] of fixtures.records.entries()) {
      const handle = await rows.appendRow({ schemaFileId: "$XMT", payload: item.payload });
      assert.deepEqual(handle, listed[index].handle);
      handles.push(handle);
    }
    assert.equal((await rows.listRows("$XMT")).length, fixtures.records.length);

    // Close and reopen from disk, then decode every persisted record independently.
    await rows.close();
    rows = createFlatSqlRuntimeStore(storeOptions);
    assert.equal((await rows.listRows("$XMT")).length, fixtures.records.length);

    for (const [index, item] of fixtures.records.entries()) {
      const persisted = await rows.resolveRow(handles[index]);
      assert.ok(persisted, `missing persisted row for ${item.kind}`);
      assert.deepEqual(persisted.handle, handles[index]);
      assert.equal(persisted.handle.schemaFileId, "$XMT");
      assert.deepEqual(persisted.payload, item.payload);
      assert.equal(await createCidV1Raw(sizePrefix(persisted.payload)), item.cid);
      decodeAndCheckXmt(item.kind, persisted.payload, fixtures);
    }
    console.log(
      `storage: 4 canonical $XMT causal records (${stream.length} B streamed in 19 B chunks) ingested, deduplicated, reopened from disk, CID-verified, and decoded with MEASURED=false`,
    );

    console.log(`XMT-CAUSAL-RECORDS E2E PASS in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } finally {
    await rows?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.log(`XMT-CAUSAL-RECORDS E2E FAIL: ${error?.stack ?? error}`);
  process.exit(1);
});
