/**
 * __MODULE_NAME__ end-to-end SigMF + CCSDS 132.0-B-2 fixture harness on the ONE built artifact
 * (dist/isomorphic/module.wasm):
 *
 *   1. validateArtifactWithStandards at this module's spacedatastandards.org pin;
 *   2. ML-DSA-65 signature verification when signed (signer=test is the SDK test key) and
 *      dist/guest-link verification;
 *   3. Cross-runtime parity across headless browser (COOP/COEP + SharedArrayBuffer) and native
 *      WasmEdge at thread counts 1 and 4 via the SDK parity harness, asserting byte-identical
 *      FlatBuffer responses;
 *   4. Independent verification of decoded $RFO (exact ISS 437.800 MHz -3.300 kHz Doppler ->
 *      +2.2597 km/s range rate using exact SI c = 299792.458 km/s), decoded CCSDS 132.0-B-2
 *      $TMF primary header + OCF + CRC-16-CCITT FECF, and canonical XTCE 1.2 $XTC descriptor.
 *
 *   node tests/e2e_sigmf_fixture.mjs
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
import { encodeModuleConfig } from "space-data-module-sdk/runtime-contracts";
import { defaultParityLaneRunners, normalizeParityFixture, runParityHarness } from "space-data-module-sdk/testing";
import {
  IQC,
  IQCAnnotationT,
  IQCGeolocationT,
  IQCHardwareT,
  IQCSegmentT,
  IQCT,
  rfBandDesignation,
} from "spacedatastandards.org/lib/js/IQC/main.js";
import { RFO, rfDetectionStatus, rfObsType } from "spacedatastandards.org/lib/js/RFO/main.js";
import { TMF, TMFT } from "spacedatastandards.org/lib/js/TMF/main.js";
import { XTC } from "spacedatastandards.org/lib/js/XTC/main.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const standardsRoot = path.dirname(require.resolve("spacedatastandards.org/package.json"));
const wasmPath = path.join(root, "dist", "isomorphic", "module.wasm");
const manifest = JSON.parse(await fs.readFile(path.join(root, "plugin-manifest.json"), "utf8"));
const provenance = JSON.parse(await fs.readFile(path.join(root, "dist", "build-provenance.json"), "utf8"));
const artifact = new Uint8Array(await fs.readFile(wasmPath));
const lanes = (process.env.SDM_PARITY_LANES ?? "browser,wasmedge").split(",").map((lane) => lane.trim());

const type = (schemaName, fileIdentifier, rootTypeName) => ({
  schemaName,
  fileIdentifier,
  rootTypeName,
  wireFormat: "flatbuffer",
});
const configFrame = (values) => ({
  portId: "config",
  typeRef: type("ModuleConfig.fbs", "MCFG", "ModuleConfig"),
  payload: encodeModuleConfig(values),
});

/** Encode the SigMF v1.0.0 metadata fixture into a canonical SDS $IQC FlatBuffer. */
function encodeSigmfMetaToIqc(sigmfMeta, rawMetaBytes) {
  const g = sigmfMeta.global;
  const cap0 = sigmfMeta.captures[0];
  const ann0 = sigmfMeta.annotations[0];
  const [lon, lat, alt] = g["core:geolocation"].coordinates;

  const seg = Object.assign(new IQCSegmentT(), {
    SAMPLE_START: BigInt(cap0["core:sample_start"]),
    CENTER_FREQ_HZ: cap0["core:frequency"],
    DATETIME: cap0["core:datetime"],
  });
  const ann = Object.assign(new IQCAnnotationT(), {
    SAMPLE_START: BigInt(ann0["core:sample_start"]),
    SAMPLE_COUNT: BigInt(ann0["core:sample_count"]),
    FREQ_LOWER_EDGE_HZ: ann0["core:freq_lower_edge"],
    FREQ_UPPER_EDGE_HZ: ann0["core:freq_upper_edge"],
    LABEL: ann0["core:label"],
    COMMENT: ann0["core:comment"],
    GENERATOR: ann0["core:generator"],
  });
  const geo = Object.assign(new IQCGeolocationT(), {
    LATITUDE_DEG: lat,
    LONGITUDE_DEG: lon,
    ALTITUDE_M: alt,
    METHOD: "station-registry",
  });
  const hw = Object.assign(new IQCHardwareT(), {
    DESCRIPTION: g["core:hw"],
    ANTENNA: g["sdn:antenna"],
    RECORDER: g["core:recorder"],
  });
  const iqc = Object.assign(new IQCT(), {
    ID: g["sdn:capture_id"],
    CAPTURE_ID: g["sdn:capture_id"],
    SOURCE_NAME: g["sdn:source_name"],
    SOURCE_SHA256: createHash("sha256").update(rawMetaBytes).digest("hex"),
    TITLE: "ISS 437.800 MHz UHF Doppler Reference Pass",
    DESCRIPTION: g["core:description"],
    AUTHOR: g["core:author"],
    SIGMF_VERSION: g["core:version"],
    DATATYPE: g["core:datatype"],
    SAMPLE_RATE_HZ: g["core:sample_rate"],
    NUM_CHANNELS: g["core:num_channels"],
    CENTER_FREQ_HZ: cap0["core:frequency"],
    FREQ_LOWER_EDGE_HZ: ann0["core:freq_lower_edge"],
    FREQ_UPPER_EDGE_HZ: ann0["core:freq_upper_edge"],
    SAMPLE_COUNT: BigInt(ann0["core:sample_count"]),
    DURATION_SECONDS: ann0["core:sample_count"] / g["core:sample_rate"],
    METADATA_ONLY: g["core:metadata_only"],
    CAPTURE_START: cap0["core:datetime"],
    SEGMENTS: [seg],
    ANNOTATIONS: [ann],
    LABELS: ["iss", "amateur-uhf"],
    GEOLOCATION: geo,
    HARDWARE: hw,
    SIGNAL_NAME: g["sdn:signal_name"],
    MODULATION: g["sdn:modulation"],
    BAND: rfBandDesignation.UHF,
    NORAD_CAT_ID: g["sdn:norad_cat_id"],
    OBJECT_ID: g["sdn:object_id"],
    LICENSE: g["core:license"],
  });

  const builder = new flatbuffers.Builder(1024);
  IQC.finishIQCBuffer(builder, iqc.pack(builder));
  return builder.asUint8Array();
}

