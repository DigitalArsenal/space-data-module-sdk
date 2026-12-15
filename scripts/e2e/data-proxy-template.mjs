// The data_proxy family, end to end (stack #2364): its init template and its conformance.
//
//   space-data-module init --family data-proxy  ->  npm install (this checkout, packed as npm publishes it,
//   plus the scaffold's own pins from the registry)  ->  node build.mjs (SDK clang wasm32-wasip1-threads lane,
//   signed with the SDK test key)  ->  the stack's law checks on the scaffold  ->  the family conformance:
//   no IngestRequest, IngestResult or storage_ingest anywhere, the manifest contract and the flow rules (no
//   ingest lane, the records route, unique edge ids) each refusing a mutated copy  ->  flow check and flow
//   compile of the scaffold's proxy flow and probe-timer flow
//   ->  the scaffolded module's own E2E: validateArtifactWithStandards, signature, guest-link, browser ==
//   WasmEdge byte parity at threads 1 and 4 (identical exit classes, a guest-error among them), deterministic
//   translate on request/response fixture pairs, the request grammar from the SDK's canonical encoder, and
//   foundation/http-respond's answers to the module's outputs: 304 on a weak, listed or * If-None-Match,
//   Cache-Control max-age=60 on refusals and no-store on an upstream failure (stack #2446).
//
// The scaffold is laid out as in space-data-network-modules (data-proxy/<name>/ in a git tree), with the
// hostcap/http-request and foundation/http-respond its flows name read from that repository's origin/main in
// the stack. The stack's typed-config and json-boundary checks measure it; nothing resolves through this
// checkout's node_modules.
//
//   GAUNTLET_STACK_ROOT=<stack> node scripts/e2e/data-proxy-template.mjs
//   (scripts/check.mjs in the stack sets GAUNTLET_STACK_ROOT)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const name = "gfz-kp";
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
const codes = (issues) => [...new Set(issues.filter((issue) => issue.severity === "error").map((issue) => issue.code))].sort();

