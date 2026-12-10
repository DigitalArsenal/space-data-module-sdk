#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as flatbuffers from "flatbuffers";
import { OEM } from "spacedatastandards.org/lib/js/OEM/OEM.js";
import { ephemerisDataBlock } from "spacedatastandards.org/lib/js/OEM/ephemerisDataBlock.js";
import { OMM } from "spacedatastandards.org/lib/js/OMM/OMM.js";
import { PCE } from "spacedatastandards.org/lib/js/PCE/PCE.js";
import { PCEParameterCatalog } from "spacedatastandards.org/lib/js/PCE/PCEParameterCatalog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function resolveTool(name, candidates = []) {
  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) {
      return cand;
    }
  }
  const probe = spawnSync("which", [name], { encoding: "utf8" });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split("\n")[0];
  }
  throw new Error(`Required toolchain binary not found: ${name}`);
}

function runChecked(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  if (res.status !== 0) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}\n${detail}`);
  }
  return res.stdout;
}

function sha256Hex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function sizePrefixConcat(buffers) {
  const total = buffers.reduce((acc, b) => acc + 4 + b.byteLength, 0);
  const out = Buffer.alloc(total);
  let pos = 0;
  for (const b of buffers) {
    out.writeUInt32LE(b.byteLength, pos);
    Buffer.from(b).copy(out, pos + 4);
    pos += 4 + b.byteLength;
  }
  return out;
}

function buildRealOemFixture() {
  const builder = new flatbuffers.Builder(512);
  const centerName = builder.createString("EARTH");
  const startTime = builder.createString("2026-12-10T18:00:00Z");
  const stopTime = builder.createString("2026-12-10T18:01:00Z");
  const interp = builder.createString("LAGRANGE");
  const ephemData = ephemerisDataBlock.createEphemerisDataVector(builder, [
    6778.137, 0.0, 0.0, 0.0, 7.668557, 0.0,
    6777.901, 460.101, 0.0, -0.521, 7.668201, 0.0,
  ]);
  ephemerisDataBlock.startephemerisDataBlock(builder);
  ephemerisDataBlock.addCenterName(builder, centerName);
  ephemerisDataBlock.addStartTime(builder, startTime);
  ephemerisDataBlock.addStopTime(builder, stopTime);
  ephemerisDataBlock.addInterpolation(builder, interp);
  ephemerisDataBlock.addInterpolationDegree(builder, 5);
  ephemerisDataBlock.addStepSize(builder, 60.0);
  ephemerisDataBlock.addStateVectorSize(builder, 6);
  ephemerisDataBlock.addEphemerisData(builder, ephemData);
  const blockOff = ephemerisDataBlock.endephemerisDataBlock(builder);

  const blocksVec = OEM.createEphemerisDataBlockVector(builder, [blockOff]);
  const classification = builder.createString("UNCLASSIFIED");
  const creationDate = builder.createString("2026-12-10T18:00:00Z");
  const originator = builder.createString("DIGITAL_ARSENAL");
  const messageId = builder.createString("OEM-BINDINGS-P23-001");

  OEM.startOEM(builder);
  OEM.addClassification(builder, classification);
  OEM.addCcsdsOemVers(builder, 3.0);
  OEM.addCreationDate(builder, creationDate);
  OEM.addOriginator(builder, originator);
  OEM.addEphemerisDataBlock(builder, blocksVec);
  OEM.addMessageId(builder, messageId);
  const root = OEM.endOEM(builder);
  OEM.finishOEMBuffer(builder, root);
  return Buffer.from(builder.asUint8Array());
}

function buildRealOmmFixture() {
  const builder = new flatbuffers.Builder(512);
  const creationDate = builder.createString("2026-12-10T18:00:00Z");
  const originator = builder.createString("DIGITAL_ARSENAL");
  const objectName = builder.createString("ISS (ZARYA)");
  const objectId = builder.createString("1998-067A");
  const centerName = builder.createString("EARTH");
  const epoch = builder.createString("2026-12-10T18:00:00.000Z");
  const classification = builder.createString("U");

  OMM.startOMM(builder);
  OMM.addCcsdsOmmVers(builder, 3.0);
  OMM.addCreationDate(builder, creationDate);
  OMM.addOriginator(builder, originator);
  OMM.addObjectName(builder, objectName);
  OMM.addObjectId(builder, objectId);
  OMM.addCenterName(builder, centerName);
  OMM.addEpoch(builder, epoch);
  OMM.addMeanMotion(builder, 15.50123456);
  OMM.addEccentricity(builder, 0.0004215);
  OMM.addInclination(builder, 51.6416);
  OMM.addRaOfAscNode(builder, 123.4567);
  OMM.addArgOfPericenter(builder, 45.6789);
  OMM.addMeanAnomaly(builder, 314.1592);
  OMM.addClassificationType(builder, classification);
  OMM.addNoradCatId(builder, 25544);
  const root = OMM.endOMM(builder);
  OMM.finishOMMBuffer(builder, root);
  return Buffer.from(builder.asUint8Array());
}

function buildRealPceFixture() {
  const builder = new flatbuffers.Builder(512);
  const catalogId = builder.createString("sdn-pce-bindings-v1");
  const providerId = builder.createString("com.digitalarsenal.sdm.native");
  const publishedAt = builder.createString("2026-12-10T18:00:00Z");

  PCEParameterCatalog.startPCEParameterCatalog(builder);
  PCEParameterCatalog.addCatalogId(builder, catalogId);
  PCEParameterCatalog.addProviderId(builder, providerId);
  PCEParameterCatalog.addPublishedAt(builder, publishedAt);
  const catOff = PCEParameterCatalog.endPCEParameterCatalog(builder);

  PCE.startPCE(builder);
  PCE.addCatalog(builder, catOff);
  const root = PCE.endPCE(builder);
  PCE.finishPCEBuffer(builder, root);
  return Buffer.from(builder.asUint8Array());
}

function buildBadIdFixture(validOem) {
  const bad = Buffer.from(validOem);
  bad.write("NOPE", 4, 4, "ascii");
  return bad;
}

function buildCorruptVtableFixture() {
  const buf = Buffer.alloc(32, 0);
  buf.writeUInt32LE(12, 0);      // root table offset = 12
  buf.write("$OEM", 4, 4, "ascii");
  buf.writeInt32LE(-99999, 12);  // out-of-bounds vtable soffset
  return buf;
}

function buildTruncatedStreamFixture(validOem) {
  const out = Buffer.alloc(4 + 16);
  out.writeUInt32LE(validOem.byteLength + 128, 0);
  validOem.subarray(0, 16).copy(out, 4);
  return out;
}

function encodeUleb128(value) {
  const out = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return Buffer.from(out);
}

function buildMinimalWasmWithManifest(manifestPayload) {
  const header = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const secName = Buffer.from("sds.manifest", "utf8");
  const secBody = Buffer.concat([encodeUleb128(secName.length), secName, manifestPayload]);
  const customSection = Buffer.concat([Buffer.from([0x00]), encodeUleb128(secBody.length), secBody]);
  return Buffer.concat([header, customSection]);
}

function parseKeyValueReport(stdout) {
  const map = new Map();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    map.set(line.slice(0, eq), line.slice(eq + 1));
  }
  return map;
}

function main() {
  const cmakeBin = resolveTool("cmake", ["/opt/homebrew/bin/cmake", "/usr/local/bin/cmake", "/usr/bin/cmake"]);
  const cxxBin = resolveTool("clang++", ["/opt/homebrew/opt/llvm/bin/clang++", "/usr/bin/clang++", "/usr/bin/g++"]);
  const ccBin = resolveTool("cc", ["/usr/bin/cc", "/usr/bin/clang", "/usr/bin/gcc"]);
  const dotnetBin = resolveTool("dotnet", ["/usr/local/share/dotnet/dotnet", "/opt/homebrew/bin/dotnet", "/usr/bin/dotnet"]);
  const javacBin = resolveTool("javac", ["/opt/homebrew/opt/openjdk/bin/javac", "/usr/bin/javac"]);
  const javaBin = resolveTool("java", ["/opt/homebrew/opt/openjdk/bin/java", "/usr/bin/java"]);
  const pythonBin = resolveTool("python3", ["/opt/homebrew/bin/python3", "/usr/bin/python3"]);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "sdm-bindings-e2e-"));
  const fixturesDir = path.join(workDir, "fixtures");
  const cppBuildDir = path.join(workDir, "cpp-build");
  const cppInstallDir = path.join(workDir, "cpp-install");
  const javaClassesDir = path.join(workDir, "java-classes");
  const matlabBuildDir = path.join(workDir, "matlab-build");

  try {
    fs.mkdirSync(fixturesDir, { recursive: true });
    fs.mkdirSync(javaClassesDir, { recursive: true });
    fs.mkdirSync(matlabBuildDir, { recursive: true });

    // 1. Generate real binary SDS FlatBuffer fixtures via spacedatastandards.org
    const oemFb = buildRealOemFixture();
    const ommFb = buildRealOmmFixture();
    const pceFb = buildRealPceFixture();
    assert.equal(oemFb.subarray(4, 8).toString("ascii"), "$OEM");
    assert.equal(ommFb.subarray(4, 8).toString("ascii"), "$OMM");
    assert.equal(pceFb.subarray(4, 8).toString("ascii"), "$PCE");

    const batchStream = sizePrefixConcat([oemFb, ommFb, pceFb]);
    const badIdFb = buildBadIdFixture(oemFb);
    const truncatedStream = buildTruncatedStreamFixture(oemFb);
    const corruptVtableFb = buildCorruptVtableFixture();
    const minimalWasm = buildMinimalWasmWithManifest(pceFb);

    fs.writeFileSync(path.join(fixturesDir, "iss.oem.fb"), oemFb);
    fs.writeFileSync(path.join(fixturesDir, "iss.omm.fb"), ommFb);
    fs.writeFileSync(path.join(fixturesDir, "eval.pce.fb"), pceFb);
    fs.writeFileSync(path.join(fixturesDir, "batch_3.stream"), batchStream);
    fs.writeFileSync(path.join(fixturesDir, "bad_id.fb"), badIdFb);
    fs.writeFileSync(path.join(fixturesDir, "truncated.stream"), truncatedStream);
    fs.writeFileSync(path.join(fixturesDir, "corrupt_vtable.fb"), corruptVtableFb);
    fs.writeFileSync(path.join(fixturesDir, "minimal.wasm"), minimalWasm);

    const expectedOemPayloadSha = sha256Hex(sizePrefixConcat([oemFb]));
    const expectedOmmPayloadSha = sha256Hex(sizePrefixConcat([ommFb]));
    const expectedPcePayloadSha = sha256Hex(sizePrefixConcat([pceFb]));
    const expectedBatchPayloadSha = sha256Hex(batchStream);
    const expectedReversePayloadSha = sha256Hex(sizePrefixConcat([pceFb, ommFb, oemFb]));
    const expectedWasmManifestSha = sha256Hex(pceFb);

    // 2. Strict ISO C99 header compatibility check (required by MATLAB loadlibrary and C hosts)
    console.log("== 1/6 Strict ISO C99 header check (sdm_c_api.h)");
    const cProbeFile = path.join(workDir, "c99_probe.c");
    fs.writeFileSync(cProbeFile, '#include "sdm_c_api.h"\nint sdm_c99_ok(void) { return (int)SDM_C_API_ABI_VERSION; }\n');
    runChecked(ccBin, [
      "-std=c99",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-pedantic",
      "-fsyntax-only",
      `-I${path.join(REPO_ROOT, "bindings/cpp/include")}`,
      cProbeFile,
    ]);

    // 3. Build & install native C++17 CMake library + run C++ native E2E
    console.log("== 2/6 Build & run Native C++17 library (libsdm_native)");
    runChecked(cmakeBin, [
      "-S", path.join(REPO_ROOT, "bindings/cpp"),
      "-B", cppBuildDir,
      "-DCMAKE_BUILD_TYPE=Release",
      `-DCMAKE_INSTALL_PREFIX=${cppInstallDir}`,
    ]);
    runChecked(cmakeBin, ["--build", cppBuildDir, "--config", "Release", "--parallel"]);
    runChecked(cmakeBin, ["--install", cppBuildDir, "--config", "Release"]);

    const libFileName = process.platform === "darwin"
      ? "libsdm_native.dylib"
      : process.platform === "win32"
        ? "sdm_native.dll"
        : "libsdm_native.so";
    const nativeLibPath = path.join(
      cppInstallDir,
      process.platform === "win32" ? "bin" : "lib",
      libFileName,
    );
    assert.ok(fs.existsSync(nativeLibPath), `Installed native library missing: ${nativeLibPath}`);
    assert.ok(fs.existsSync(path.join(cppInstallDir, "lib/cmake/SdmNative/SdmNativeConfig.cmake")));
    assert.ok(fs.existsSync(path.join(cppInstallDir, "lib/pkgconfig/sdm-native.pc")));

    const cppE2EBin = path.join(cppBuildDir, process.platform === "win32" ? "Release/sdm_native_e2e.exe" : "sdm_native_e2e");
    const cppOut = runChecked(cppE2EBin, [fixturesDir]);
    const cppReport = parseKeyValueReport(cppOut);

    // 4. Build & run C# / .NET E2E against libsdm_native
    console.log("== 3/6 Build & run C# / .NET binding (SpaceDataModule.Bindings)");
    const dotnetSln = path.join(REPO_ROOT, "bindings/dotnet/SpaceDataModule.Bindings.sln");
    const dotnetTestProj = path.join(REPO_ROOT, "bindings/dotnet/SpaceDataModule.Bindings.Tests/SpaceDataModule.Bindings.Tests.csproj");
    const dotnetBinDir = path.join(workDir, "dotnet-out");
    runChecked(dotnetBin, ["build", dotnetSln, "-c", "Release", "-v", "minimal", `-p:BaseOutputPath=${dotnetBinDir}/`], {
      cwd: REPO_ROOT,
    });
    const dotnetOut = runChecked(
      dotnetBin,
      ["run", "--project", dotnetTestProj, "-c", "Release", "--no-build", `-p:BaseOutputPath=${dotnetBinDir}/`, "--", fixturesDir],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, SDM_NATIVE_LIB_PATH: nativeLibPath },
      },
    );
    const dotnetReport = parseKeyValueReport(dotnetOut);

    // 5. Compile & run Java 22+ FFM E2E against libsdm_native
    console.log("== 4/6 Compile & run Java FFM binding (org.spacedatastandards.sdm)");
    const javaMainDir = path.join(REPO_ROOT, "bindings/java/src/main/java/org/spacedatastandards/sdm");
    const javaTestDir = path.join(REPO_ROOT, "bindings/java/src/test/java/org/spacedatastandards/sdm");
    const javaSources = [
      ...fs.readdirSync(javaMainDir).filter((f) => f.endsWith(".java")).map((f) => path.join(javaMainDir, f)),
      ...fs.readdirSync(javaTestDir).filter((f) => f.endsWith(".java")).map((f) => path.join(javaTestDir, f)),
    ];
    runChecked(javacBin, ["--release", "22", "-Xlint:all,-restricted", "-Werror", "-d", javaClassesDir, ...javaSources]);
    const javaOut = runChecked(
      javaBin,
      [
        "--enable-native-access=ALL-UNNAMED",
        `-Dsdm.native.lib=${nativeLibPath}`,
        "-cp",
        javaClassesDir,
        "org.spacedatastandards.sdm.SdmBindingsE2ETest",
        fixturesDir,
      ],
      { env: { ...process.env, SDM_NATIVE_LIB_PATH: nativeLibPath } },
    );
    const javaReport = parseKeyValueReport(javaOut);

    // 6. Compile unmodified MATLAB MEX gateway (sdm_mex.cpp) & run two-way callback harness
    console.log("== 5/6 Compile & run Two-Way MATLAB MEX C-ABI harness (sdm_mex.cpp)");
    const matlabHarnessBin = path.join(matlabBuildDir, "sdm_mex_harness");
    const libDir = path.dirname(nativeLibPath);
    const rpathFlag = process.platform === "darwin" ? `-Wl,-rpath,${libDir}` : `-Wl,-rpath,${libDir}`;
    runChecked(cxxBin, [
      "-std=c++17",
      "-Wall",
      "-Wextra",
      "-Werror",
      `-I${path.join(REPO_ROOT, "bindings/cpp/include")}`,
      `-I${path.join(REPO_ROOT, "bindings/matlab/test/mex_stub")}`,
      path.join(REPO_ROOT, "bindings/matlab/mex/sdm_mex.cpp"),
      path.join(REPO_ROOT, "bindings/matlab/test/sdm_mex_harness.cpp"),
      `-L${libDir}`,
      rpathFlag,
      "-lsdm_native",
      "-o",
      matlabHarnessBin,
    ]);
    const matlabOut = runChecked(matlabHarnessBin, [fixturesDir]);
    const matlabReport = parseKeyValueReport(matlabOut);

    // 7. Run Python ctypes binding E2E against libsdm_native
    console.log("== 6/6 Run Python native binding (space_data_module_native)");
    const pythonOut = runChecked(
      pythonBin,
      [path.join(REPO_ROOT, "bindings/python/test_bindings_e2e.py"), fixturesDir],
      { env: { ...process.env, SDM_NATIVE_LIB_PATH: nativeLibPath } },
    );
    const pythonReport = parseKeyValueReport(pythonOut);

    // 8. Assert 100% byte-identical parity across ALL 5 languages + independent Node SHA-256 reference!
    const reports = [
      ["cpp", cppReport],
      ["dotnet", dotnetReport],
      ["java", javaReport],
      ["matlab_mex", matlabReport],
      ["python", pythonReport],
    ];

    const parityKeys = [
      "manifest.plugin_id",
      "manifest.version",
      "manifest.abi_version",
      "manifest.method_count",
      "field.oem.classification",
      "field.oem.originator",
      "field.omm.object_name",
      "field.omm.object_id",
      "field.omm.norad_cat_id",
      "field.pce.catalog_id",
      "field.pce.provider_id",
      "sha256.oem_echo",
      "sha256.oem_payload",
      "sha256.omm_echo",
      "sha256.omm_payload",
      "sha256.pce_echo",
      "sha256.pce_payload",
      "sha256.batch_normalize",
      "sha256.batch_payload",
      "sha256.callback_reverse",
      "sha256.callback_payload",
      "sha256.wasm_manifest",
      "err.bad_id",
      "err.truncated",
      "err.corrupt_vtable",
      "err.wrong_schema",
      "err.unknown_method",
      "err.tampered",
    ];

    // Cross-check payload SHA-256 against independent Node crypto reference
    assert.equal(cppReport.get("sha256.oem_payload"), expectedOemPayloadSha, "Node vs C++ OEM payload SHA mismatch");
    assert.equal(cppReport.get("sha256.omm_payload"), expectedOmmPayloadSha, "Node vs C++ OMM payload SHA mismatch");
    assert.equal(cppReport.get("sha256.pce_payload"), expectedPcePayloadSha, "Node vs C++ PCE payload SHA mismatch");
    assert.equal(cppReport.get("sha256.batch_payload"), expectedBatchPayloadSha, "Node vs C++ batch payload SHA mismatch");
    assert.equal(cppReport.get("sha256.callback_payload"), expectedReversePayloadSha, "Node vs C++ callback reverse SHA mismatch");
    assert.equal(cppReport.get("sha256.wasm_manifest"), expectedWasmManifestSha, "Node vs C++ WASM manifest SHA mismatch");

    for (const key of parityKeys) {
      const refVal = cppReport.get(key);
      assert.ok(refVal !== undefined && refVal.length > 0, `Missing key in C++ baseline report: ${key}`);
      for (const [lang, rep] of reports.slice(1)) {
        assert.equal(
          rep.get(key),
          refVal,
          `Parity mismatch on key '${key}': cpp='${refVal}' vs ${lang}='${rep.get(key)}'`,
        );
      }
    }

    console.log("\n=== MULTI-LANGUAGE BYTE-IDENTICAL PARITY SUMMARY ===");
    console.log("Languages verified: C++17 Native === C# / .NET === Java FFM === MATLAB MEX C-ABI === Python ctypes");
    console.log(`sha256.oem_echo         = ${cppReport.get("sha256.oem_echo")}`);
    console.log(`sha256.omm_echo         = ${cppReport.get("sha256.omm_echo")}`);
    console.log(`sha256.pce_echo         = ${cppReport.get("sha256.pce_echo")}`);
    console.log(`sha256.batch_normalize  = ${cppReport.get("sha256.batch_normalize")}`);
    console.log(`sha256.callback_reverse = ${cppReport.get("sha256.callback_reverse")}`);
    console.log(`sha256.wasm_manifest    = ${cppReport.get("sha256.wasm_manifest")}`);
    console.log(`verified_keys           = ${parityKeys.length} keys x ${reports.length} languages`);
    console.log("BINDINGS PARITY E2E: PASS");
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
