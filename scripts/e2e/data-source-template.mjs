// The data-source init template, end to end (stack #2295):
//
//   space-data-module init --family data-source  ->  npm install (this checkout, packed as npm publishes
//   it, plus the scaffold's own pins from the registry)  ->  node build.mjs (SDK clang wasm32-wasip1-threads
//   lane, signed with the SDK test key)  ->  the scaffolded module's own E2E: validateArtifactWithStandards,
//   signature, browser == WasmEdge byte parity at threads 1 and 4, outputs against the GFZ fixture.
//
// The module gets exactly what an author gets: the published file set and only the dependencies the
// scaffolded package.json declares. Nothing resolves through this checkout's node_modules.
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
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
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

  const sdk = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  const pkg = JSON.parse(await fs.readFile(path.join(moduleDir, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["space-data-module-sdk"], sdk.version, "the scaffold pins the SDK that wrote it");
  const tarball = path.join(work, run("npm pack", npm, ["pack", "--silent", "--pack-destination", work], { cwd: root }).trim().split("\n").at(-1));
  run("npm install", npm, ["install", "--no-audit", "--no-fund", "--no-save", tarball], { cwd: moduleDir });
  const installed = JSON.parse(await fs.readFile(path.join(moduleDir, "node_modules/space-data-module-sdk/package.json"), "utf8"));
  assert.equal(installed.version, sdk.version);
  assert.equal((await fs.lstat(path.join(moduleDir, "node_modules/space-data-module-sdk"))).isSymbolicLink(), false);
  console.log(`Installed ${path.basename(tarball)} with the scaffold's pins: ${Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
    .filter(([dep]) => dep !== "space-data-module-sdk").map(([dep, pin]) => `${dep}@${pin}`).join(", ")}`);

  const env = { ...process.env, SDM_MODULE_SIGNING_KEYPAIR_PATH: path.join(root, "test/support/dev-module-signing-keypair.json") };
  console.log(run("build", npm, ["run", "--silent", "build"], { cwd: moduleDir, env }).trim().split("\n").at(-1));

  const e2e = run("scaffolded module E2E", npm, ["test", "--silent"], { cwd: moduleDir });
  process.stdout.write(e2e);
  assert.match(e2e, /^E2E PASS$/m);
} catch (error) {
  console.error(`E2E FAIL (${stage}): ${error.message}`);
  process.exitCode = 1;
} finally {
  await fs.rm(work, { recursive: true, force: true });
}
