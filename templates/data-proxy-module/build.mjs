/**
 * Build __MODULE_NAME__ into dist/: ONE dist/isomorphic/module.wasm for the browser, WasmEdge and the WasmEdge
 * container alike, and the guest-link object a flow links it from.
 *
 *   SDM_MODULE_SIGNING_KEYPAIR_PATH=<keypair.json> node build.mjs   build and sign (ML-DSA-65)
 *   node build.mjs --unsigned                                        build, explicitly unsigned
 *
 * There is no fallback key. Until go-live the key is the SDK's public test keypair
 * (space-data-module-sdk repository, test/support/dev-module-signing-keypair.json).
 *
 *   dist/isomorphic/module.wasm      the module (signed unless --unsigned)
 *   dist/guest-link/module-link.o    the prefixed guest-link object `space-data-module flow compile` links,
 *   dist/guest-link/metadata.json    and its symbols (writeGuestLinkFiles)
 *   dist/plugin-manifest.json        the manifest the artifact embeds
 *   dist/build-provenance.json       SDK, SDS pin and families, compiler, digests, signer (writeBuildProvenance)
 *
 * The SDS header is generated from THIS module's spacedatastandards.org pin (each family once, in dependency
 * order, C++17 scoped enums), so the ports name schemas present at that pin; each family's schema version at
 * that pin is defined beside it (SDS_SCHEMA_VERSION_<CODE>, the $DSR SERVED_TYPES SCHEMA_VERSION). The compiler is the SDK's clang
 * wasm32-wasip1-threads lane (never emcc -pthread); the thread model is declared here as a literal
 * (THREAD_MODEL), must equal the manifest's, and is passed to the compiler: the modules repository's
 * thread-model ledger counts only a literal declaration. This script writes no JSON itself: the SDK's writers do.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { signModuleArtifact } from "space-data-module-sdk/bundle";
import {
  compileModuleFromSource,
  generateSdsCppHeaders,
  writeBuildProvenance,
  writeGuestLinkFiles,
} from "space-data-module-sdk/compiler";

// The guest's thread model, declared (never inferred): it picks the toolchain lane and so the bytes.
const THREAD_MODEL = "wasi-sequential";

// The SDS families the source reads or writes, by code (their includes come with them): the served records,
// the request and page ($QRP) and the source's metadata ($DSR).
const SDS_FAMILIES = ["SPW", "QRP", "DSR"];

const unsigned = process.argv.includes("--unsigned");
const keypairPath = process.env.SDM_MODULE_SIGNING_KEYPAIR_PATH;
if (!unsigned && !keypairPath) {
  throw new Error("Set SDM_MODULE_SIGNING_KEYPAIR_PATH to an ML-DSA-65 keypair file, or pass --unsigned.");
}
if (unsigned && keypairPath) throw new Error("Both --unsigned and SDM_MODULE_SIGNING_KEYPAIR_PATH were given; choose one.");

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL(".", import.meta.url));
const manifest = JSON.parse(await fs.readFile(path.join(root, "plugin-manifest.json"), "utf8"));
if (manifest.threadModel !== THREAD_MODEL) {
  throw new Error(`plugin-manifest.json threadModel ${manifest.threadModel}; build.mjs declares ${THREAD_MODEL}.`);
}
const source = await fs.readFile(path.join(root, "src", "__MODULE_NAME_SNAKE__.cpp"), "utf8");
const standardsRoot = path.dirname(require.resolve("spacedatastandards.org/package.json"));
const sdsVersion = JSON.parse(await fs.readFile(path.join(standardsRoot, "package.json"), "utf8")).version;
// The SDK's entry is src/index.js; its package.json is one level up (package.json is not an export).
const sdkVersion = JSON.parse(
  await fs.readFile(new URL("../package.json", import.meta.resolve("space-data-module-sdk")), "utf8"),
).version;

const sdsIncludes = SDS_FAMILIES.map((code) => `#include "${code}_generated.h"`);
const missing = sdsIncludes.filter((line) => !source.includes(line));
if (missing.length) throw new Error(`src/__MODULE_NAME_SNAKE__.cpp no longer has ${missing.join(", ")}.`);
const sds = await generateSdsCppHeaders(SDS_FAMILIES, { standardsRoot });
const versions = [];
for (const code of SDS_FAMILIES) {
  const fbs = await fs.readFile(path.join(standardsRoot, "schema", code, "main.fbs"), "utf8");
  const version = /^\/\/ Version: (\d+\.\d+\.\d+)$/m.exec(fbs)?.[1];
  if (!version) throw new Error(`schema/${code}/main.fbs at spacedatastandards.org ${sdsVersion} states no Version.`);
  versions.push(`#define SDS_SCHEMA_VERSION_${code} "${version}"`);
}
// The header replaces the first include; the others are already in it.
const sourceCode = sdsIncludes.reduce(
  (text, line, index) => text.replace(line, () => (index === 0 ? `${versions.join("\n")}\n${sds.header}` : "")),
  source,
);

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
  threadModel: THREAD_MODEL,
});
if (!compilation.report?.ok) {
  const issues = (compilation.report?.issues ?? []).map((issue) => `  ${issue.severity} ${issue.code}: ${issue.message}`);
  throw new Error(`__MODULE_NAME__ failed SDK validation:\n${issues.join("\n")}`);
}
if (compilation.threadModel !== manifest.threadModel) {
  throw new Error(`threadModel drift: manifest ${manifest.threadModel}, compiler ${compilation.threadModel}.`);
}
await fs.copyFile(path.join(root, "plugin-manifest.json"), path.join(dist, "plugin-manifest.json"));
const guestLink = await writeGuestLinkFiles(compilation, path.join(dist, "guest-link"));

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const built = await fs.readFile(outputPath);
const provenance = {
  module: manifest.pluginId,
  version: manifest.version,
  sdk: sdkVersion,
  spacedatastandards: sdsVersion,
  families: sds.families,
  compiler: compilation.compiler,
  threadModel: compilation.threadModel,
  builtSha256: sha256(built),
  guestLink: { symbolPrefix: guestLink.symbolPrefix, objectSha256: sha256(compilation.guestLink.objectBytes) },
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
await writeBuildProvenance(path.join(dist, "build-provenance.json"), provenance);
console.log(
  `Built ${path.relative(root, outputPath)} and dist/guest-link (${compilation.compiler}, threadModel=${compilation.threadModel}, ` +
    `spacedatastandards.org ${sdsVersion}, ${provenance.signed ? `signed keyId=${provenance.signer.keyId}` : "UNSIGNED"})`,
);
