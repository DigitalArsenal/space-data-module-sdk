// CROSS-RUNTIME PARITY for the domain-separated module publication signature
// (graph task sdn-sdk-statement-domain-parity, Janus 2026-07-30).
//
// The statement `"SDN-MODULE-PUBLICATION-V1" || 0x00 || sha256(portable)` is
// implemented in Go three times (sdn-server/internal/sigdomain, the kubo twin,
// and the verifier that reads it) and in JS once — here, for BOTH the browser
// loader and the Node/WasmEdge loader. An artifact that verifies on the node
// and is refused in the browser is a P1 cross-runtime defect, so this suite
// does not write its own fixtures: it reads the SHARED vector file the node's
// Go suite reads, byte-for-byte.
//
//   test/support/statement-domain-vectors.json
//     == space-data-network/sdn-server/internal/modulert/testdata/statement-domain-vectors.json
//     == space-data-network/kubo/sdn/modulert/testdata/statement-domain-vectors.json
//
// All three suites pin the file's sha256 (VECTORS_SHA256 here,
// vectorsSHA256 in both copies of publication_signature_vectors_test.go), so
// editing one copy turns the OTHERS red. The regeneration recipe lives in the
// sdn-server copy's header and only there. The vector SET (names, preimages,
// reasons) was produced by Go's sigdomain.Statement; since
// spacedatanetwork-stack#1628 every signature in it is pure ML-DSA-65 over the
// preimage the Go Ed25519 signature covered (test/support/
// statement-domain-vectors-pqc.mjs), and the node's copies must be replaced
// byte-identically when the node verifies ML-DSA-65. The artifact envelopes
// were produced by this SDK's own writer.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ModuleSignatureError,
  verifyModuleArtifact,
} from "../src/bundle/signing.js";
import {
  CONTENT_HASH_SIZE,
  DOMAIN_MODULE_PUBLICATION_V1,
  DOMAIN_UPDATE_MANIFEST_V1,
  DOMAIN_UPDATE_SIGNAL_V1,
  SignatureDomainError,
  describe as describeDomain,
  domains as registeredDomains,
  registered,
  statement,
} from "../src/bundle/sigdomain.js";
import { mldsa65PublicKey, mldsa65Sign, sha256Bytes } from "../src/utils/wasmCrypto.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS_PATH = path.join(
  __dirname,
  "support",
  "statement-domain-vectors.json",
);

// Pinned in the node's Go suite too. See this file's header.
const VECTORS_SHA256 =
  "1e785d3a9b006a166b70f06eb391c10952c93c8e71761f341742f7a807509c10";

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

const vectorsRaw = await readFile(VECTORS_PATH);
const vectors = JSON.parse(vectorsRaw.toString("utf8"));

// Where this SDK's verdict differs from the shared file's (the node's) on
// purpose. 0.11.0 removed the two forms without a statement domain (the bare
// module digest and the whole-bundle digest); the node's verifier still admits
// them until the node changes in step. The shared file stays the node's bytes,
// so the SDK's expectation for those vectors is stated here, by name, and the
// file's own expectation is checked to be the node's (so a regenerated file
// that already refuses them shows up here). Both removed forms are refused
// before the signer is asked about, so even the untrusted-signer and tampered
// bundle vectors get the form's name as their reason.
const refusedAs = (reason) => ({ verified: false, reason, statementDomain: "" });
const SDK_EXPECTATIONS = Object.freeze({
  "legacy-bare-digest-no-domain": {
    nodeExpect: { verified: true, reason: "ok" },
    expect: refusedAs("legacy_module_signature"),
  },
  "bundle-scope-signed-ok": {
    nodeExpect: { verified: true, reason: "ok" },
    expect: refusedAs("legacy_bundle_signature"),
  },
  "bundle-scope-untrusted-signer": {
    nodeExpect: { verified: false, reason: "untrusted_signer" },
    expect: refusedAs("legacy_bundle_signature"),
  },
  "bundle-scope-recorded-digest-tampered": {
    nodeExpect: { verified: false, reason: "hash_mismatch" },
    expect: refusedAs("legacy_bundle_signature"),
  },
});

