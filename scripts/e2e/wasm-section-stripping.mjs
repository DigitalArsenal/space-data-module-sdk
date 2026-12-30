// E2E (DigitalArsenal/spacedatanetwork-stack#4478): compile-time and pre-sign
// WASM custom section stripping.
//
// Verifies end-to-end that:
//   1. `compileModuleFromSource` (wasi-sequential + simd128, and emception)
//      emits valid WASM modules with zero `.debug*`, `name`, `sourceMappingURL`,
//      `external_debug_info`, or `producers` sections while keeping
//      `target_features` and byte-exact `$PLG` manifest parity;
//   2. `stripNonEssentialWasmSections` removes ONLY `.debug*`, `name`,
//      `sourceMappingURL`, `external_debug_info`, and `producers`, leaves
//      `target_features`, `third-party-notice`, `*-notice`, and `sds.manifest`
//      byte-identical, preserves `WebAssembly.validate()`, and is deterministic
//      and idempotent;
//   3. ML-DSA-65 `signModuleArtifact` + `verifyModuleArtifact` + bound code
//      manifest checks (`readBoundManifestBytes`, `locateBoundPlgManifest`) pass
//      cleanly on the stripped module, and `stripNonEssentialWasmSections`
//      refuses artifacts carrying publication trailers (REC/MBL/ENC).
//
// usage: node scripts/e2e/wasm-section-stripping.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  appendWasmCustomSection,
  getWasmCustomSections,
  isNonEssentialWasmCustomSectionName,
  listWasmCustomSections,
  readBoundManifestBytes,
  SDS_MANIFEST_SECTION_NAME,
  signModuleArtifact,
  stripNonEssentialWasmSections,
  toLoadableWasmBytes,
  verifyModuleArtifact,
} from "../../src/bundle/index.js";
import * as rootEntry from "../../src/index.js";
import * as browserEntry from "../../src/browser.js";
import { compileModuleFromSource } from "../../src/compiler/compileModule.js";
import { locateBoundPlgManifest } from "../../src/compliance/index.js";
import { readTargetFeatureEntries } from "../../src/compiler/wasmTargetFeatures.js";
import {
  appendPublicationRecordCollection,
  createEncryptedEnvelopePayload,
  encodePublicationRecordCollection,
  encryptBytesForRecipient,
  extractPublicationRecordCollection,
  generateX25519Mlkem768Keypair,
} from "../../src/transport/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_KEYPAIR_PATH = path.resolve(
  __dirname,
  "../../test/support/dev-module-signing-keypair.json",
);

const textEncoder = new TextEncoder();

function typeSet(setId, schemaName, fileIdentifier, rootTypeName) {
  return {
    setId,
    allowedTypes: [{ schemaName, fileIdentifier, rootTypeName, wireFormat: "flatbuffer" }],
  };
}

function buildManifest(pluginId) {
  return {
    pluginId,
    name: "WASM Section Stripping E2E Fixture",
    version: "0.1.0",
    pluginFamily: "analysis",
    capabilities: [],
    externalInterfaces: [],
    runtimeTargets: ["browser", "wasmedge"],
    sequentialJustification: {
      kind: "pure-transform",
      detail:
        "E2E fixture: single deterministic pure arithmetic call for section stripping verification.",
    },
    methods: [
      {
        methodId: "compute",
        displayName: "Compute",
        inputPorts: [
          {
            portId: "request",
            acceptedTypeSets: [typeSet("omm", "OMM.fbs", "$OMM", "OMM")],
            minStreams: 1,
            maxStreams: 1,
            required: true,
          },
        ],
        outputPorts: [
          {
            portId: "result",
            acceptedTypeSets: [typeSet("cat", "CAT.fbs", "$CAT", "CAT")],
            minStreams: 1,
            maxStreams: 1,
            required: true,
          },
        ],
        maxBatch: 1,
        drainPolicy: "drain-to-empty",
      },
    ],
  };
}

const SOURCE_CODE = [
  "#include <stdint.h>",
  "int compute(void) { return 42; }",
  "",
].join("\n");

