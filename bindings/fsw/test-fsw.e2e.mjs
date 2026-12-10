#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FSW_DIR = __dirname;
const REPO_ROOT = path.resolve(__dirname, "..", "..");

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

function num(report, key) {
  const raw = report.get(key);
  assert.ok(raw !== undefined, `Missing key in FSW verification report: ${key}`);
  const val = Number(raw);
  assert.ok(Number.isFinite(val), `Non-numeric value for ${key}: ${raw}`);
  return val;
}

function parseArchiveSectionSizes(sizeBin, archivePath) {
  const raw = runChecked(sizeBin, [archivePath]);
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  assert.ok(lines.length >= 2, `Unexpected size output:\n${raw}`);

  const header = lines[0];
  let totalText = 0;
  let totalData = 0;
  let totalBss = 0;
  const perObject = [];

  if (header.includes("__TEXT")) {
    // Apple / Mach-O BSD size output:
    //   __TEXT __DATA __OBJC others dec hex
    // Use `size -m` to separate __text, __const, __data, __bss accurately.
    for (const line of lines.slice(1)) {
      const m = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+[0-9a-fA-F]+\s+(.+)$/);
      if (!m) continue;
      const textSeg = Number(m[1]);
      const dataSeg = Number(m[2]);
      const objName = m[6].replace(/^.*\(([^)]+)\)$/, "$1");
      totalText += textSeg;
      perObject.push({ obj: objName, text: textSeg, data: dataSeg, bss: 0 });
    }

    const detailed = runChecked(sizeBin, ["-m", archivePath]);
    let dataBytes = 0;
    let bssBytes = 0;
    for (const line of detailed.split(/\r?\n/)) {
      const bssMatch = line.match(/Section\s*\(__DATA,\s*__(?:bss|common|zerofill)\):\s*(\d+)/);
      if (bssMatch) {
        bssBytes += Number(bssMatch[1]);
        continue;
      }
      const dataMatch = line.match(/Section\s*\(__DATA,\s*__data\):\s*(\d+)/);
      if (dataMatch) {
        dataBytes += Number(dataMatch[1]);
      }
    }
    totalData = dataBytes;
    totalBss = bssBytes;
  } else {
    // GNU binutils size output:
    //   text data bss dec hex filename
    for (const line of lines.slice(1)) {
      const m = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+[0-9a-fA-F]+\s+(.+)$/);
      if (!m) continue;
      const t = Number(m[1]);
      const d = Number(m[2]);
      const b = Number(m[3]);
      totalText += t;
      totalData += d;
      totalBss += b;
      perObject.push({ obj: m[5], text: t, data: d, bss: b });
    }
  }

  assert.ok(perObject.length >= 3, `Expected >= 3 object members in libsdm_fsw.a, got ${perObject.length}`);
  return { totalText, totalData, totalBss, perObject, raw };
}

function auditStaticZeroHeap(nmBin, archivePath) {
  const nmOut = runChecked(nmBin, ["-u", archivePath]);
  const undefinedSyms = [];
  for (const rawLine of nmOut.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.endsWith(":")) continue;
    // Strip optional leading 'U ' (GNU nm) or whitespace
    const sym = line.replace(/^[Uu]\s+/, "").trim();
    if (sym) {
      undefinedSyms.push(sym);
    }
  }

  const forbiddenPatterns = [
    /^_?(?:malloc|calloc|realloc|free|valloc|pvalloc|posix_memalign|aligned_alloc)$/,
    /^_?_Zn[wa][mj](?:RKSt9nothrow_t)?$/,
    /^_?_Zd[la]Pv[mj]?$/,
    /^_?__cxa_(?:throw|begin_catch|end_catch|allocate_exception|rethrow|guard_acquire|guard_release|atexit)/,
    /^_?__gxx_personality/,
    /^_?_Unwind_/,
    /^_?_ZNSt/,
    /^_?_ZNKSt/,
    /^_?_ZSt/,
    /std::/,
  ];

  const violations = [];
  for (const sym of undefinedSyms) {
    for (const re of forbiddenPatterns) {
      if (re.test(sym)) {
        violations.push(sym);
        break;
      }
    }
  }

  return { undefinedSyms, violations, raw: nmOut };
}