for (const vector of vectors.artifacts) {
  const override = SDK_EXPECTATIONS[vector.name];
  if (!override) continue;
  vector.nodeExpect = vector.expect;
  vector.expect = { ...vector.expect, ...override.expect };
}

test("the SDK's stated differences from the shared vectors are the ones named", () => {
  for (const [name, override] of Object.entries(SDK_EXPECTATIONS)) {
    const vector = vectors.artifacts.find((entry) => entry.name === name);
    assert.ok(vector, `shared vectors no longer carry ${name}`);
    assert.equal(vector.nodeExpect.verified, override.nodeExpect.verified);
    assert.equal(vector.nodeExpect.reason, override.nodeExpect.reason);
  }
});

test("the shared vector file is the same bytes the node's Go suite reads", () => {
  const sum = createHash("sha256").update(vectorsRaw).digest("hex");
  assert.equal(
    sum,
    VECTORS_SHA256,
    "shared vector file drifted — regenerate BOTH copies (SDK test/support + sdn-server internal/modulert/testdata) and update the pinned sha256 in BOTH suites",
  );
});

test("the statement-domain registry is closed and matches the node's", () => {
  assert.deepEqual(
    registeredDomains(),
    vectors.registry.map((entry) => entry.domain),
    "the JS registry has drifted from the node's sigdomain registry",
  );
  for (const entry of vectors.registry) {
    assert.equal(describeDomain(entry.domain), entry.description);
    assert.equal(registered(entry.domain), true);
  }
  assert.equal(registered("SDN-MADE-UP-DOMAIN"), false);
  assert.equal(CONTENT_HASH_SIZE, 32);
  // The domains the node registers, named explicitly so a fourth cannot slip in
  // as "the vectors said so". SDN-UPDATE-SIGNAL-V1 was admitted deliberately on
  // 2026-08-09 (owner ruling: the publisher pushes a signed update signal and
  // every install upgrades itself in place) — registered, so the JS registry
  // still mirrors the node's exactly, and REFUSED by the module verifier, which
  // the update-signal-domain-is-refused-for-a-module vector below pins.
  assert.deepEqual(registeredDomains(), [
    DOMAIN_MODULE_PUBLICATION_V1,
    DOMAIN_UPDATE_MANIFEST_V1,
    DOMAIN_UPDATE_SIGNAL_V1,
  ]);
});

test("statement() reproduces the node's preimage bytes exactly", () => {
  for (const vector of vectors.statements) {
    if (!vector.registered) {
      assert.throws(
        () => statement(vector.domain, hexToBytes(vector.contentHashHex)),
        (error) =>
          error instanceof SignatureDomainError &&
          error.code === "unregistered_statement_domain",
        `${vector.name}: an unregistered domain must have no statement at all`,
      );
      continue;
    }
    assert.equal(
      bytesToHex(statement(vector.domain, hexToBytes(vector.contentHashHex))),
      vector.statementHex,
      `${vector.name}: preimage bytes differ from the node's`,
    );
  }
});

test("statement() refuses a content hash that is not 32 raw bytes", () => {
  // The trap this closes: passing the hex TEXT of a hash instead of its bytes
  // would otherwise yield a perfectly valid signature over the wrong preimage.
  const hex = vectors.statements[0].contentHashHex;
  assert.throws(
    () => statement(DOMAIN_MODULE_PUBLICATION_V1, new TextEncoder().encode(hex)),
    (error) =>
      error instanceof SignatureDomainError &&
      error.code === "invalid_content_hash",
  );
  assert.throws(
    () => statement(DOMAIN_MODULE_PUBLICATION_V1, new Uint8Array(31)),
    (error) => error.code === "invalid_content_hash",
  );
});