const THREADED_SOURCE_CODE = [
  "#include <pthread.h>",
  "#include <stdint.h>",
  "static void *worker(void *arg) {",
  "  *(int *)arg = 42;",
  "  return 0;",
  "}",
  "int compute(void) {",
  "  int value = 0;",
  "  pthread_t t;",
  "  if (pthread_create(&t, 0, worker, &value) != 0) return -1;",
  "  pthread_join(t, 0);",
  "  return value;",
  "}",
  "",
].join("\n");

function assertNoNonEssentialSections(wasmBytes, label) {
  const customSections = listWasmCustomSections(wasmBytes);
  const offending = customSections
    .map((section) => section.name)
    .filter((name) => isNonEssentialWasmCustomSectionName(name));
  assert.deepEqual(
    offending,
    [],
    `${label}: expected zero non-essential custom sections, found ${JSON.stringify(offending)}`,
  );
}

function instantiateAndCallCompute(wasmBytes) {
  const module = new WebAssembly.Module(wasmBytes);
  const imports = {};
  for (const entry of WebAssembly.Module.imports(module)) {
    assert.equal(entry.kind, "function", `unexpected ${entry.kind} import ${entry.module}.${entry.name}`);
    (imports[entry.module] ??= {})[entry.name] = () => 0;
  }
  const instance = new WebAssembly.Instance(module, imports);
  instance.exports._initialize?.();
  return instance.exports.compute();
}