/** CCSDS 132.0-B-2 Annex B CRC-16-CCITT (poly 0x1021, init 0xFFFF) for building the test frame vector. */
function ccsdsCrc16Ccitt(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** Build an authoritative CCSDS 132.0-B-2 Telemetry Transfer Frame octet vector. */
function buildCcsdsTransferFrameVector() {
  const version = 0;
  const scid = 0x1a5; // 421
  const vcid = 3;
  const ocfFlag = 1;
  const mcCount = 42;
  const vcCount = 7;
  const secHdrFlag = 0;
  const synchFlag = 0;
  const pktOrderFlag = 0;
  const segLenId = 3; // CCSDS 132.0-B-2 Table 4-1: '11' when synchFlag == 0
  const firstHdrPtr = 0;

  const header = Uint8Array.from([
    ((version & 0x03) << 6) | ((scid >> 4) & 0x3f),
    ((scid & 0x0f) << 4) | ((vcid & 0x07) << 1) | (ocfFlag & 0x01),
    mcCount,
    vcCount,
    ((secHdrFlag & 0x01) << 7) |
      ((synchFlag & 0x01) << 6) |
      ((pktOrderFlag & 0x01) << 5) |
      ((segLenId & 0x03) << 3) |
      ((firstHdrPtr >> 8) & 0x07),
    firstHdrPtr & 0xff,
  ]);
  const payload = Uint8Array.from([
    0x08, 0x01, 0xc0, 0x00, 0x00, 0x09, 0xde, 0xad,
    0xbe, 0xef, 0x49, 0x53, 0x53, 0x32, 0x35, 0x35,
  ]);
  const ocf = Uint8Array.from([0x10, 0x20, 0x30, 0x40]);
  const body = new Uint8Array(header.length + payload.length + ocf.length);
  body.set(header, 0);
  body.set(payload, header.length);
  body.set(ocf, header.length + payload.length);
  const fecf = ccsdsCrc16Ccitt(body);
  const frame = new Uint8Array(body.length + 2);
  frame.set(body, 0);
  frame[body.length] = (fecf >> 8) & 0xff;
  frame[body.length + 1] = fecf & 0xff;
  return { frame, payload, ocf, fecf, scid, vcid, mcCount, vcCount, segLenId, firstHdrPtr };
}

function encodeRawTmfInput(rawBytes) {
  const tmf = Object.assign(new TMFT(), { DATA: Array.from(rawBytes) });
  const builder = new flatbuffers.Builder(256);
  TMF.finishTMFBuffer(builder, tmf.pack(builder));
  return builder.asUint8Array();
}

const rawSigmfBytes = await fs.readFile(path.join(root, "tests", "fixtures", "iss-437m800-pass.sigmf-meta"));
const sigmfMeta = JSON.parse(rawSigmfBytes.toString("utf8"));
const iqcBytes = encodeSigmfMetaToIqc(sigmfMeta, rawSigmfBytes);
const ccsdsVector = buildCcsdsTransferFrameVector();
const corruptedFrame = Uint8Array.from(ccsdsVector.frame);
corruptedFrame[corruptedFrame.length - 1] ^= 0x01; // 1-bit FECF flip

const iqcInput = { portId: "capture", typeRef: type("IQC.fbs", "$IQC", "IQC"), payload: iqcBytes };
const tmfInput = { portId: "frame", typeRef: type("TMF.fbs", "$TMF", "TMF"), payload: encodeRawTmfInput(ccsdsVector.frame) };
const badTmfInput = { portId: "frame", typeRef: type("TMF.fbs", "$TMF", "TMF"), payload: encodeRawTmfInput(corruptedFrame) };

const cases = [
  {
    id: "iss-doppler-rfo",
    expect: "ok",
    request: {
      methodId: "measure_rf_observation",
      inputs: [
        iqcInput,
        configFrame({
          nominal_frequency_hz: 437_800_000,
          sensor_id: "gs-iss-demo-01",
          snr_db: 18.5,
          require_license: true,
        }),
      ],
    },
  },
  {
    id: "iss-doppler-bad-config",
    expect: "ok",
    request: {
      methodId: "measure_rf_observation",
      inputs: [iqcInput, configFrame({ nominal_frequency_hz: -1 })],
    },
  },
  {
    id: "ccsds-tmf-decode",
    expect: "ok",
    request: {
      methodId: "decode_transfer_frame",
      inputs: [
        tmfInput,
        configFrame({ has_fecf: true, verify_fecf: true, expected_scid: ccsdsVector.scid }),
      ],
    },
  },
  {
    id: "ccsds-tmf-bad-crc",
    expect: "ok",
    request: {
      methodId: "decode_transfer_frame",
      inputs: [badTmfInput, configFrame({ has_fecf: true, verify_fecf: true })],
    },
  },
];

let stage = "artifact";
try {
  stage = "validateArtifactWithStandards";
  const report = await validateArtifactWithStandards({
    manifest,
    wasmBytes: artifact,
    standardsRoot,
    sourceName: "plugin-manifest.json",
  });
  assert.equal(report.ok, true, JSON.stringify(report.issues, null, 2));
  const warnings = report.issues.filter((issue) => issue.severity === "warning");
  assert.deepEqual(
    [...new Set(warnings.map((issue) => issue.code))],
    ["no-aligned-peer"],
    "only the variable-length-record note",
  );
  console.log(
    `PASS validateArtifactWithStandards (spacedatastandards.org ${provenance.spacedatastandards}): 0 errors, ` +
      `${warnings.length} no-aligned-peer notes`,
  );

  stage = "signature";
  const verdict = await verifyModuleArtifact(artifact, {
    requireSignature: provenance.signed === true,
    trustedPublicKeys: provenance.signer?.publicKeyHex
      ? [SDK_TEST_SIGNER_PUBLIC_KEY_HEX, provenance.signer.publicKeyHex]
      : [SDK_TEST_SIGNER_PUBLIC_KEY_HEX],
  });
  if (verdict.signed) {
    assert.equal(verdict.verified, true, "signed artifact must verify");
    console.log(
      `PASS signature ${verdict.algorithm} keyId=${verdict.keyId} signer=${verdict.testSigner ? "test" : "other"}`,
    );
  } else {
    console.log("NOTE unsigned build (node build.mjs --unsigned): no signature to verify");
  }

  stage = "guest-link";
  const linkObject = await fs.readFile(path.join(root, "dist", "guest-link", "module-link.o"));
  const link = JSON.parse(await fs.readFile(path.join(root, "dist", "guest-link", "metadata.json"), "utf8"));
  assert.ok(
    linkObject.length > 0 && linkObject.subarray(0, 4).equals(Buffer.from([0, 0x61, 0x73, 0x6d])),
    "module-link.o is a wasm object",
  );
  assert.equal(link.threadModel, manifest.threadModel);
  assert.deepEqual(
    Object.keys(link.methodSymbols).sort(),
    manifest.methods.map((m) => m.methodId).sort(),
  );
  assert.equal(createHash("sha256").update(linkObject).digest("hex"), provenance.guestLink.objectSha256);
  console.log(
    `PASS guest-link dist/guest-link/module-link.o (${linkObject.length} B, ${link.threadModel}), ` +
      `methods ${Object.keys(link.methodSymbols).sort().join(", ")}`,
  );

  stage = "parity";
  const plan = await normalizeParityFixture({ name: "__MODULE_NAME__", threadCounts: [1, 4], cases });
  const stdout = {};
  const laneRunners = Object.fromEntries(
    lanes.map((lane) => [
      lane,
      async (context) => {
        const runs = await defaultParityLaneRunners[lane](context);
        for (const run of runs) stdout[`${lane}/${run.caseId}/${run.threadCount}`] = run.stdout;
        return runs;
      },
    ]),
  );
  const parity = await runParityHarness({ wasmPath, plan, lanes, laneRunners, timeoutMs: 240_000 });
  assert.equal(parity.ok, true, JSON.stringify(parity.failures, null, 2));
  for (const run of parity.runs) {
    assert.equal(run.exitClass, cases.find((c) => c.id === run.caseId).expect, `${run.lane}/${run.caseId}`);
  }
  console.log(
    `PASS parity ${lanes.join(" == ")} at threads 1,4: ${parity.runs.length} runs, ${parity.comparisons} comparisons, ` +
      `module sha256 ${parity.moduleSha256.slice(0, 16)}, WasmEdge ${parity.pin}`,
  );

  const out = (caseId) => {
    const decoded = decodePluginInvokeResponse(stdout[`${lanes[0]}/${caseId}/1`]);
    return { decoded, port: (portId) => decoded.outputs.find((frame) => frame.portId === portId)?.payload };
  };

  stage = "ISS $IQC -> $RFO Doppler";
  const rfoResp = out("iss-doppler-rfo");
  assert.equal(rfoResp.decoded.statusCode, 0, rfoResp.decoded.errorMessage);
  const rfoBytes = rfoResp.port("observation");
  const rfoBb = new flatbuffers.ByteBuffer(rfoBytes);
  assert.equal(RFO.bufferHasIdentifier(rfoBb), true, "$RFO identifier");
  const rfo = RFO.getRootAsRFO(rfoBb);
  const expectedRangeRate = (-299792.458 * -0.0033) / 437.8; // +2.2597421457... km/s
  assert.equal(rfo.SAT_NO(), 25544);
  assert.equal(rfo.ORIG_OBJECT_ID(), "1998-067A");
  assert.equal(rfo.UCT(), false);
  assert.equal(rfo.ID_SENSOR(), "gs-iss-demo-01");
  assert.equal(rfo.OBS_TYPE(), rfObsType.TELEMETRY);
  assert.equal(rfo.DETECTION_STATUS(), rfDetectionStatus.DETECTED);
  assert.ok(Math.abs(rfo.FREQUENCY() - 437.7967) < 1e-9, `FREQUENCY=${rfo.FREQUENCY()}`);
  assert.ok(Math.abs(rfo.NOMINAL_FREQUENCY() - 437.8) < 1e-9, `NOMINAL_FREQUENCY=${rfo.NOMINAL_FREQUENCY()}`);
  assert.ok(Math.abs(rfo.FREQUENCY_SHIFT() - -0.0033) < 1e-9, `FREQUENCY_SHIFT=${rfo.FREQUENCY_SHIFT()}`);
  assert.ok(Math.abs(rfo.RANGE_RATE() - expectedRangeRate) < 1e-9, `RANGE_RATE=${rfo.RANGE_RATE()}`);
  assert.equal(rfo.RANGE_RATE().toFixed(4), "2.2597");
  assert.ok(Math.abs(rfo.BANDWIDTH() - 0.0125) < 1e-9, `BANDWIDTH=${rfo.BANDWIDTH()}`);
  assert.equal(rfo.SNR(), 18.5);
  assert.ok(Math.abs(rfo.SENLAT() - 38.8977) < 1e-9);
  assert.ok(Math.abs(rfo.SENLON() - -77.0365) < 1e-9);
  assert.ok(Math.abs(rfo.SENALT() - 0.015) < 1e-9, `SENALT km=${rfo.SENALT()}`);

  const badCfg = out("iss-doppler-bad-config").decoded;
  assert.notEqual(badCfg.statusCode, 0);
  assert.equal(badCfg.errorCode, "invalid-config");
  assert.equal(badCfg.outputs.length, 0);

  stage = "CCSDS 132.0-B-2 $TMF -> $TMF + $XTC";
  const tmfResp = out("ccsds-tmf-decode");
  assert.equal(tmfResp.decoded.statusCode, 0, tmfResp.decoded.errorMessage);
  const tmfBb = new flatbuffers.ByteBuffer(tmfResp.port("frame"));
  assert.equal(TMF.bufferHasIdentifier(tmfBb), true, "$TMF identifier");
  const tmf = TMF.getRootAsTMF(tmfBb);
  assert.equal(tmf.VERSION(), 0);
  assert.equal(tmf.SPACECRAFT_ID(), ccsdsVector.scid);
  assert.equal(tmf.VIRTUAL_CHANNEL_ID(), ccsdsVector.vcid);
  assert.equal(tmf.OCF_FLAG(), true);
  assert.equal(tmf.MASTER_FRAME_COUNT(), ccsdsVector.mcCount);
  assert.equal(tmf.VIRTUAL_FRAME_COUNT(), ccsdsVector.vcCount);
  assert.equal(tmf.SEC_HDR_FLAG(), false);
  assert.equal(tmf.SYNCH_FLAG(), false);
  assert.equal(tmf.PACKET_ORDER_FLAG(), false);
  assert.equal(tmf.SEGMENT_LENGTH_ID(), ccsdsVector.segLenId);
  assert.equal(tmf.FIRST_HDR_POINTER(), ccsdsVector.firstHdrPtr);
  assert.deepEqual(Array.from(tmf.dataArray()), Array.from(ccsdsVector.payload));
  assert.deepEqual(Array.from(tmf.ocfArray()), Array.from(ccsdsVector.ocf));
  assert.equal(tmf.FECF(), ccsdsVector.fecf);

  const xtcBb = new flatbuffers.ByteBuffer(tmfResp.port("protocol"));
  assert.equal(XTC.bufferHasIdentifier(xtcBb), true, "$XTC identifier");
  const xtc = XTC.getRootAsXTC(xtcBb);
  assert.equal(xtc.NAME(), `ccsds-tm-scid-${ccsdsVector.scid}-vcid-${ccsdsVector.vcid}`);
  const fixedStream = xtc.TELEMETRY_META_DATA().STREAM_SET().FIXED_FRAME_STREAMS(0);
  assert.equal(fixedStream.SYNC_PATTERN(), "1ACFFC1D");
  assert.equal(fixedStream.FRAME_SIZE_IN_BITS(), ccsdsVector.frame.length * 8);

  const badCrc = out("ccsds-tmf-bad-crc").decoded;
  assert.notEqual(badCrc.statusCode, 0);
  assert.equal(badCrc.errorCode, "fecf-mismatch");
  assert.equal(badCrc.outputs.length, 0);

  console.log(
    `PASS outputs: ISS 437.800 MHz Doppler (${rfo.FREQUENCY_SHIFT().toFixed(4)} MHz -> +${rfo.RANGE_RATE().toFixed(4)} km/s), ` +
      `CCSDS 132.0-B-2 SCID=${tmf.SPACECRAFT_ID()} VCID=${tmf.VIRTUAL_CHANNEL_ID()} FECF=0x${tmf.FECF().toString(16).toUpperCase()}, ` +
      `$XTC ${xtc.NAME()} (${fixedStream.FRAME_SIZE_IN_BITS()} bits, ASM ${fixedStream.SYNC_PATTERN()}), bad-config & bad-CRC refused`,
  );
  console.log("E2E PASS");
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.message}`);
  process.exitCode = 1;
}