test("signing the statement here reproduces the vector's signature bytes", async () => {
  // Deterministic ML-DSA-65 (FIPS 204 rnd = 0^32): same seed + same preimage
  // => the same 3309 bytes in every runtime.
  const seed = hexToBytes(vectors.signerSeedHex);
  const publicKey = await mldsa65PublicKey(seed);
  assert.equal(bytesToHex(publicKey), vectors.signerPublicKeyHex);

  const portable = hexToBytes(vectors.portableHex);
  const contentHash = await sha256Bytes(portable);
  const signature = await mldsa65Sign(
    statement(DOMAIN_MODULE_PUBLICATION_V1, contentHash),
    seed,
  );

  const nodeSigned = vectors.artifacts.find(
    (vector) => vector.name === "domain-signed-ok",
  );
  assert.ok(nodeSigned, "vector file is missing the domain-signed-ok artifact");
  assert.equal(
    bytesToHex(signature),
    nodeSigned.signatureEntry.signatureHex,
    "JS-produced signature differs from the node's over the same statement",
  );
});

for (const vector of vectors.artifacts) {
  test(`artifact vector: ${vector.name}`, async () => {
    const artifact = hexToBytes(vector.sdkArtifactHex);
    const options = { trustedPublicKeys: vector.trustedPublicKeysHex };

    if (vector.expect.verified) {
      const result = await verifyModuleArtifact(artifact, options);
      assert.equal(result.verified, true, vector.why);
      assert.equal(result.signed, true);
      assert.equal(
        result.statementDomain ?? "",
        vector.expect.statementDomain,
        `${vector.name}: statementDomain differs from the node's`,
      );
      assert.equal(
        result.contentHashHex,
        vector.expect.contentHashHex,
        `${vector.name}: portable content hash differs from the node's`,
      );
      // WHAT the signature covered, not merely that it passed. Agreeing on the
      // verdict while disagreeing on the basis is precisely how sdn-server
      // reported hash_mismatch for a bundle-scope artifact this verifier and
      // the kubo twin both accepted.
      assert.equal(
        result.signatureScope ?? "",
        vector.expect.signatureScope,
        `${vector.name}: signature scope differs from the node's`,
      );
      assert.equal(
        result.signedHashHex ?? "",
        vector.expect.signedHashHex,
        `${vector.name}: signed digest differs from the node's`,
      );
      return;
    }

    await assert.rejects(
      verifyModuleArtifact(artifact, options),
      (error) => {
        assert.ok(
          error instanceof ModuleSignatureError,
          `${vector.name}: expected a ModuleSignatureError, got ${error}`,
        );
        assert.equal(
          error.code,
          vector.expect.reason,
          `${vector.name}: refusal reason differs from the node's — ${vector.why}`,
        );
        if (vector.expect.statementDomain !== "") {
          assert.equal(
            error.statementDomain ?? "",
            vector.expect.statementDomain,
            `${vector.name}: reported statement domain differs from the node's`,
          );
        }
        return true;
      },
      vector.why,
    );
  });
}

test("the verifier and its crypto cannot fork per runtime", async () => {
  // TRI-RUNTIME, structurally rather than by testing twice: `./bundle` and
  // `./utils/wasm-crypto` must resolve to ONE file under every export
  // condition. The moment either grows a {browser, default} fork, "the browser
  // verifier" becomes a different program from "the Node/WasmEdge verifier"
  // and this whole vector file stops proving anything about the browser.
  const packageJson = JSON.parse(
    await readFile(path.join(__dirname, "..", "package.json"), "utf8"),
  );
  for (const subpath of ["./bundle", "./utils/wasm-crypto"]) {
    assert.equal(
      typeof packageJson.exports[subpath],
      "string",
      `${subpath} must resolve to a single file for every runtime; a conditional export here forks the signature verifier`,
    );
  }
  // And the verifier itself must not sniff the runtime.
  const verifierSource = await readFile(
    path.join(__dirname, "..", "src", "bundle", "sigdomain.js"),
    "utf8",
  );
  for (const sniff of ["typeof window", "typeof document", "navigator", "process.versions"]) {
    assert.ok(
      !verifierSource.includes(sniff),
      `sigdomain.js must contain no runtime detection (found ${sniff})`,
    );
  }
});