async function main() {
  const t0 = Date.now();

  // 0. Public export parity across bundle, root, and browser entry points.
  assert.equal(rootEntry.stripNonEssentialWasmSections, stripNonEssentialWasmSections);
  assert.equal(browserEntry.stripNonEssentialWasmSections, stripNonEssentialWasmSections);

  // 1. Real compiles through clang wasm32-wasip1-threads (wasi-sequential + simd128
  //    and wasi-threads) so linker-emitted `target_features` survives stripping while
  //    linker-emitted `producers` / `.debug*` are removed automatically.
  const manifest = buildManifest("com.digitalarsenal.tests.wasm-section-stripping");
  const compiled = await compileModuleFromSource({
    manifest,
    sourceCode: SOURCE_CODE,
    language: "c",
    threadModel: "wasi-sequential",
    simd128: true,
    compileCache: false,
  });
  assert.equal(compiled.report.ok, true, JSON.stringify(compiled.report.errors));
  assert.equal(WebAssembly.validate(compiled.wasmBytes), true, "compiled wasi wasm must validate");
  assertNoNonEssentialSections(compiled.wasmBytes, "compiled wasi-sequential");

  const compiledTargetFeatures = getWasmCustomSections(compiled.wasmBytes, "target_features");
  assert.equal(compiledTargetFeatures.length, 1, "compiled wasi module must retain target_features");
  const featureEntries = readTargetFeatureEntries(compiled.wasmBytes);
  assert.ok(
    Array.isArray(featureEntries) && featureEntries.some((entry) => entry.name === "simd128"),
    "target_features must preserve simd128 entry",
  );
  const compiledManifestSections = getWasmCustomSections(
    compiled.wasmBytes,
    SDS_MANIFEST_SECTION_NAME,
  );
  assert.equal(compiledManifestSections.length, 1, "compiled module must carry sds.manifest");
  assert.equal(instantiateAndCallCompute(compiled.wasmBytes), 42);
  console.log(
    `compiled wasi-sequential: ${compiled.wasmBytes.length} B, custom sections=${JSON.stringify(
      listWasmCustomSections(compiled.wasmBytes).map((s) => s.name),
    )}`,
  );

  const compiledThreaded = await compileModuleFromSource({
    manifest: buildManifest("com.digitalarsenal.tests.wasm-section-stripping-threads"),
    sourceCode: THREADED_SOURCE_CODE,
    language: "c",
    threadModel: "wasi-threads",
    compileCache: false,
  });
  assert.equal(compiledThreaded.report.ok, true, JSON.stringify(compiledThreaded.report.errors));
  assert.equal(WebAssembly.validate(compiledThreaded.wasmBytes), true, "compiled wasi-threads wasm must validate");
  assertNoNonEssentialSections(compiledThreaded.wasmBytes, "compiled wasi-threads");
  assert.equal(
    getWasmCustomSections(compiledThreaded.wasmBytes, "target_features").length,
    1,
    "compiled wasi-threads module must retain target_features",
  );
  console.log(
    `compiled wasi-threads: ${compiledThreaded.wasmBytes.length} B, custom sections=${JSON.stringify(
      listWasmCustomSections(compiledThreaded.wasmBytes).map((s) => s.name),
    )}`,
  );

  // 2. Decorate the real compiled WASM with all non-essential sections plus
  //    preserved notice sections, then strip and assert exact byte parity.
  const thirdPartyNoticeBytes = textEncoder.encode(
    "Third-party notice: BSD-3-Clause / Apache-2.0 redistribution text.\n",
  );
  const bsdNoticeBytes = textEncoder.encode("BSD-2-Clause component notice.\n");
  const originalTargetFeaturesBytes = compiledTargetFeatures[0].slice();
  const originalManifestBytes = compiledManifestSections[0].slice();

  let decorated = compiled.wasmBytes;
  decorated = appendWasmCustomSection(decorated, ".debug_info", Uint8Array.from([0xde, 0xad, 0xbe, 0xef]));
  decorated = appendWasmCustomSection(decorated, ".debug_line", Uint8Array.from([0x01, 0x02, 0x03]));
  decorated = appendWasmCustomSection(decorated, "name", Uint8Array.from([0x01, 0x01, 0x00, 0x03, 0x66, 0x6f, 0x6f]));
  decorated = appendWasmCustomSection(decorated, "sourceMappingURL", textEncoder.encode("module.wasm.map"));
  decorated = appendWasmCustomSection(decorated, "external_debug_info", textEncoder.encode("module.dwp"));
  decorated = appendWasmCustomSection(decorated, "producers", Uint8Array.from([0x01, 0x08, 0x6c, 0x61, 0x6e, 0x67, 0x75, 0x61, 0x67, 0x65]));
  decorated = appendWasmCustomSection(decorated, "third-party-notice", thirdPartyNoticeBytes);
  decorated = appendWasmCustomSection(decorated, "bsd-notice", bsdNoticeBytes);
  assert.equal(WebAssembly.validate(decorated), true, "decorated wasm must validate before stripping");

  const stripped = stripNonEssentialWasmSections(decorated);
  assert.deepEqual(stripped.removedSections, [
    ".debug_info",
    ".debug_line",
    "name",
    "sourceMappingURL",
    "external_debug_info",
    "producers",
  ]);
  assert.equal(stripped.removedBytes, decorated.length - stripped.wasmBytes.length);
  assert.ok(stripped.removedBytes > 0, "expected positive removedBytes");
  assert.equal(WebAssembly.validate(stripped.wasmBytes), true, "stripped wasm must validate");
  assertNoNonEssentialSections(stripped.wasmBytes, "stripped decorated wasm");

  // Determinism, idempotency, and ArrayBuffer input acceptance.
  const strippedAgain = stripNonEssentialWasmSections(
    stripped.wasmBytes.buffer.slice(
      stripped.wasmBytes.byteOffset,
      stripped.wasmBytes.byteOffset + stripped.wasmBytes.byteLength,
    ),
  );
  assert.deepEqual(strippedAgain.removedSections, []);
  assert.equal(strippedAgain.removedBytes, 0);
  assert.deepEqual(Buffer.from(strippedAgain.wasmBytes), Buffer.from(stripped.wasmBytes));

  // Preserved custom sections remain byte-identical.
  assert.deepEqual(
    listWasmCustomSections(stripped.wasmBytes).map((s) => s.name),
    ["target_features", SDS_MANIFEST_SECTION_NAME, "third-party-notice", "bsd-notice"],
  );
  assert.deepEqual(
    Buffer.from(getWasmCustomSections(stripped.wasmBytes, "target_features")[0]),
    Buffer.from(originalTargetFeaturesBytes),
    "target_features must remain byte-identical",
  );
  assert.deepEqual(
    Buffer.from(getWasmCustomSections(stripped.wasmBytes, SDS_MANIFEST_SECTION_NAME)[0]),
    Buffer.from(originalManifestBytes),
    "sds.manifest must remain byte-identical",
  );
  assert.deepEqual(
    Buffer.from(getWasmCustomSections(stripped.wasmBytes, "third-party-notice")[0]),
    Buffer.from(thirdPartyNoticeBytes),
    "third-party-notice must remain byte-identical",
  );
  assert.deepEqual(
    Buffer.from(getWasmCustomSections(stripped.wasmBytes, "bsd-notice")[0]),
    Buffer.from(bsdNoticeBytes),
    "bsd-notice (*-notice) must remain byte-identical",
  );
  assert.equal(instantiateAndCallCompute(stripped.wasmBytes), 42);
  console.log(
    `stripped decorated wasm: removed ${stripped.removedSections.length} sections (${stripped.removedBytes} B), preserved ${JSON.stringify(
      listWasmCustomSections(stripped.wasmBytes).map((s) => s.name),
    )}`,
  );

  // 3. ML-DSA-65 signing + verification + byte-exact $PLG manifest parity on the stripped module.
  const keypair = JSON.parse(await readFile(DEV_KEYPAIR_PATH, "utf8"));
  const signed = await signModuleArtifact(stripped.wasmBytes, {
    privateKeySeedHex: keypair.privateKeySeedHex,
    keyId: keypair.keyId,
  });
  const verified = await verifyModuleArtifact(signed.wasmBytes, {
    trustedPublicKeys: [keypair.publicKeyHex],
    requireSignature: true,
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.algorithm, "ml-dsa-65");
  assert.equal(verified.keyId, keypair.keyId);

  const boundManifestBytes = await readBoundManifestBytes(signed.wasmBytes, {
    verifiedSignature: true,
  });
  assert.deepEqual(
    Buffer.from(boundManifestBytes),
    Buffer.from(originalManifestBytes),
    "signed code manifest must stay byte-identical to sds.manifest",
  );
  const located = await locateBoundPlgManifest(signed.wasmBytes);
  assert.equal(located.fromCode, true);
  assert.deepEqual(Buffer.from(located.bytes), Buffer.from(originalManifestBytes));

  const loadable = toLoadableWasmBytes(signed.wasmBytes);
  assert.equal(WebAssembly.validate(loadable), true, "signed portable wasm must validate");
  assertNoNonEssentialSections(loadable, "signed portable wasm");
  assert.deepEqual(
    listWasmCustomSections(loadable).map((s) => s.name),
    ["target_features", "third-party-notice", "bsd-notice"],
  );
  assert.deepEqual(
    Buffer.from(getWasmCustomSections(loadable, "target_features")[0]),
    Buffer.from(originalTargetFeaturesBytes),
  );
  assert.deepEqual(
    Buffer.from(getWasmCustomSections(loadable, "third-party-notice")[0]),
    Buffer.from(thirdPartyNoticeBytes),
  );
  assert.equal(instantiateAndCallCompute(loadable), 42);
  console.log(
    `signed + verified ML-DSA-65: keyId=${verified.keyId}, loadable=${loadable.length} B, manifest=${boundManifestBytes.length} B`,
  );

  // 4. Publication trailers (REC/MBL and ENC) must be refused cleanly.
  assert.throws(
    () => stripNonEssentialWasmSections(signed.wasmBytes),
    /publication trailer/i,
  );
  const recipient = await generateX25519Mlkem768Keypair();
  const encrypted = await encryptBytesForRecipient({
    plaintext: stripped.wasmBytes,
    recipientPublicKey: recipient.publicKey,
    context: "space-data-module-sdk/e2e-strip-test",
    rootType: "WASM",
  });
  const encBytes = Uint8Array.from(Buffer.from(encrypted.protectedBlobBase64, "base64"));
  const parsedEnc = extractPublicationRecordCollection(encBytes);
  assert.ok(parsedEnc?.enc, "expected ENC record in encrypted fixture");
  const encArtifact = appendPublicationRecordCollection(
    parsedEnc.payloadBytes,
    encodePublicationRecordCollection({ enc: parsedEnc.enc }),
  );
  assert.ok(createEncryptedEnvelopePayload({ protectedBlobBytes: encArtifact, enc: parsedEnc.enc }));
  assert.throws(
    () => stripNonEssentialWasmSections(encArtifact),
    /ENC-protected/i,
  );
  console.log("refused: REC/MBL signed trailer and ENC-protected artifact");

  console.log(`WASM-SECTION-STRIPPING PASS in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

main().catch((error) => {
  console.error(`WASM-SECTION-STRIPPING FAIL: ${error?.stack ?? error}`);
  process.exit(1);
});
