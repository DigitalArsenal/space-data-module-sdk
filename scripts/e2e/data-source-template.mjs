// The data-source init template, end to end (stack #2295):
//
//   space-data-module init --family data-source  ->  node build.mjs (SDK clang wasm32-wasip1-threads
//   lane, signed with the SDK test key)  ->  the scaffolded module's own E2E: validateArtifactWithStandards,
//   signature, browser == WasmEdge byte parity at threads 1 and 4, outputs against the GFZ fixture.
//
// The scaffolded module resolves this checkout as its space-data-module-sdk, and this checkout's pins of
// spacedatastandards.org and flatbuffers, which must equal the versions the scaffold wrote.
//
//   node scripts/e2e/data-source-template.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const name = "gfz-kp-source";
let stage = "setup";

function run(label, command, args, options = {}) {
  stage = label;
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 << 20, ...options });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  assert.equal(result.status, 0, `${label} exited ${result.status}:\n${output}`);
  return output;
}

const work = await fs.mkdtemp(path.join(os.tmpdir(), "sdm-data-source-template-"));
try {
  const moduleDir = path.join(work, name);
  const init = run("init", process.execPath,
    [path.join(root, "bin/space-data-module.js"), "init", "--family", "data-source", "--name", name, "--out", moduleDir]);
  console.log(init.split("\n")[0]);

  stage = "scaffold tokens";
  const files = (await fs.readdir(moduleDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  for (const entry of files) {
    const file = path.join(entry.parentPath, entry.name);
    assert.doesNotMatch(path.relative(moduleDir, file), /__[A-Z0-9_]+__/, "token left in a file name");
    assert.doesNotMatch(await fs.readFile(file, "utf8"), /__[A-Z0-9_]+__/, `token left in ${path.relative(moduleDir, file)}`);
  }

  stage = "dependencies";
  const pkg = JSON.parse(await fs.readFile(path.join(moduleDir, "package.json"), "utf8"));
  const sdk = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  const pins = { ...pkg.dependencies, ...pkg.devDependencies };
  const links = { "space-data-module-sdk": root };
  for (const dep of ["spacedatastandards.org", "flatbuffers"]) links[dep] = path.join(root, "node_modules", dep);
  await fs.mkdir(path.join(moduleDir, "node_modules"), { recursive: true });
  for (const [dep, target] of Object.entries(links)) {
    const linked = JSON.parse(await fs.readFile(path.join(target, "package.json"), "utf8")).version;
    const pinned = pins[dep];
    assert.ok(pinned === linked || (pinned.startsWith("^") && pinned.slice(1).split(".")[0] === linked.split(".")[0]),
      `${dep}: scaffold pins ${pinned}, this checkout has ${linked}`);
    await fs.symlink(target, path.join(moduleDir, "node_modules", dep), "dir");
  }
  assert.equal(pins["space-data-module-sdk"], sdk.version);

  const env = { ...process.env, SDM_MODULE_SIGNING_KEYPAIR_PATH: path.join(root, "test/support/dev-module-signing-keypair.json") };
  console.log(run("build", process.execPath, ["build.mjs"], { cwd: moduleDir, env }).trim().split("\n").at(-1));

  const e2e = run("scaffolded module E2E", process.execPath, [path.join("tests", `${name}.e2e.mjs`)], { cwd: moduleDir });
  process.stdout.write(e2e);
  assert.match(e2e, /^E2E PASS$/m);
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.message}`);
  process.exitCode = 1;
} finally {
  await fs.rm(work, { recursive: true, force: true });
}
