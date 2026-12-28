import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as flatbuffers from "flatbuffers";
import { createBrowserModuleHarness } from "../src/host/browserModuleHarness.js";
import { decodePluginInvokeResponse, encodePluginInvokeRequest } from "../src/invoke/codec.js";
import { encodeModuleConfig } from "../src/standards/runtimeContracts.js";
import { resolveWasmEdgeBinary } from "../src/testing/parityLanes.js";
import { stripPublicationRecordCollection } from "../src/transport/records.js";
import {
  IQC,
  IQCAnnotationT,
  IQCGeolocationT,
  IQCHardwareT,
  IQCSegmentT,
  IQCT,
  rfBandDesignation,
} from "spacedatastandards.org/lib/js/IQC/main.js";
import { RFO } from "spacedatastandards.org/lib/js/RFO/main.js";
import { TMF, TMFT } from "spacedatastandards.org/lib/js/TMF/main.js";
import { XTC } from "spacedatastandards.org/lib/js/XTC/main.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(root, "bin", "space-data-module.js");
const devKeypairPath = path.join(root, "test", "support", "dev-module-signing-keypair.json");
const require = createRequire(import.meta.url);
const EXACT_SEMVER = /^\d+\.\d+\.\d+$/;

function run(label, command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 << 20,
    ...options,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  assert.equal(result.status, 0, `${label} exited ${result.status}:\n${output}`);
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", output };
}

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

