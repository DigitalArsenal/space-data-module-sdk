// The data-source init template, end to end (stack #2295, #2366):
//
//   space-data-module init --family data-source  ->  npm install (this checkout, packed as npm publishes
//   it, plus the scaffold's own pins from the registry)  ->  node build.mjs (SDK clang wasm32-wasip1-threads
//   lane, signed with the SDK test key)  ->  the stack's law checks on the scaffold  ->  flow check and
//   flow compile of the scaffold's flow  ->  the scaffolded module's own E2E: validateArtifactWithStandards,
//   signature, guest-link, browser == WasmEdge byte parity at threads 1 and 4, outputs against the GFZ fixture.
//
// The scaffold is laid out as in space-data-network-modules (data-source/<name>/ in a git tree), with the
// hostcap/http-request and hostcap/storage-ingest its flow names read from that repository's origin/main in
// the stack. The stack's typed-config and json-boundary checks measure it; nothing resolves through this
// checkout's node_modules. Each "PASS [n]" line is the #2366 point it proves.
//
//   GAUNTLET_STACK_ROOT=<stack> node scripts/e2e/data-source-template.mjs
//   (scripts/check.mjs in the stack sets GAUNTLET_STACK_ROOT)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const name = "gfz-kp-source";
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const EXACT = /^\d+\.\d+\.\d+$/;
let stage = "setup";

function run(label, command, args, options = {}) {
  stage = label;
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 << 20, ...options });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  assert.equal(result.status, 0, `${label} exited ${result.status}:\n${output}`);
  return output;
}
const git = (cwd, args, options = {}) => spawnSync("git", ["-C", cwd, ...args], { maxBuffer: 256 << 20, ...options });