function verifyToolchainProfiles() {
  const m7Path = path.join(FSW_DIR, "toolchains/arm-none-eabi-cortex-m7.cmake");
  const rv32Path = path.join(FSW_DIR, "toolchains/riscv32-flight.cmake");
  assert.ok(fs.existsSync(m7Path), `Missing Cortex-M7 toolchain file: ${m7Path}`);
  assert.ok(fs.existsSync(rv32Path), `Missing RISC-V RV32 toolchain file: ${rv32Path}`);

  const m7 = fs.readFileSync(m7Path, "utf8");
  assert.match(m7, /CMAKE_SYSTEM_NAME\s+Generic/);
  assert.match(m7, /-mcpu=cortex-m7/);
  assert.match(m7, /-mfpu=fpv5-d16/);
  assert.match(m7, /-mfloat-abi=hard/);
  assert.match(m7, /-fno-exceptions/);
  assert.match(m7, /-fno-rtti/);

  const rv32 = fs.readFileSync(rv32Path, "utf8");
  assert.match(rv32, /CMAKE_SYSTEM_NAME\s+Generic/);
  assert.match(rv32, /-march=rv32imafdc/);
  assert.match(rv32, /-mabi=ilp32d/);
  assert.match(rv32, /-fno-exceptions/);
  assert.match(rv32, /-fno-rtti/);
}