function buildIssIqcFlatBuffer(sigmfMeta) {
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

function buildCcsdsRawTmfFlatBuffer() {
  const scid = 0x1a5; // 421
  const vcid = 3;
  const ocfFlag = 1;
  const mcCount = 42;
  const vcCount = 7;
  const segLenId = 3;
  const firstHdrPtr = 0;
  const header = Uint8Array.from([
    ((scid >> 4) & 0x3f),
    ((scid & 0x0f) << 4) | ((vcid & 0x07) << 1) | ocfFlag,
    mcCount,
    vcCount,
    (segLenId << 3) | ((firstHdrPtr >> 8) & 0x07),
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

  const tmf = Object.assign(new TMFT(), { DATA: Array.from(frame) });
  const builder = new flatbuffers.Builder(256);
  TMF.finishTMFBuffer(builder, tmf.pack(builder));
  return { inputBytes: builder.asUint8Array(), frame, payload, ocf, fecf, scid, vcid, mcCount, vcCount, segLenId, firstHdrPtr };
}

test(
  "rf-decoder scaffold E2E: init -> compile -> check -> sign -> Node/browser/WasmEdge byte-identical SigMF + CCSDS",
  { timeout: 240_000 },
  async () => {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "sdm-rf-decoder-e2e-"));
    try {
      // 1. CLI help advertises rf-decoder
      const help = run("init --help", process.execPath, [cli, "init", "--help"]);
      assert.match(help.stdout, /--family\s+one of: [^\n]*rf-decoder/);

      // 2. Scaffold into a fresh temp repo layout (`rf-decoder/demo-iss-decoder`)
      const repo = path.join(work, "modules");
      await fs.mkdir(repo, { recursive: true });
      run("git init", "git", ["init", "-q", repo]);
      await fs.writeFile(path.join(repo, ".gitignore"), "node_modules/\n");
      const name = "demo-iss-decoder";
      const moduleRel = `rf-decoder/${name}`;
      const moduleDir = path.join(repo, moduleRel);

      const initRes = run("init rf-decoder", process.execPath, [
        cli,
        "init",
        "--family",
        "rf-decoder",
        "--name",
        name,
        "--out",
        moduleDir,
        "--json",
      ]);
      const initJson = JSON.parse(initRes.stdout);
      assert.equal(initJson.ok, true);
      assert.equal(initJson.family, "rf-decoder");
      assert.equal(initJson.name, name);
      assert.equal(initJson.pluginId, `com.digitalarsenal.rf-decoder.${name}`);

      // Verify zero leftover tokens and exact pins
      const scaffoldFiles = (await fs.readdir(moduleDir, { recursive: true, withFileTypes: true })).filter((e) =>
        e.isFile(),
      );
      for (const entry of scaffoldFiles) {
        const filePath = path.join(entry.parentPath, entry.name);
        assert.doesNotMatch(path.relative(moduleDir, filePath), /__[A-Z0-9_]+__/);
        assert.doesNotMatch(await fs.readFile(filePath, "utf8"), /__[A-Z0-9_]+__/);
      }

      const sdkPkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
      const pkg = JSON.parse(await fs.readFile(path.join(moduleDir, "package.json"), "utf8"));
      const manifest = JSON.parse(await fs.readFile(path.join(moduleDir, "plugin-manifest.json"), "utf8"));
      assert.equal(pkg.name, `@digitalarsenal/sdn-module-rf-decoder-${name}`);
      assert.equal(pkg.dependencies["space-data-module-sdk"], sdkPkg.version);
      assert.match(pkg.dependencies["spacedatastandards.org"], EXACT_SEMVER);
      assert.match(pkg.devDependencies.flatbuffers, EXACT_SEMVER);
      assert.equal(pkg.dependencies.esbuild, undefined);
      assert.equal(pkg.devDependencies.esbuild, undefined);
      assert.equal(manifest.pluginFamily, "rf_decoder");
      assert.deepEqual(manifest.capabilities, []);
      assert.equal(manifest.threadModel, "wasi-sequential");

      const buildSource = await fs.readFile(path.join(moduleDir, "build.mjs"), "utf8");
      assert.equal(/\bconst THREAD_MODEL = "([^"]+)";/.exec(buildSource)?.[1], manifest.threadModel);
      assert.doesNotMatch(buildSource, /JSON\.stringify\(/);

      // Link the local SDK checkout and its pinned SDS/flatbuffers packages into the temp scaffold
      const nmDir = path.join(moduleDir, "node_modules");
      await fs.mkdir(nmDir, { recursive: true });
      const sdsRoot = path.dirname(require.resolve("spacedatastandards.org/package.json"));
      const fbRoot = path.dirname(require.resolve("flatbuffers/package.json"));
      await fs.symlink(root, path.join(nmDir, "space-data-module-sdk"), "dir");
      await fs.symlink(sdsRoot, path.join(nmDir, "spacedatastandards.org"), "dir");
      await fs.symlink(fbRoot, path.join(nmDir, "flatbuffers"), "dir");

      // 3. Compile to dist/isomorphic/module.wasm (unsigned first so CLI sign is exercised explicitly)
      run("build --unsigned", process.execPath, ["build.mjs", "--unsigned"], { cwd: moduleDir });
      const wasmPath = path.join(moduleDir, "dist", "isomorphic", "module.wasm");
      const manifestPath = path.join(moduleDir, "plugin-manifest.json");

      // 4. Run `space-data-module check` on the compiled artifact
      const checkRes = run("space-data-module check", process.execPath, [
        cli,
        "check",
        "--manifest",
        manifestPath,
        "--wasm",
        wasmPath,
        "--json",
      ]);
      const checkJson = JSON.parse(checkRes.stdout);
      assert.equal(checkJson.ok, true, JSON.stringify(checkJson.issues, null, 2));

      // 5. Sign with SDK dev test key (`dev-module-signing-keypair.json`, ML-DSA-65) and verify
      const devKeypair = JSON.parse(await fs.readFile(devKeypairPath, "utf8"));
      const signRes = run("space-data-module sign", process.execPath, [
        cli,
        "sign",
        "--wasm",
        wasmPath,
        "--key",
        devKeypairPath,
        "--out",
        wasmPath,
        "--json",
      ]);
      const signJson = JSON.parse(signRes.stdout);
      assert.equal(signJson.keyId, devKeypair.keyId);

      const verifyRes = run("space-data-module verify", process.execPath, [
        cli,
        "verify",
        "--wasm",
        wasmPath,
        "--key",
        devKeypairPath,
        "--require-signature",
        "--json",
      ]);
      const verifyJson = JSON.parse(verifyRes.stdout);
      assert.equal(verifyJson.verified, true);
      assert.equal(verifyJson.signed, true);
      assert.equal(verifyJson.keyId, devKeypair.keyId);

      // 6. Run the scaffold's own SigMF + CCSDS fixture harness (browser headless Chromium == native WasmEdge at threads 1,4)
      const fixtureE2e = run("tests/e2e_sigmf_fixture.mjs", process.execPath, [
        path.join(moduleDir, "tests", "e2e_sigmf_fixture.mjs"),
      ], { cwd: moduleDir });
      assert.match(fixtureE2e.stdout, /^PASS validateArtifactWithStandards /m);
      assert.match(fixtureE2e.stdout, new RegExp(`^PASS signature .*keyId=${devKeypair.keyId}`, "m"));
      assert.match(fixtureE2e.stdout, /^PASS parity browser == wasmedge at threads 1,4:/m);
      assert.match(fixtureE2e.stdout, /^E2E PASS$/m);

      // 7. Also execute the signed artifact directly in-process in Node (browser harness) AND native WasmEdge CLI,
      //    asserting byte-identical FlatBuffer outputs ($RFO, $TMF, $XTC) and exact decoded fields.
      const sigmfMeta = JSON.parse(
        await fs.readFile(path.join(moduleDir, "tests", "fixtures", "iss-437m800-pass.sigmf-meta"), "utf8"),
      );
      const iqcBytes = buildIssIqcFlatBuffer(sigmfMeta);
      const ccsds = buildCcsdsRawTmfFlatBuffer();
      const wasmBytes = new Uint8Array(await fs.readFile(wasmPath));

      const nodeHarness = await createBrowserModuleHarness({ manifest, wasmSource: wasmBytes });
      const loadableWasm = stripPublicationRecordCollection(wasmBytes);
      const loadableWasmPath = path.join(work, "loadable-module.wasm");
      await fs.writeFile(loadableWasmPath, loadableWasm);
      const wasmedgeBinary = await resolveWasmEdgeBinary();
      const invokeWasmedge = (requestBytes) => {
        const res = spawnSync(wasmedgeBinary, ["--enable-threads", loadableWasmPath], {
          input: Buffer.from(requestBytes),
          maxBuffer: 16 << 20,
        });
        assert.equal(res.status, 0, `wasmedge exited ${res.status}: ${res.stderr?.toString("utf8")}`);
        return new Uint8Array(res.stdout);
      };

      const rfoRequest = {
        methodId: "measure_rf_observation",
        inputs: [
          {
            portId: "capture",
            typeRef: { schemaName: "IQC.fbs", fileIdentifier: "$IQC", rootTypeName: "IQC", wireFormat: "flatbuffer" },
            payload: iqcBytes,
          },
          {
            portId: "config",
            typeRef: { schemaName: "ModuleConfig.fbs", fileIdentifier: "MCFG", rootTypeName: "ModuleConfig", wireFormat: "flatbuffer" },
            payload: encodeModuleConfig({ nominal_frequency_hz: 437_800_000, sensor_id: "gs-iss-demo-01", snr_db: 18.5 }),
          },
        ],
      };
      const tmfRequest = {
        methodId: "decode_transfer_frame",
        inputs: [
          {
            portId: "frame",
            typeRef: { schemaName: "TMF.fbs", fileIdentifier: "$TMF", rootTypeName: "TMF", wireFormat: "flatbuffer" },
            payload: ccsds.inputBytes,
          },
          {
            portId: "config",
            typeRef: { schemaName: "ModuleConfig.fbs", fileIdentifier: "MCFG", rootTypeName: "ModuleConfig", wireFormat: "flatbuffer" },
            payload: encodeModuleConfig({ has_fecf: true, verify_fecf: true, expected_scid: ccsds.scid }),
          },
        ],
      };

      const rfoReqBytes = encodePluginInvokeRequest(rfoRequest);
      const nodeRfoRaw = await nodeHarness.invokeRaw(rfoReqBytes);
      const wasmedgeRfoRaw = invokeWasmedge(rfoReqBytes);
      assert.deepEqual(
        Buffer.from(nodeRfoRaw),
        Buffer.from(wasmedgeRfoRaw),
        "Node direct harness and native WasmEdge must produce byte-identical $RFO response envelopes",
      );

      const tmfReqBytes = encodePluginInvokeRequest(tmfRequest);
      const nodeTmfRaw = await nodeHarness.invokeRaw(tmfReqBytes);
      const wasmedgeTmfRaw = invokeWasmedge(tmfReqBytes);
      assert.deepEqual(
        Buffer.from(nodeTmfRaw),
        Buffer.from(wasmedgeTmfRaw),
        "Node direct harness and native WasmEdge must produce byte-identical $TMF/$XTC response envelopes",
      );

      const rfoDecoded = decodePluginInvokeResponse(nodeRfoRaw);
      assert.equal(rfoDecoded.statusCode, 0);
      const rfo = RFO.getRootAsRFO(new flatbuffers.ByteBuffer(rfoDecoded.outputs[0].payload));
      const expectedRangeRate = (-299792.458 * -0.0033) / 437.8;
      assert.ok(Math.abs(rfo.FREQUENCY() - 437.7967) < 1e-9);
      assert.ok(Math.abs(rfo.FREQUENCY_SHIFT() - -0.0033) < 1e-9);
      assert.ok(Math.abs(rfo.RANGE_RATE() - expectedRangeRate) < 1e-9);
      assert.equal(rfo.RANGE_RATE().toFixed(4), "2.2597");

      const tmfDecoded = decodePluginInvokeResponse(nodeTmfRaw);
      assert.equal(tmfDecoded.statusCode, 0);
      const outTmf = TMF.getRootAsTMF(
        new flatbuffers.ByteBuffer(tmfDecoded.outputs.find((f) => f.portId === "frame").payload),
      );
      const outXtc = XTC.getRootAsXTC(
        new flatbuffers.ByteBuffer(tmfDecoded.outputs.find((f) => f.portId === "protocol").payload),
      );
      assert.equal(outTmf.VERSION(), 0);
      assert.equal(outTmf.SPACECRAFT_ID(), ccsds.scid);
      assert.equal(outTmf.VIRTUAL_CHANNEL_ID(), ccsds.vcid);
      assert.equal(outTmf.OCF_FLAG(), true);
      assert.equal(outTmf.MASTER_FRAME_COUNT(), ccsds.mcCount);
      assert.equal(outTmf.VIRTUAL_FRAME_COUNT(), ccsds.vcCount);
      assert.equal(outTmf.FECF(), ccsds.fecf);
      assert.deepEqual(Array.from(outTmf.dataArray()), Array.from(ccsds.payload));
      assert.deepEqual(Array.from(outTmf.ocfArray()), Array.from(ccsds.ocf));
      assert.equal(outXtc.TELEMETRY_META_DATA().STREAM_SET().FIXED_FRAME_STREAMS(0).SYNC_PATTERN(), "1ACFFC1D");

      // 8. When invoked under the stack check (GAUNTLET_STACK_ROOT set), assert 0 findings under
      //    typed-config and json-boundary on the scaffolded module tree.
      const stackRoot = process.env.GAUNTLET_STACK_ROOT;
      if (stackRoot) {
        const checks = (file) => import(pathToFileURL(path.join(stackRoot, "graph", "checks", file)).href);
        const typedConfig = await checks("typed-config.mjs");
        const jsonBoundary = await checks("json-boundary.mjs");
        const { workTree } = await checks("typed-port-coverage.mjs");
        const tree = workTree(repo);
        const jsonHits = jsonBoundary.measure("modules", tree).filter((hit) => hit.file.startsWith(`${moduleRel}/`));
        assert.deepEqual(jsonHits, [], `json-boundary findings in rf-decoder scaffold: ${JSON.stringify(jsonHits)}`);
        const tc = typedConfig.measure(tree, "modules", typedConfig.loadAllowlist(stackRoot));
        const tcHits = tc.entries.filter(
          (entry) => entry.module === moduleRel || String(entry.file ?? "").startsWith(`${moduleRel}/`),
        );
        assert.deepEqual(tcHits, [], `typed-config findings in rf-decoder scaffold: ${JSON.stringify(tcHits)}`);
      }
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  },
);