const stackRoot = process.env.GAUNTLET_STACK_ROOT;
const work = await fs.mkdtemp(path.join(os.tmpdir(), "sdm-data-source-template-"));
try {
  assert.ok(stackRoot, "GAUNTLET_STACK_ROOT names the stack checkout whose law checks measure the scaffold");
  const checks = (file) => import(pathToFileURL(path.join(stackRoot, "graph", "checks", file)).href);
  const typedConfig = await checks("typed-config.mjs");
  const jsonBoundary = await checks("json-boundary.mjs");
  const { componentRepo, resolveMain, workTree } = await checks("typed-port-coverage.mjs");

  const repo = path.join(work, "modules");
  await fs.mkdir(repo, { recursive: true });
  run("git init", "git", ["init", "-q", repo]);
  await fs.writeFile(path.join(repo, ".gitignore"), "node_modules/\n");
  const moduleRel = `data-source/${name}`;
  const moduleDir = path.join(repo, moduleRel);
  const cli = path.join(root, "bin/space-data-module.js");

  // [9] init --help
  const help = run("init --help", process.execPath, [cli, "init", "--help"]);
  assert.match(help, /--family\s+one of: [^\n]*data-source/);
  assert.match(help, /--plugin-id\s+default com\.digitalarsenal\.<family>\.<name>/);
  console.log("PASS [9] init --help exits 0: families with a template, defaults, the flow it writes");

  const init = run("init", process.execPath, [cli, "init", "--family", "data-source", "--name", name, "--out", moduleDir]);
  console.log(init.split("\n")[0]);

  stage = "scaffold tokens";
  const files = (await fs.readdir(moduleDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  for (const entry of files) {
    const file = path.join(entry.parentPath, entry.name);
    assert.doesNotMatch(path.relative(moduleDir, file), /__[A-Z0-9_]+__/, "token left in a file name");
    assert.doesNotMatch(await fs.readFile(file, "utf8"), /__[A-Z0-9_]+__/, `token left in ${path.relative(moduleDir, file)}`);
  }

  // [1] plugin id, package name and flow id follow the modules repository
  stage = "[1] names";
  const sdk = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  const pkg = JSON.parse(await fs.readFile(path.join(moduleDir, "package.json"), "utf8"));
  const manifest = JSON.parse(await fs.readFile(path.join(moduleDir, "plugin-manifest.json"), "utf8"));
  const flowFile = path.join(moduleDir, "flows", `${name}-ingest.flow.json`);
  const flow = JSON.parse(await fs.readFile(flowFile, "utf8"));
  assert.equal(manifest.pluginId, `com.digitalarsenal.data-source.${name}`);
  assert.match(init, new RegExp(`pluginId=com\\.digitalarsenal\\.data-source\\.${name}\\b`));
  assert.equal(pkg.name, `@digitalarsenal/sdn-module-data-source-${name}`);
  assert.equal(flow.programId, `com.digitalarsenal.flows.${name}-ingest`);
  assert.deepEqual(flow.requiredPlugins, [manifest.pluginId, "com.digitalarsenal.hostcap.http-request", "com.digitalarsenal.hostcap.storage-ingest"]);
  console.log(`PASS [1] pluginId ${manifest.pluginId}, package ${pkg.name}, flow ${flow.programId}`);

  // [2] exact, current pins; [8] esbuild is the SDK's, the scaffold declares none
  stage = "[2] pins";
  const pins = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const [dep, pin] of Object.entries(pins)) assert.match(pin, EXACT, `${dep} is pinned to a range (${pin})`);
  assert.equal(pkg.dependencies["space-data-module-sdk"], sdk.version, "the scaffold pins the SDK that wrote it");
  const latest = (dep) => run(`npm view ${dep}`, npm, ["view", dep, "dist-tags.latest"]).trim();
  for (const dep of ["spacedatastandards.org", "flatbuffers"]) {
    assert.equal(pins[dep], latest(dep), `${dep} is not the current release`);
  }
  console.log(`PASS [2] exact current pins: ${Object.entries(pins).map(([dep, pin]) => `${dep}@${pin}`).join(", ")} (npm latest)`);
  stage = "[8] esbuild";
  assert.equal(pins.esbuild, undefined, "the scaffold declares esbuild");
  assert.match(sdk.dependencies.esbuild ?? "", EXACT, "the SDK depends on an exact esbuild");
  assert.equal(sdk.devDependencies?.esbuild, undefined);

  const tarball = path.join(work, run("npm pack", npm, ["pack", "--silent", "--pack-destination", work], { cwd: root }).trim().split("\n").at(-1));
  run("npm install", npm, ["install", "--no-audit", "--no-fund", "--no-save", tarball], { cwd: moduleDir });
  const sdkDir = path.join(moduleDir, "node_modules/space-data-module-sdk");
  const installed = JSON.parse(await fs.readFile(path.join(sdkDir, "package.json"), "utf8"));
  assert.equal(installed.version, sdk.version);
  assert.equal((await fs.lstat(sdkDir)).isSymbolicLink(), false);
  const esbuildFrom = run("resolve esbuild", process.execPath,
    ["--input-type=module", "-e", "console.log((await import('esbuild')).version)"], { cwd: sdkDir }).trim();
  assert.equal(esbuildFrom, sdk.dependencies.esbuild);
  console.log(`PASS [8] esbuild ${esbuildFrom} arrives with space-data-module-sdk ${installed.version}; the scaffold declares none ` +
    "(the browser lane below runs on it)");

  // [3] build: dist/guest-link, no JSON written by the module's own build
  const env = { ...process.env, SDM_MODULE_SIGNING_KEYPAIR_PATH: path.join(root, "test/support/dev-module-signing-keypair.json") };
  console.log(run("build", npm, ["run", "--silent", "build"], { cwd: moduleDir, env }).trim().split("\n").at(-1));
  stage = "[3] guest-link";
  const buildScript = await fs.readFile(path.join(moduleDir, "build.mjs"), "utf8");
  // The modules repository's thread-model ledger (scripts/check-artifact-reproducibility.mjs) counts only a
  // literal declaration in the module's own build.mjs.
  assert.equal(
    /\bconst THREAD_MODEL = "([^"]+)";/.exec(buildScript)?.[1],
    manifest.threadModel,
    "build.mjs declares the thread model as a literal",
  );
  assert.doesNotMatch(buildScript, /JSON\.stringify\(/);
  const linkObject = await fs.readFile(path.join(moduleDir, "dist/guest-link/module-link.o"));
  const link = JSON.parse(await fs.readFile(path.join(moduleDir, "dist/guest-link/metadata.json"), "utf8"));
  assert.ok(linkObject.length > 0);
  assert.deepEqual(Object.keys(link.methodSymbols).sort(), ["parse_records", "plan_requests"]);
  const tree = workTree(repo);
  const jsonHits = jsonBoundary.measure("modules", tree).filter((hit) => hit.file.startsWith(`${moduleRel}/`));
  assert.deepEqual(jsonHits, [], "the stack's json-boundary check finds JSON in the scaffold");
  const scanned = [...tree.files.keys()].filter((p) => p.startsWith(`${moduleRel}/`) && jsonBoundary.rootById("modules").include(p));
  assert.ok(scanned.includes(`${moduleRel}/build.mjs`) && scanned.includes(`${moduleRel}/dist/isomorphic/module.wasm`));
  console.log(`PASS [3] dist/guest-link/module-link.o (${linkObject.length} B) + metadata.json (${link.threadModel}); ` +
    `build.mjs declares THREAD_MODEL "${manifest.threadModel}" and has no JSON.stringify; json-boundary: 0 hits in ${scanned.length} scanned scaffold files`);

  // [4] SDS headers: every family once, in dependency order
  stage = "[4] SDS headers";
  const provenance = JSON.parse(await fs.readFile(path.join(moduleDir, "dist/build-provenance.json"), "utf8"));
  assert.deepEqual(provenance.families, ["PVN", "SPW"]);
  assert.equal(provenance.spacedatastandards, pins["spacedatastandards.org"]);
  const headerProbe = run("generateSdsCppHeaders", process.execPath, ["--input-type=module", "-e", `
    import path from "node:path";
    import { createRequire } from "node:module";
    import { generateSdsCppHeaders } from "space-data-module-sdk/compiler";
    const standardsRoot = path.dirname(createRequire(path.join(process.cwd(), "x.js")).resolve("spacedatastandards.org/package.json"));
    const { header, families } = await generateSdsCppHeaders(["SIT", "TDM"], { standardsRoot });
    const defs = (struct) => header.split("struct " + struct + " ").length - 1;
    console.log(families.join(","), defs("RFMT"), defs("SITT"), defs("TDMT"), (header.match(/namespace \\{/g) || []).length);
  `], { cwd: moduleDir }).trim();
  assert.equal(headerProbe, "IDM,PVN,RFM,SIT,TDM 1 1 1 1", "RFM (through SIT and TDM) is generated once");
  console.log(`PASS [4] generateSdsCppHeaders(SIT, TDM) at spacedatastandards.org ${provenance.spacedatastandards}: ` +
    "IDM,PVN,RFM,SIT,TDM, RFMT defined once; the module built families PVN,SPW");

  // [5] Pack calls; [6] the SDK's SHA-256
  stage = "[5][6] source";
  const source = await fs.readFile(path.join(moduleDir, "src", `${name.replace(/-/g, "_")}.cpp`), "utf8");
  const packCalls = [...source.matchAll(/::Pack\(([^()]*)\)/g)].map((m) => m[1]);
  assert.ok(packCalls.length >= 4);
  for (const args of packCalls) assert.match(args, /,[^,]+,\s*nullptr\s*$/, `Pack(${args}) does not pass the rehasher`);
  console.log(`PASS [5] ${packCalls.length} generated Pack calls pass (builder, object, nullptr), compiled above`);
  assert.match(source, /#include "space_data_module_sha256\.hpp"/);
  assert.match(source, /sdm::sha256_hex\(/);
  assert.doesNotMatch(source, /0x428a2f98|0x6a09e667/, "an inline SHA-256 is back");
  console.log("PASS [6] the source uses the SDK's space_data_module_sha256.hpp (no inline SHA-256); " +
    "batch id = SHA-256 of the body is checked by the module E2E below");

  // [7] typed ModuleConfig ports: the stack's typed-config check
  stage = "[7] typed-config";
  const measured = typedConfig.measure(tree, "modules", typedConfig.loadAllowlist(stackRoot));
  const mine = measured.entries.filter((entry) => entry.module === moduleRel || String(entry.file ?? "").startsWith(`${moduleRel}/`));
  assert.deepEqual(mine, [], "typed-config findings in the scaffold");
  assert.deepEqual(measured.faults.filter((fault) => fault.includes(moduleRel)), []);
  assert.deepEqual([measured.stats.methods, measured.stats.withPort], [manifest.methods.length, manifest.methods.length]);
  console.log(`PASS [7] typed-config: ${measured.stats.withPort}/${measured.stats.methods} methods take a typed ModuleConfig (MCFG) ` +
    "port, 0 findings; two keys on one port and an out-of-range key are run by the module E2E below");

  // [10] the scaffold's flow: flow check, then flow compile
  stage = "[10] flow";
  const modulesRel = JSON.parse(await fs.readFile(path.join(stackRoot, "graph/components.json"), "utf8")).components.modules.path;
  const modulesRepo = componentRepo(stackRoot, modulesRel);
  const ref = resolveMain(modulesRepo);
  const hostcaps = ["hostcap/http-request", "hostcap/storage-ingest"];
  const listed = git(modulesRepo, ["ls-tree", "-r", "--name-only", ref, ...hostcaps], { encoding: "utf8" }).stdout.split("\n")
    .filter((p) => /^hostcap\/[^/]+\/(plugin-manifest\.json|dist\/guest-link\/(module-link\.o|metadata\.json))$/.test(p));
  assert.equal(listed.length, 6, `hostcap manifests and guest-links at ${modulesRepo} ${ref}`);
  for (const p of listed) {
    const blob = git(modulesRepo, ["show", `${ref}:${p}`]);
    assert.equal(blob.status, 0, `git show ${ref}:${p}`);
    await fs.mkdir(path.dirname(path.join(repo, p)), { recursive: true });
    await fs.writeFile(path.join(repo, p), blob.stdout);
  }
  const egress = flow.edges.filter((edge) => edge.toNodeId === "egress").map((edge) => `${edge.fromNodeId}.${edge.fromPortId}->${edge.toPortId}`);
  assert.deepEqual(egress, ["parse.report->notice", "ingest_spw.result->result"], "one record type per egress port");
  const sdkCli = path.join(sdkDir, "bin/space-data-module.js");
  const checked = run("flow check", process.execPath, [sdkCli, "flow", "check", flowFile, "--deps", repo]);
  assert.match(checked, /^PASS /m);
  assert.doesNotMatch(checked, /ERROR/);
  const flowOut = path.join(work, "flow-dist");
  const standardsRoot = path.join(moduleDir, "node_modules/spacedatastandards.org");
  run("flow compile", process.execPath, [sdkCli, "flow", "compile", flowFile, "--deps", repo, "--out", flowOut, "--allow-test-signer"],
    { env: { ...process.env, SPACE_DATA_STANDARDS_ROOT: standardsRoot } });
  const flowWasm = await fs.readFile(path.join(flowOut, "isomorphic", "module.wasm"));
  console.log(`PASS [10] flow check accepts flows/${name}-ingest.flow.json (egress notice=FlowNotice, result=IngestResult, one type each); ` +
    `flow compile links it with hostcap/http-request and hostcap/storage-ingest (${ref.replace("refs/remotes/", "")}) into ` +
    `isomorphic/module.wasm (${flowWasm.length} B)`);

  const e2e = run("scaffolded module E2E", npm, ["test", "--silent"], { cwd: moduleDir });
  process.stdout.write(e2e);
  assert.match(e2e, /^E2E PASS$/m);
  assert.match(e2e, /^PASS parity browser == wasmedge /m, "the browser lane ran (esbuild from the SDK)");
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.message}`);
  process.exitCode = 1;
} finally {
  await fs.rm(work, { recursive: true, force: true });
}