function main() {
  const cmakeBin = resolveTool("cmake", ["/opt/homebrew/bin/cmake", "/usr/local/bin/cmake", "/usr/bin/cmake"]);
  const ccBin = resolveTool("cc", ["/usr/bin/cc", "/usr/bin/clang", "/usr/bin/gcc"]);
  const nmBin = resolveTool("nm", ["/usr/bin/nm", "/opt/homebrew/opt/llvm/bin/llvm-nm"]);
  const sizeBin = resolveTool("size", ["/usr/bin/size", "/opt/homebrew/opt/llvm/bin/llvm-size"]);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "sdm-fsw-e2e-"));
  const buildDir = path.join(workDir, "build");
  const installDir = path.join(workDir, "install");

  try {
    // 1. Strict ISO C99 public header verification
    console.log("== 1/5 Strict ISO C99 header & toolchain profile audit");
    const c99Probe = path.join(workDir, "fsw_c99_probe.c");
    fs.writeFileSync(
      c99Probe,
      [
        '#include "sdm_fsw.h"',
        "int fsw_c99_abi_ok(void) {",
        "  sdm_fsw_state_t s;",
        "  sdm_fsw_ekf_t e;",
        "  sdm_fsw_station_t st;",
        "  sdm_fsw_pass_t p;",
        "  (void)s; (void)e; (void)st; (void)p;",
        "  return (int)(SDM_FSW_ABI_VERSION + SDM_FSW_MAX_STATIONS + SDM_FSW_MAX_PASSES);",
        "}",
        "",
      ].join("\n"),
    );
    runChecked(ccBin, [
      "-std=c99",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-pedantic",
      "-fsyntax-only",
      `-I${path.join(FSW_DIR, "include")}`,
      c99Probe,
    ]);
    verifyToolchainProfiles();

    // 2. Configure, build, and install bindings/fsw static library + C99 verify harness
    console.log("== 2/5 Configure, build, and install bindings/fsw (libsdm_fsw.a)");
    runChecked(cmakeBin, [
      "-S", FSW_DIR,
      "-B", buildDir,
      "-DCMAKE_BUILD_TYPE=Release",
      `-DCMAKE_INSTALL_PREFIX=${installDir}`,
      "-DSDM_FSW_BUILD_VERIFY=ON",
      "-DSDM_FSW_POISON_HEAP=ON",
    ]);
    runChecked(cmakeBin, ["--build", buildDir, "--config", "Release", "--parallel"]);
    runChecked(cmakeBin, ["--install", buildDir, "--config", "Release"]);

    const archivePath = path.join(buildDir, "libsdm_fsw.a");
    const installedArchive = path.join(installDir, "lib/libsdm_fsw.a");
    const installedHeader = path.join(installDir, "include/sdm_fsw.h");
    const verifyBin = path.join(buildDir, "sdm_fsw_verify");
    assert.ok(fs.existsSync(archivePath), `Missing static archive: ${archivePath}`);
    assert.ok(fs.existsSync(installedArchive), `Missing installed archive: ${installedArchive}`);
    assert.ok(fs.existsSync(installedHeader), `Missing installed header: ${installedHeader}`);
    assert.ok(fs.existsSync(verifyBin), `Missing C99 harness binary: ${verifyBin}`);

    // 3. Static zero-heap & C++ runtime-free symbol audit (nm -u libsdm_fsw.a)
    console.log("== 3/5 Static zero-heap symbol audit (nm -u libsdm_fsw.a)");
    const nmAudit = auditStaticZeroHeap(nmBin, archivePath);
    assert.equal(
      nmAudit.violations.length,
      0,
      `Forbidden heap/C++ runtime symbols found in libsdm_fsw.a: ${nmAudit.violations.join(", ")}`,
    );

    // Confirm poisoned allocator interposition symbols are linked into sdm_fsw_verify
    const harnessSyms = runChecked(nmBin, [verifyBin]);
    const hasPoisonWrapper =
      process.platform === "linux"
        ? /T\s+__wrap_malloc\b/.test(harnessSyms)
        : /T\s+_?malloc\b/.test(harnessSyms);
    assert.ok(hasPoisonWrapper, "Expected poisoned malloc wrapper symbol in sdm_fsw_verify binary");

    // Negative control: confirm heap poison actively aborts on an intentional malloc()
    const poisonProbe = spawnSync(verifyBin, ["--self-test-poison"], { encoding: "utf8" });
    assert.ok(
      poisonProbe.signal === "SIGABRT" || poisonProbe.status !== 0,
      `Expected --self-test-poison to abort, got status=${poisonProbe.status} signal=${poisonProbe.signal}`,
    );

    // 4. Binary section & RAM struct footprint audit (size libsdm_fsw.a)
    console.log("== 4/5 Binary & static-memory footprint audit (size libsdm_fsw.a)");
    const sizeInfo = parseArchiveSectionSizes(sizeBin, archivePath);
    assert.ok(sizeInfo.totalText > 0, "Expected non-zero .text section in libsdm_fsw.a");
    assert.equal(sizeInfo.totalData, 0, `Expected 0 bytes in .data, got ${sizeInfo.totalData}`);
    assert.equal(sizeInfo.totalBss, 0, `Expected 0 bytes in .bss, got ${sizeInfo.totalBss}`);

    // 5. Execute C99 zero-heap verification harness (all 4 physics benchmarks + heap poison)
    console.log("== 5/5 Execute C99 verification harness with heap poison armed");
    const verifyOut = runChecked(verifyBin, [], { cwd: REPO_ROOT });
    const rep = parseKeyValueReport(verifyOut);

    assert.equal(num(rep, "harness.failed"), 0, `Harness failed with code ${rep.get("harness.fail_code")}`);
    assert.equal(num(rep, "abi.version"), 1, "Unexpected FSW ABI version");

    const sizeofState = num(rep, "sizeof.state");
    const sizeofEkf = num(rep, "sizeof.ekf");
    const sizeofStation = num(rep, "sizeof.station");
    const sizeofPass = num(rep, "sizeof.pass");
    assert.ok(sizeofState > 0 && sizeofState <= 128, `Unexpected sizeof(sdm_fsw_state_t): ${sizeofState}`);
    assert.ok(sizeofEkf > 0 && sizeofEkf <= 4096, `sizeof(sdm_fsw_ekf_t)=${sizeofEkf} exceeds 4096-byte budget`);

    // Benchmark 1: J2 Sun-Synchronous RAAN Drift + Energy Conservation
    const raanAnalytic = num(rep, "b1.raan_analytic_deg");
    const raanNumeric = num(rep, "b1.raan_numeric_deg");
    const raanErr = num(rep, "b1.raan_err_deg");
    const smaDriftM = num(rep, "b1.sma_drift_m");
    const dragLoss = num(rep, "b1.drag_energy_loss_j_kg");
    const geoErrM = num(rep, "b1.geodetic_roundtrip_err_m");
    assert.ok(Math.abs(raanAnalytic - 0.9856) < 0.01, `Unexpected SSO analytical RAAN rate: ${raanAnalytic}`);
    assert.ok(raanErr < 0.05, `J2 SSO RAAN drift error ${raanErr} deg >= 0.05 deg`);
    assert.ok(smaDriftM < 50.0, `Conservative SMA drift ${smaDriftM} m >= 50 m`);
    assert.ok(dragLoss > 1.0, `Expected positive atmospheric drag energy loss at 400 km, got ${dragLoss}`);
    assert.ok(geoErrM < 1.0e-5, `Geodetic round-trip error ${geoErrM} m >= 1e-5 m`);

    // Benchmark 2: GPS PVT 6D Onboard EKF Convergence + NIS + Outlier Rejection
    const posRmse = num(rep, "b2.pos_rmse_m");
    const velRmse = num(rep, "b2.vel_rmse_mps");
    const meanNisAll = num(rep, "b2.mean_nis_all");
    const meanNisPost = num(rep, "b2.mean_nis_post");
    const minChol = num(rep, "b2.min_chol_diag");
    const maxAsym = num(rep, "b2.max_asym");
    assert.ok(posRmse < 3.5, `GPS PVT EKF 3D position RMSE ${posRmse} m >= 3.5 m`);
    assert.ok(velRmse < 0.03, `GPS PVT EKF 3D velocity RMSE ${velRmse} m/s >= 0.03 m/s`);
    assert.equal(num(rep, "b2.spd_ok"), 1, "EKF covariance P failed Cholesky SPD check");
    assert.ok(minChol > 0.0, `Expected positive min Cholesky pivot, got ${minChol}`);
    assert.ok(maxAsym < 1.0e-12, `Expected symmetric covariance P, max_asym=${maxAsym}`);
    assert.ok(meanNisAll >= 3.5 && meanNisAll <= 9.0, `Mean NIS (all) ${meanNisAll} outside [3.5, 9.0]`);
    assert.ok(meanNisPost >= 3.5 && meanNisPost <= 9.0, `Mean NIS (post) ${meanNisPost} outside [3.5, 9.0]`);
    assert.equal(num(rep, "b2.outlier_gated"), 1, "Out-of-family GPS spike was not gated");
    assert.ok(num(rep, "b2.outlier_nis") > 1000.0, `Expected large outlier NIS, got ${rep.get("b2.outlier_nis")}`);
    assert.equal(num(rep, "b2.outlier_state_preserved"), 1, "Gated GPS update mutated EKF state or P");
    assert.equal(num(rep, "b2.gps_pos_3d_ok"), 1, "3D GPS position-only EKF update failed");

    // Benchmark 3: Ground-Station Range + Range-Rate EKF Update
    const rrBefore = num(rep, "b3.err_before_m");
    const rrStep1 = num(rep, "b3.err_after_step1_m");
    const rrFinal = num(rep, "b3.err_final_m");
    assert.equal(num(rep, "b3.monotonic_first_step"), 1, "Range/range-rate update did not reduce initial error");
    assert.ok(rrStep1 < rrBefore, `Expected rrStep1 (${rrStep1}) < rrBefore (${rrBefore})`);
    assert.ok(rrFinal < rrStep1, `Expected rrFinal (${rrFinal}) < rrStep1 (${rrStep1})`);
    assert.equal(num(rep, "b3.spd_all_steps"), 1, "Covariance P lost SPD during range/range-rate updates");
    assert.equal(num(rep, "b3.outlier_gated"), 1, "Out-of-family range spike was not gated");

    // Benchmark 4: Ground Contact Prediction + Determinism
    const leoPassCount = num(rep, "b4.leo51_pass_count");
    const leoBoulderCount = num(rep, "b4.leo51_boulder_count");
    const leoSvalbardCount = num(rep, "b4.leo51_svalbard_count");
    const maxAosErr = num(rep, "b4.max_aos_el_err_deg");
    const maxLosErr = num(rep, "b4.max_los_el_err_deg");
    const maxTcaErr = num(rep, "b4.max_tca_peak_err_deg");
    assert.ok(leoPassCount >= 3, `Expected >= 3 passes for 51.6 deg LEO, got ${leoPassCount}`);
    assert.equal(leoBoulderCount, leoPassCount, "Expected all 51.6 deg LEO passes at Boulder");
    assert.equal(leoSvalbardCount, 0, "51.6 deg / 550 km LEO must have 0 passes at 78.23 deg N Svalbard");
    assert.equal(num(rep, "b4.order_ok"), 1, "Contact ordering or AOS < TCA < LOS check failed");
    assert.equal(num(rep, "b4.tca_ge_endpoints_ok"), 1, "Max elevation at TCA < AOS/LOS endpoint");
    assert.ok(maxAosErr < 0.01, `AOS elevation error ${maxAosErr} deg >= 0.01 deg`);
    assert.ok(maxLosErr < 0.01, `LOS elevation error ${maxLosErr} deg >= 0.01 deg`);
    assert.ok(maxTcaErr < 0.05, `TCA local-maximum error ${maxTcaErr} deg >= 0.05 deg`);
    assert.equal(num(rep, "b4.bit_identical"), 1, "Repeat contact prediction was not 100% bit-identical");
    assert.equal(num(rep, "b4.buffer_full_ok"), 1, "SDM_FSW_ERR_BUFFER_FULL contract check failed");
    assert.ok(num(rep, "b4.sso_boulder_count") >= 2, "Expected >= 2 Boulder passes for polar SSO");
    assert.ok(num(rep, "b4.sso_svalbard_count") >= 8, "Expected >= 8 Svalbard passes for polar SSO");
    assert.equal(num(rep, "b4.sso_order_ok"), 1, "Polar SSO multi-station ordering check failed");
    assert.ok(num(rep, "b4.sso_max_aos_el_err_deg") < 0.01, "Polar SSO AOS elevation error >= 0.01 deg");
    assert.ok(num(rep, "b4.sso_max_los_el_err_deg") < 0.01, "Polar SSO LOS elevation error >= 0.01 deg");

    // Benchmark 5: Dynamic Heap Poison Audit
    assert.equal(num(rep, "heap.poison_enabled"), 1, "Dynamic heap poison was not enabled");
    assert.equal(num(rep, "heap.alloc_calls"), 0, `Recorded ${rep.get("heap.alloc_calls")} heap allocations`);
    assert.equal(num(rep, "heap.zone_blocks_delta"), 0, "Non-zero malloc zone blocks delta");
    assert.equal(num(rep, "heap.zone_bytes_delta"), 0, "Non-zero malloc zone bytes delta");

    console.log("\n=== ONBOARD FSW STATIC-MEMORY E2E SUMMARY ===");
    console.log(`archive.footprint       = .text=${sizeInfo.totalText} B, .data=${sizeInfo.totalData} B, .bss=${sizeInfo.totalBss} B`);
    for (const obj of sizeInfo.perObject) {
      console.log(`  object                = ${obj.obj}: .text=${obj.text} B, .data=${obj.data} B, .bss=${obj.bss} B`);
    }
    console.log(`struct.sizeof           = state=${sizeofState} B, ekf=${sizeofEkf} B (limit <= 4096 B), station=${sizeofStation} B, pass=${sizeofPass} B`);
    console.log(`static.zero_heap        = PASS (0 forbidden symbols across ${nmAudit.undefinedSyms.length} undefined refs)`);
    console.log(`dynamic.zero_heap       = PASS (poison_enabled=1, self_test=${poisonProbe.signal || `exit:${poisonProbe.status}`}, alloc_calls=0, zone_blocks_delta=0, zone_bytes_delta=0)`);
    console.log(`b1.sso_raan_drift       = numeric=${raanNumeric.toFixed(6)} deg/day vs analytic=${raanAnalytic.toFixed(6)} deg/day (err=${raanErr.toFixed(6)} deg, sma_drift=${smaDriftM.toFixed(6)} m)`);
    console.log(`b2.gps_pvt_ekf          = pos_rmse=${posRmse.toFixed(4)} m, vel_rmse=${velRmse.toFixed(6)} m/s, mean_nis=${meanNisAll.toFixed(4)} (post=${meanNisPost.toFixed(4)}), outlier_nis=${rep.get("b2.outlier_nis")} GATED`);
    console.log(`b3.range_rate_ekf       = err ${rrBefore.toFixed(2)} m -> step1 ${rrStep1.toFixed(2)} m -> final ${rrFinal.toFixed(2)} m (SPD=1, outlier GATED)`);
    console.log(`b4.contacts_leo51       = ${leoPassCount} Boulder / ${leoSvalbardCount} Svalbard passes (aos_err=${maxAosErr.toFixed(8)} deg, los_err=${maxLosErr.toFixed(8)} deg, tca_err=${maxTcaErr.toFixed(8)} deg, bit_identical=1)`);
    console.log(`b4.contacts_sso_polar   = ${rep.get("b4.sso_boulder_count")} Boulder / ${rep.get("b4.sso_svalbard_count")} Svalbard passes (aos_err=${rep.get("b4.sso_max_aos_el_err_deg")} deg, los_err=${rep.get("b4.sso_max_los_el_err_deg")} deg)`);
    console.log("FSW STATIC-MEMORY E2E: PASS");
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