test("the browser export condition resolves the same verifier and agrees on every vector", async () => {
  // Resolution under `--conditions=browser` is what a bundler does; running the
  // vectors through THAT resolution is the browser lane's evidence. It is a
  // child process because export conditions are fixed at process start.
  const script = `
    import { verifyModuleArtifact } from "space-data-module-sdk/bundle";
    import { readFile } from "node:fs/promises";
    const vectors = JSON.parse(await readFile(${JSON.stringify(VECTORS_PATH)}, "utf8"));
    const hexToBytes = (hex) => {
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      return out;
    };
    const results = [];
    for (const vector of vectors.artifacts) {
      const options = { trustedPublicKeys: vector.trustedPublicKeysHex };
      try {
        const result = await verifyModuleArtifact(hexToBytes(vector.sdkArtifactHex), options);
        results.push({ name: vector.name, verified: result.verified, reason: "ok", statementDomain: result.statementDomain ?? "" });
      } catch (error) {
        results.push({ name: vector.name, verified: false, reason: error.code, statementDomain: error.statementDomain ?? "" });
      }
    }
    process.stdout.write(JSON.stringify(results));
  `;
  const child = spawnSync(
    process.execPath,
    ["--conditions=browser", "--input-type=module", "-e", script],
    { cwd: path.join(__dirname, ".."), encoding: "utf8" },
  );
  assert.equal(
    child.status,
    0,
    `browser-condition child failed: ${child.stderr || child.stdout}`,
  );
  const results = JSON.parse(child.stdout);
  assert.equal(results.length, vectors.artifacts.length);
  for (const [index, vector] of vectors.artifacts.entries()) {
    const got = results[index];
    assert.equal(got.name, vector.name);
    assert.equal(
      got.verified,
      vector.expect.verified,
      `${vector.name}: browser condition disagrees with Node on the verdict`,
    );
    assert.equal(
      got.reason,
      vector.expect.reason,
      `${vector.name}: browser condition disagrees with Node on the reason`,
    );
    assert.equal(
      got.statementDomain,
      vector.expect.statementDomain,
      `${vector.name}: browser condition disagrees with Node on the statement domain`,
    );
  }
});

test("a node-signed artifact is refused when its payload is swapped for another module", async () => {
  // Not in the shared file because it is built from two vectors at once: take
  // the accepted artifact's trailer and put a DIFFERENT module in front of it.
  // The signature still checks out against its own statement — but not against
  // the statement over these bytes, which is the whole point of binding the
  // content hash into the preimage.
  const ok = vectors.artifacts.find((v) => v.name === "domain-signed-ok");
  const tamperedVector = vectors.artifacts.find(
    (v) => v.name === "domain-signed-tampered-payload",
  );
  const okArtifact = hexToBytes(ok.sdkArtifactHex);
  const otherPortable = hexToBytes(tamperedVector.portableHex);
  const okPortableLength = hexToBytes(ok.portableHex).length;

  const swapped = new Uint8Array(
    otherPortable.length + (okArtifact.length - okPortableLength),
  );
  swapped.set(otherPortable, 0);
  swapped.set(okArtifact.subarray(okPortableLength), otherPortable.length);

  await assert.rejects(
    verifyModuleArtifact(swapped, {
      trustedPublicKeys: ok.trustedPublicKeysHex,
    }),
    (error) => error instanceof ModuleSignatureError,
  );
});
