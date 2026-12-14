/**
 * Build __MODULE_NAME__ into dist/isomorphic/module.wasm: ONE artifact for the browser,
 * WasmEdge and the WasmEdge container alike.
 *
 *   SDM_MODULE_SIGNING_KEYPAIR_PATH=<keypair.json> node build.mjs   build and sign (ML-DSA-65)
 *   node build.mjs --unsigned                                        build, explicitly unsigned
 *
 * There is no fallback key. Until go-live the key is the SDK's public test keypair
 * (space-data-module-sdk repository, test/support/dev-module-signing-keypair.json).
 *
 * The SDS header is generated from THIS module's spacedatastandards.org pin, so the ports
 * name schemas present at that pin. The compiler is the SDK's clang wasm32-wasip1-threads
 * lane (never emcc -pthread); threadModel is passed from the manifest explicitly.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { signModuleArtifact } from "space-data-module-sdk/bundle";
import { compileModuleFromSource, generateSdsCppHeaders } from "space-data-module-sdk/compiler";

const unsigned = process.argv.includes("--unsigned");
const keypairPath = process.env.SDM_MODULE_SIGNING_KEYPAIR_PATH;
if (!unsigned && !keypairPath) {
  throw new Error("Set SDM_MODULE_SIGNING_KEYPAIR_PATH to an ML-DSA-65 keypair file, or pass --unsigned.");
}
if (unsigned && keypairPath) throw new Error("Both --unsigned and SDM_MODULE_SIGNING_KEYPAIR_PATH were given; choose one.");

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL(".", import.meta.url));
const manifest = JSON.parse(await fs.readFile(path.join(root, "plugin-manifest.json"), "utf8"));
const source = await fs.readFile(path.join(root, "src", "__MODULE_NAME_SNAKE__.cpp"), "utf8");
const standardsRoot = path.dirname(require.resolve("spacedatastandards.org/package.json"));
const sdsVersion = JSON.parse(await fs.readFile(path.join(standardsRoot, "package.json"), "utf8")).version;
// The SDK's entry is src/index.js; its package.json is one level up (package.json is not an export).
const sdkVersion = JSON.parse(
  await fs.readFile(new URL("../package.json", import.meta.resolve("space-data-module-sdk")), "utf8"),
).version;

const SDS_INCLUDE = '#include "SPW_generated.h"';
if (!source.includes(SDS_INCLUDE)) throw new Error(`src/__MODULE_NAME_SNAKE__.cpp no longer has ${SDS_INCLUDE}.`);
const sds = await generateSdsCppHeaders(["SPW"], { standardsRoot });
const sourceCode = source.replace(SDS_INCLUDE, () => sds.header);

const dist = path.join(root, "dist");
const outputPath = path.join(dist, "isomorphic", "module.wasm");
await fs.rm(dist, { recursive: true, force: true });
await fs.mkdir(path.dirname(outputPath), { recursive: true });

const compilation = await compileModuleFromSource({
  manifest,
  sourceCode,
  language: "c++",
  outputPath,
  standardsRoot,
  threadModel: manifest.threadModel,
});
if (!compilation.report?.ok) {
  throw new Error(`__MODULE_NAME__ failed SDK validation:\n${JSON.stringify(compilation.report?.issues ?? [], null, 2)}`);
}
if (compilation.threadModel !== manifest.threadModel) {
  throw new Error(`threadModel drift: manifest ${manifest.threadModel}, compiler ${compilation.threadModel}.`);
}
await fs.copyFile(path.join(root, "plugin-manifest.json"), path.join(dist, "plugin-manifest.json"));

const built = await fs.readFile(outputPath);
const provenance = {
  module: manifest.pluginId,
  version: manifest.version,
  sdk: sdkVersion,
  spacedatastandards: sdsVersion,
  families: sds.families,
  compiler: compilation.compiler,
  threadModel: compilation.threadModel,
  builtSha256: createHash("sha256").update(built).digest("hex"),
  signed: false,
};
if (!unsigned) {
  // Read in-process; only the keyId and public key are recorded or printed.
  const keypair = JSON.parse(await fs.readFile(keypairPath, "utf8"));
  const signed = await signModuleArtifact(built, {
    privateKeySeedHex: keypair.privateKeySeedHex,
    algorithm: keypair.algorithm,
    keyId: keypair.keyId ?? null,
  });
  await fs.writeFile(outputPath, signed.wasmBytes);
  provenance.signed = true;
  provenance.signer = { keyId: signed.signature.keyId, publicKeyHex: signed.signature.publicKeyHex };
  provenance.canonicalModuleSha256 = signed.canonicalModuleHashHex;
}
await fs.writeFile(path.join(dist, "build-provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`);
console.log(
  `Built ${path.relative(root, outputPath)} (${compilation.compiler}, threadModel=${compilation.threadModel}, ` +
    `spacedatastandards.org ${sdsVersion}, ${provenance.signed ? `signed keyId=${provenance.signer.keyId}` : "UNSIGNED"})`,
);