const stackRoot = process.env.GAUNTLET_STACK_ROOT;
const work = await fs.mkdtemp(path.join(os.tmpdir(), "sdm-data-proxy-template-"));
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
  const moduleRel = `data-proxy/${name}`;
  const moduleDir = path.join(repo, moduleRel);
  const cli = path.join(root, "bin/space-data-module.js");

  const help = run("init --help", process.execPath, [cli, "init", "--help"]);
  assert.match(help, /--family\s+one of: [^\n]*data-proxy/);
  const init = run("init", process.execPath, [cli, "init", "--family", "data-proxy", "--name", name, "--out", moduleDir]);
  console.log(init.split("\n")[0]);

  stage = "scaffold";
  const files = (await fs.readdir(moduleDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  for (const entry of files) {
    const file = path.join(entry.parentPath, entry.name);
    assert.doesNotMatch(path.relative(moduleDir, file), /__[A-Z0-9_]+__/, "token left in a file name");
    assert.doesNotMatch(await fs.readFile(file, "utf8"), /__[A-Z0-9_]+__/, `token left in ${path.relative(moduleDir, file)}`);
  }
  const sdk = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  const pkg = JSON.parse(await fs.readFile(path.join(moduleDir, "package.json"), "utf8"));
  const manifest = JSON.parse(await fs.readFile(path.join(moduleDir, "plugin-manifest.json"), "utf8"));
  const flowFiles = { proxy: path.join(moduleDir, "flows", `${name}-proxy.flow.json`), probe: path.join(moduleDir, "flows", `${name}-probe.flow.json`) };
  const flows = { proxy: JSON.parse(await fs.readFile(flowFiles.proxy, "utf8")), probe: JSON.parse(await fs.readFile(flowFiles.probe, "utf8")) };
  const recordsRoute = `/api/v1/source/${name}/records`;
  assert.deepEqual([manifest.pluginId, manifest.pluginFamily, pkg.name, flows.proxy.programId, flows.probe.programId],
    [`com.digitalarsenal.data-proxy.${name}`, "data_proxy", `@digitalarsenal/sdn-module-data-proxy-${name}`,
      `com.digitalarsenal.flows.${name}-proxy`, `com.digitalarsenal.flows.${name}-probe`]);
  // The node mounts the proxy flow at the records route and joins each declared route to that mount.
  assert.deepEqual(flows.proxy.api.routes.map((route) => `${route.method} ${flows.proxy.api.basePath + route.path}`),
    [`GET ${recordsRoute}`, `POST ${recordsRoute}`], "proxy flow basePath + route path is the records route");
  const edgeIds = flows.proxy.edges.map((edge) => edge.edgeId);
  assert.equal(new Set(edgeIds).size, edgeIds.length, `the proxy flow repeats an edge id: ${edgeIds.join(", ")}`);
  // The modules repository's thread-model ledger (scripts/check-artifact-reproducibility.mjs) counts only a
  // literal declaration in the module's own build.mjs.
  const buildSource = await fs.readFile(path.join(moduleDir, "build.mjs"), "utf8");
  assert.equal(/\bconst THREAD_MODEL = "([^"]+)";/.exec(buildSource)?.[1], manifest.threadModel, "build.mjs declares the thread model as a literal");
  const pins = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const [dep, pin] of Object.entries(pins)) assert.match(pin, EXACT, `${dep} is pinned to a range (${pin})`);
  assert.equal(pkg.dependencies["space-data-module-sdk"], sdk.version, "the scaffold pins the SDK that wrote it");
  for (const dep of ["spacedatastandards.org", "flatbuffers"]) {
    assert.equal(pins[dep], run(`npm view ${dep}`, npm, ["view", dep, "dist-tags.latest"]).trim(), `${dep} is not the current release`);
  }
  console.log(`PASS scaffold: pluginId ${manifest.pluginId} (pluginFamily data_proxy), package ${pkg.name}, flows ${flows.proxy.programId} ` +
    `(basePath + route = ${recordsRoute}, ${edgeIds.length} unique edge ids) and ${flows.probe.programId}; build.mjs declares ` +
    `THREAD_MODEL "${manifest.threadModel}"; exact current pins ` +
    `${Object.entries(pins).map(([dep, pin]) => `${dep}@${pin}`).join(", ")}`);

  // The family's own rules, before anything is built: no ingest lane anywhere in the scaffold.
  stage = "no ingest";
  for (const entry of files) {
    const rel = path.relative(moduleDir, path.join(entry.parentPath, entry.name));
    if (!/^(plugin-manifest\.json|build\.mjs|package\.json|src\/|flows\/)/.test(rel)) continue;
    const text = await fs.readFile(path.join(entry.parentPath, entry.name), "utf8");
    assert.doesNotMatch(text, /IngestRequest|IngestResult|INGQ|INGR|storage_ingest|storage-ingest/, `${rel} names the ingest lane`);
  }
  console.log("PASS no IngestRequest, IngestResult or storage_ingest in the scaffold's manifest, source, build or flows");

  const tarball = path.join(work, run("npm pack", npm, ["pack", "--silent", "--pack-destination", work], { cwd: root }).trim().split("\n").at(-1));
  run("npm install", npm, ["install", "--no-audit", "--no-fund", "--no-save", tarball], { cwd: moduleDir });
  const sdkDir = path.join(moduleDir, "node_modules/space-data-module-sdk");
  assert.equal(JSON.parse(await fs.readFile(path.join(sdkDir, "package.json"), "utf8")).version, sdk.version);
  assert.equal((await fs.lstat(sdkDir)).isSymbolicLink(), false);

  stage = "conformance";
  const sdkUrl = (sub) => pathToFileURL(path.join(sdkDir, sub)).href;
  const { validatePluginManifest } = await import(sdkUrl("src/compliance/index.js"));
  const { checkFlowProgram } = await import(sdkUrl("src/flow/flowCompiler.js"));
  assert.equal(validatePluginManifest(manifest).ok, true, "the scaffold's manifest conforms");
  const mutate = (change) => { const copy = structuredClone(manifest); change(copy); return codes(validatePluginManifest(copy).issues); };
  const ingestPort = { portId: "meta", acceptedTypeSets: [{ setId: "sdn-runtime-ingest-request", allowedTypes: [
    { schemaName: "IngestRequest.fbs", fileIdentifier: "INGQ", rootTypeName: "IngestRequest", wireFormat: "flatbuffer" }] }],
  minStreams: 1, maxStreams: 1, required: true };
  assert.deepEqual(mutate((m) => m.methods.find((x) => x.methodId === "translate").outputPorts.push(ingestPort)), ["data-proxy-ingest-type", "data-proxy-port"]);
  assert.deepEqual(mutate((m) => { m.capabilities = ["storage_ingest"]; }), ["data-proxy-capability"]);
  assert.deepEqual(mutate((m) => { m.methods = m.methods.filter((x) => x.methodId !== "fold_probe"); }), ["data-proxy-missing-method"]);
  assert.deepEqual(mutate((m) => { m.methods.find((x) => x.methodId === "describe").outputPorts[0].acceptedTypeSets[0].allowedTypes[0].fileIdentifier = "$PNM"; }),
    ["data-proxy-port-type"]);
  console.log("PASS conformance (manifest): the scaffold conforms; an IngestRequest port, storage_ingest, a missing fold_probe and a " +
    "describe that emits something other than $DSR are each refused");

  const env = { ...process.env, SDM_MODULE_SIGNING_KEYPAIR_PATH: path.join(root, "test/support/dev-module-signing-keypair.json") };
  console.log(run("build", npm, ["run", "--silent", "build"], { cwd: moduleDir, env }).trim().split("\n").at(-1));
  stage = "law checks";
  const tree = workTree(repo);
  const jsonHits = jsonBoundary.measure("modules", tree).filter((hit) => hit.file.startsWith(`${moduleRel}/`));
  assert.deepEqual(jsonHits, [], "the stack's json-boundary check finds JSON in the scaffold");
  const scanned = [...tree.files.keys()].filter((p) => p.startsWith(`${moduleRel}/`) && jsonBoundary.rootById("modules").include(p));
  assert.ok(scanned.includes(`${moduleRel}/build.mjs`) && scanned.includes(`${moduleRel}/src/${name.replace(/-/g, "_")}.cpp`));
  const measured = typedConfig.measure(tree, "modules", typedConfig.loadAllowlist(stackRoot));
  const mine = measured.entries.filter((entry) => entry.module === moduleRel || String(entry.file ?? "").startsWith(`${moduleRel}/`));
  assert.deepEqual(mine, [], "typed-config findings in the scaffold");
  assert.deepEqual(measured.faults.filter((fault) => fault.includes(moduleRel)), []);
  assert.deepEqual([measured.stats.methods, measured.stats.withPort], [manifest.methods.length, manifest.methods.length]);
  console.log(`PASS law checks: json-boundary 0 hits in ${scanned.length} scanned scaffold files; typed-config 0 findings, ` +
    `${measured.stats.withPort}/${measured.stats.methods} methods take a typed ModuleConfig (MCFG) port`);

  // Flow check and flow compile of both flows, against hostcap/http-request and foundation/http-respond as the
  // modules repository's origin/main holds them.
  stage = "flows";
  const modulesRel = JSON.parse(await fs.readFile(path.join(stackRoot, "graph/components.json"), "utf8")).components.modules.path;
  const modulesRepo = componentRepo(stackRoot, modulesRel);
  const ref = resolveMain(modulesRepo);
  const deps = ["hostcap/http-request", "foundation/http-respond"];
  const listed = git(modulesRepo, ["ls-tree", "-r", "--name-only", ref, ...deps], { encoding: "utf8" }).stdout.split("\n")
    .filter((p) => /^[a-z-]+\/[^/]+\/(plugin-manifest\.json|dist\/guest-link\/(module-link\.o|metadata\.json))$/.test(p));
  assert.equal(listed.length, 6, `${deps.join(", ")} manifests and guest-links at ${modulesRepo} ${ref}`);
  for (const p of listed) {
    const blob = git(modulesRepo, ["show", `${ref}:${p}`]);
    assert.equal(blob.status, 0, `git show ${ref}:${p}`);
    await fs.mkdir(path.dirname(path.join(repo, p)), { recursive: true });
    await fs.writeFile(path.join(repo, p), blob.stdout);
  }
  // The responder's module.wasm, for the scaffold E2E's respond stage (its 304s and Cache-Control).
  const respondWasm = path.join(repo, "foundation/http-respond/dist/isomorphic/module.wasm");
  const respondBlob = git(modulesRepo, ["show", `${ref}:foundation/http-respond/dist/isomorphic/module.wasm`]);
  assert.equal(respondBlob.status, 0, `git show ${ref}:foundation/http-respond/dist/isomorphic/module.wasm`);
  await fs.mkdir(path.dirname(respondWasm), { recursive: true });
  await fs.writeFile(respondWasm, respondBlob.stdout);
  const sdkCli = path.join(sdkDir, "bin/space-data-module.js");
  const standardsRoot = path.join(moduleDir, "node_modules/spacedatastandards.org");
  for (const role of ["proxy", "probe"]) {
    const checked = run(`flow check ${role}`, process.execPath, [sdkCli, "flow", "check", flowFiles[role], "--deps", repo]);
    assert.match(checked, /^PASS /m);
    assert.doesNotMatch(checked, /ERROR/);
    const flowOut = path.join(work, `flow-${role}`);
    run(`flow compile ${role}`, process.execPath, [sdkCli, "flow", "compile", flowFiles[role], "--deps", repo, "--out", flowOut, "--allow-test-signer"],
      { env: { ...process.env, SPACE_DATA_STANDARDS_ROOT: standardsRoot } });
    const flowWasm = await fs.readFile(path.join(flowOut, "isomorphic", "module.wasm"));
    console.log(`PASS flow check + flow compile ${path.basename(flowFiles[role])} -> isomorphic/module.wasm (${flowWasm.length} B), ` +
      `linked with ${(flows[role].requiredPlugins.slice(1)).join(", ")} (${ref.replace("refs/remotes/", "")})`);
  }

  // The flow half of the contract: a proxy flow refuses an ingest node and a storage_write fed anything but $DSR.
  stage = "conformance (flows)";
  const { resolveFlowDependencies } = await import(sdkUrl("src/flow/flowCompiler.js"));
  const { normalizeManifestForSdnFlow } = await import(sdkUrl("src/flow/normalize.js"));
  const dependencies = await resolveFlowDependencies({ depsPath: repo });
  const fakeDependency = (pluginId, capability, inputType, outputType) => {
    const port = (portId, t) => ({ portId, acceptedTypeSets: [{ setId: portId, allowedTypes: [{ schemaName: `${t}.fbs`, fileIdentifier: `$${t}`, rootTypeName: t, wireFormat: "flatbuffer" }] }],
      minStreams: 1, maxStreams: 1, required: true });
    const fake = { pluginId, name: pluginId, version: "0.0.0", pluginFamily: "infrastructure", capabilities: [capability], invokeSurfaces: ["direct"],
      runtimeTargets: ["wasmedge"], methods: [{ methodId: "run", inputPorts: [port("record", inputType)], outputPorts: [port("result", outputType)], maxBatch: 1, drainPolicy: "single-shot" }] };
    return { pluginId, manifest: fake, normalized: normalizeManifestForSdnFlow(fake), guestLink: null };
  };
  const flowIssues = (flow, extra) => {
    const deps2 = new Map(dependencies);
    for (const [id, dep] of Object.entries(extra)) deps2.set(id, dep);
    return codes(checkFlowProgram({ flow, dependencies: deps2 }).issues).filter((code) => code.startsWith("data-proxy"));
  };
  const withNode = (flow, nodeId, pluginId, capability, from) => {
    const copy = structuredClone(flow);
    copy.nodes.splice(copy.nodes.length - 1, 0, { nodeId, pluginId, methodId: "run", kind: "transform", capabilities: [capability], drainPolicy: "single-shot" });
    copy.edges.push({ edgeId: `x-${nodeId}`, fromNodeId: from[0], fromPortId: from[1], toNodeId: nodeId, toPortId: "record", backpressurePolicy: "queue", queueDepth: 1 });
    copy.requiredPlugins.push(pluginId);
    return copy;
  };
  assert.deepEqual(flowIssues(flows.probe, {}), [], "the probe flow conforms");
  assert.deepEqual(flowIssues(flows.proxy, {}), [], "the proxy flow conforms");
  assert.deepEqual(flowIssues(withNode(flows.proxy, "ingest", "x.storage-ingest", "storage_ingest", ["translate", "page"]),
    { "x.storage-ingest": fakeDependency("x.storage-ingest", "storage_ingest", "QRP", "PNM") }), ["data-proxy-flow-capability"]);
  assert.deepEqual(flowIssues(withNode(flows.probe, "store", "x.storage-write", "storage_write", ["fold", "source"]),
    { "x.storage-write": fakeDependency("x.storage-write", "storage_write", "DSR", "PNM") }), []);
  assert.deepEqual(flowIssues(withNode(flows.proxy, "store", "x.storage-write", "storage_write", ["translate", "page"]),
    { "x.storage-write": fakeDependency("x.storage-write", "storage_write", "QRP", "PNM") }), ["data-proxy-flow-storage-write"]);
  // The records route: the 0.18 template's shape (basePath /api/v1/source/<id>, route "/records") is served at
  // .../records/records by the node, so flow check refuses it, as it does a route below the records route, a
  // basePath that is not one, and a proxy flow with no api; "/" joins to the mount as "" does.
  const routed = (basePath, paths) => {
    const copy = structuredClone(flows.proxy);
    if (basePath === null) delete copy.api;
    else Object.assign(copy.api, { basePath, routes: copy.api.routes.map((route, i) => ({ ...route, path: paths[i] })) });
    return flowIssues(copy, {});
  };
  assert.deepEqual(routed(`/api/v1/source/${name}`, ["/records", "/records"]), ["data-proxy-flow-route"]);
  assert.deepEqual(routed(recordsRoute, ["/records", ""]), ["data-proxy-flow-route"]);
  assert.deepEqual(routed(`/api/v1/source/${name}`, ["", ""]), ["data-proxy-flow-route"]);
  assert.deepEqual(routed(`/api/v1/source/Gfz_Kp/records`, ["", ""]), ["data-proxy-flow-route"]);
  assert.deepEqual(routed(null, []), ["data-proxy-flow-route"]);
  assert.deepEqual(routed(recordsRoute, ["/", ""]), []);
  // Unique edge ids, in any flow: the 0.18 template repeated "translate-respond".
  const repeated = structuredClone(flows.proxy);
  repeated.edges.find((edge) => edge.fromPortId === "page").edgeId = repeated.edges.find((edge) => edge.fromPortId === "decision" && edge.fromNodeId === "translate").edgeId;
  assert.deepEqual(codes(checkFlowProgram({ flow: repeated, dependencies }).issues), ["duplicate-edge-id"]);
  console.log("PASS conformance (flows): both flows conform; a storage_ingest node is refused, a storage_write node fed the $DSR " +
    "passes and one fed the records is refused; a proxy flow off the records route (route \"/records\" under /api/v1/source/<id> or " +
    "under the records route, basePath /api/v1/source/<id>, a non-kebab id, no api) is refused and route \"/\" passes; " +
    "a repeated edge id is refused");

  const e2e = run("scaffolded module E2E", npm, ["test", "--silent"], { cwd: moduleDir,
    env: { ...process.env, SDM_HTTP_RESPOND_WASM: path.join(repo, "foundation/http-respond/dist/isomorphic/module.wasm") } });
  process.stdout.write(e2e);
  assert.match(e2e, /^E2E PASS$/m);
  assert.match(e2e, /^PASS respond: /m, "foundation/http-respond's answers: the 304s and Cache-Control (stack #2446)");
  assert.match(e2e, /^PASS parity .*: browser == wasmedge /m, "the browser lane ran (esbuild from the SDK)");
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.message}`);
  process.exitCode = 1;
} finally {
  await fs.rm(work, { recursive: true, force: true });
}
