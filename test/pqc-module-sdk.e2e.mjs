// One end-to-end check of the module SDK's post-quantum layer
// (DigitalArsenal/spacedatanetwork-stack#1628, Layer 3).
//
//   node test/pqc-module-sdk.e2e.mjs
//
// The SAME battery (one function, serialized into the page) runs in Node and
// in headless Chromium (playwright-core, the Playwright headless shell), each
// on its own host surface (NodeHost / BrowserHost), and the two result sets
// must be byte-identical:
//
// 1. $REC module signing, pure ML-DSA-65 (FIPS 204, 1952 B key, 3309 B
//    signature, deterministic, empty context): signModuleArtifact with the
//    committed test key sdm-dev-test-pqc-2026 -> verifyModuleArtifact; a
//    tampered payload, an untrusted signer and a module re-labelled
//    SDN-UPDATE-MANIFEST-V1 are refused; a correct Ed25519 domain signature is
//    refused by name (classical_signature_refused). Update manifests and update
//    signals (SDN-UPDATE-MANIFEST-V1 / SDN-UPDATE-SIGNAL-V1) sign and verify
//    with ML-DSA-65 and do not cross domains. keyslot.sign "ml-dsa-65" on the
//    host gives the same signature bytes as the SDK signer. PLG carries
//    SIGNATURE_ALGORITHM "ml-dsa-65".
// 2. Protected module delivery, x25519-mlkem768-hkdf-aes-256-gcm-rec: SDS
//    $ENC 1.0.3 (KeyExchange.X25519_MLKEM768, KEM_CIPHERTEXT 1088 B, AUTH_TAG
//    16 B, AES_256_GCM, HKDF_SHA256) inside the $REC trailer; a module is
//    protected, signed over its ciphertext, verified, decrypted to the exact
//    plaintext; tampered ciphertext / tag / KEM ciphertext / $ENC metadata are
//    refused; a classical X25519-only envelope, recipient key and $KMF key are
//    refused by name (classical_delivery_refused); keyslot.unwrap
//    "x25519-ml-kem-768" on the host; $KMF 1.82.3 HybridX25519MlKem768Public.
// 3. Go 1.26 crypto/hpke.MLKEM768X25519() byte-for-byte: the X-Wing shared
//    secret of the SDK's own $ENC record (from each runtime) equals Go's
//    combiner, Go's HPKE recipient opens it, and Go's HPKE sender's
//    encapsulation decapsulates in each runtime to Go's shared secret; the
//    AES key derived from Go's shared secret opens the SDK envelope.
// 4. Licensing records, pure PQ (DigitalArsenal/spacedatanetwork-stack#1652,
//    SDK 0.15.0): $LCH request with a 1216 B hybrid X25519||ML-KEM-768
//    requester key and a 1952 B ML-DSA-65 requester signing key; the
//    requester signs the provider's $LCH response with ML-DSA-65 (3309 B) in
//    $LPF and the proof verifies; the provider wraps a 96 B hybrid content key
//    in $LGR (X25519_MLKEM768 + HKDF_SHA256 + AES_256_GCM, KEM_CIPHERTEXT
//    1088 B, AUTH_TAG 16 B, AAD = encRecordAad), signs the grant with
//    ML-DSA-65 (1952 B verifier key, 3309 B signature), and the requester
//    decodes, validates, verifies and unwraps it to the exact content key;
//    node:crypto independently opens the wrapped key with the X-Wing secret
//    and the encRecordAad bytes. Refused: 32 B Ed25519/X25519 keys, 64 B
//    Ed25519 proof and grant signatures (a real Ed25519 grant signature
//    included), classical X25519/AES_256_CTR wrapped keys.
//
// No network. Fails closed when Go 1.26, the headless shell or
// hd-wallet-wasm 2.3.0 is missing.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, hkdfSync, createDecipheriv } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright-core";

import * as flatbuffers from "flatbuffers";
import * as LCHModule from "spacedatastandards.org/lib/js/LCH/main.js";
import * as LGRModule from "spacedatastandards.org/lib/js/LGR/main.js";

import * as nodeSdk from "../src/index.js";
import * as licensingSdk from "../src/licensing/index.js";
import * as wasmCrypto from "../src/utils/wasmCrypto.js";
import { resolveHeadlessShell } from "../src/testing/headlessShell.js";

const SDS = { ...LCHModule, ...LGRModule };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const started = Date.now();
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const unhex = (text) => new Uint8Array(Buffer.from(text, "hex"));
const concat = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));

// --- fixed inputs: both runtimes get the same ones ------------------------------------------------------
const devKeypair = JSON.parse(await readFile(path.join(root, "test/support/dev-module-signing-keypair.json"), "utf8"));
const INPUT = {
  devSeedHex: devKeypair.privateKeySeedHex,
  devPublicKeyHex: devKeypair.publicKeyHex,
  devKeyId: devKeypair.keyId,
  // A 96-byte hybrid recipient seed and the deterministic encapsulation randomness.
  recipientSeedHex: createHash("sha512").update("sdm-pqc-e2e recipient").digest("hex") +
    createHash("sha256").update("sdm-pqc-e2e recipient tail").digest("hex"),
  encapsulationSeedHex: createHash("sha512").update("sdm-pqc-e2e eseed").digest("hex"),
  nonceHex: "0102030405060708090a0b0c",
  // Classical material, only to prove it is refused.
  ed25519SeedHex: createHash("sha256").update("sdm-pqc-e2e ed25519").digest("hex"),
  x25519PrivateHex: createHash("sha256").update("sdm-pqc-e2e x25519").digest("hex"),
  // Licensing: ML-DSA-65 seeds, the 96 B hybrid content key, the grant wrap's encapsulation randomness.
  requesterSigningSeedHex: createHash("sha256").update("sdm-pqc-e2e licensing requester").digest("hex"),
  providerSigningSeedHex: createHash("sha256").update("sdm-pqc-e2e licensing provider").digest("hex"),
  contentKeySeedHex: createHash("sha512").update("sdm-pqc-e2e content key").digest("hex") +
    createHash("sha256").update("sdm-pqc-e2e content key tail").digest("hex"),
  grantEncapsulationSeedHex: createHash("sha512").update("sdm-pqc-e2e grant eseed").digest("hex"),
};
assert.equal(INPUT.recipientSeedHex.length, 192);

// --- the battery: run in Node and in Chromium, results must match ----------------------------------------
// Self-contained (no closure): serialized into the page. `sdk` carries the SDK surface under test, `input`
// the fixed inputs, `go` the Go answers when the Go phase has run.
async function battery(sdk, input, go) {
  const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const unhex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  const b64 = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
  const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const checks = [];
  const check = (condition, name) => { if (!condition) throw new Error(`check failed: ${name}`); checks.push(name); };
  const refusedWith = async (promise, code, name) => {
    try { await promise; } catch (error) { check(error?.code === code, `${name} (got ${error?.code ?? error?.message})`); return; }
    throw new Error(`check failed: ${name} (not refused)`);
  };
  const refused = async (promise, name) => {
    try { await promise; } catch { checks.push(name); return; }
    throw new Error(`check failed: ${name} (not refused)`);
  };
  const out = {};
  // A minimal valid wasm module with one custom section.
  const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x00, 0x05, 0x01, 0x78, 0x01, 0x02, 0x03]);
  const trust = { trustedPublicKeys: [input.devPublicKeyHex], requireSignature: true };

  // ---- 1. ML-DSA-65 $REC module signing --------------------------------------------------------------
  const signed = await sdk.signModuleArtifact(wasm, { privateKeySeedHex: input.devSeedHex, keyId: input.devKeyId });
  check(signed.signature.algorithm === "ml-dsa-65", "signature entry algorithm is ml-dsa-65");
  check(signed.signature.publicKeyHex === input.devPublicKeyHex, "signer key is the committed test key");
  check(signed.signature.publicKeyHex.length === 3904, "ML-DSA-65 public key is 1952 bytes");
  check(signed.signature.signatureHex.length === 6618, "ML-DSA-65 signature is 3309 bytes");
  check(signed.signature.statementDomain === sdk.DOMAIN_MODULE_PUBLICATION_V1, "statement domain SDN-MODULE-PUBLICATION-V1");
  const verified = await sdk.verifyModuleArtifact(signed.wasmBytes, trust);
  check(verified.verified && verified.algorithm === "ml-dsa-65" && verified.testSigner === true, "ML-DSA-65 module signature verifies (test signer)");
  out.moduleSignatureHex = signed.signature.signatureHex;
  out.signedArtifactSha256 = hex(await sdk.sha256Bytes(signed.wasmBytes));

  const tampered = Uint8Array.from(signed.wasmBytes);
  tampered[12] ^= 0x01;
  await refusedWith(sdk.verifyModuleArtifact(tampered, trust), "hash_mismatch", "tampered payload is refused");
  await refusedWith(
    sdk.verifyModuleArtifact(signed.wasmBytes, { trustedPublicKeys: ["ab".repeat(1952)], requireSignature: true }),
    "untrusted_signer", "untrusted ML-DSA-65 signer is refused");
  const sigTampered = { ...signed.signature, signatureHex: signed.signature.signatureHex.slice(0, 200) + (signed.signature.signatureHex[200] === "0" ? "1" : "0") + signed.signature.signatureHex.slice(201) };
  const sigTamperedBundle = await sdk.createSingleFileBundle({ wasmBytes: wasm, signature: sigTampered });
  await refusedWith(sdk.verifyModuleArtifact(sigTamperedBundle.wasmBytes, trust), "invalid_signature", "a flipped ML-DSA-65 signature byte is refused");
  const relabelled = await sdk.createSingleFileBundle({ wasmBytes: wasm, signature: { ...signed.signature, statementDomain: sdk.DOMAIN_UPDATE_MANIFEST_V1 } });
  await refusedWith(sdk.verifyModuleArtifact(relabelled.wasmBytes, trust), "unsupported_statement_domain", "a module signature relabelled as an update manifest is refused");

  // A CORRECT Ed25519 domain signature, as 0.13.x wrote it: refused by name.
  const edSeed = unhex(input.ed25519SeedHex);
  const edPublic = await sdk.ed25519PublicKey(edSeed);
  const portableHash = await sdk.sha256Bytes(wasm);
  const edSignature = await sdk.ed25519Sign(sdk.buildSignatureStatement(sdk.DOMAIN_MODULE_PUBLICATION_V1, portableHash), edSeed);
  check(await sdk.ed25519Verify(sdk.buildSignatureStatement(sdk.DOMAIN_MODULE_PUBLICATION_V1, portableHash), edSignature, edPublic), "the legacy Ed25519 signature is itself valid");
  const legacy = await sdk.createSingleFileBundle({
    wasmBytes: wasm,
    signature: {
      algorithm: "ed25519", keyId: "sdm-dev-test-2026", publicKeyHex: hex(edPublic), signatureHex: hex(edSignature),
      signedHashAlgorithm: "sha256-canonical-module-hash", signedHashHex: hex(portableHash), statementDomain: sdk.DOMAIN_MODULE_PUBLICATION_V1,
    },
  });
  await refusedWith(sdk.verifyModuleArtifact(legacy.wasmBytes, trust), "classical_signature_refused", "a legacy Ed25519 module signature is refused by name");
  await refusedWith(
    sdk.verifyModuleArtifact(legacy.wasmBytes, { trustedPublicKeys: [hex(edPublic)], requireSignature: true }),
    "classical_signature_refused", "an Ed25519 trusted key is refused by name");
  await refusedWith(sdk.signModuleArtifact(wasm, { privateKeySeedHex: input.ed25519SeedHex, algorithm: "ed25519" }),
    "classical_signature_refused", "signing with Ed25519 is refused by name");

  // Update manifests and update signals: ML-DSA-65, domain-separated.
  const manifestHash = await sdk.sha256Bytes(new TextEncoder().encode('{"version":"0.14.0"}'));
  for (const domain of [sdk.DOMAIN_UPDATE_MANIFEST_V1, sdk.DOMAIN_UPDATE_SIGNAL_V1]) {
    const entry = await sdk.signUpdateStatement({ statementDomain: domain, contentHash: manifestHash, privateKeySeedHex: input.devSeedHex, keyId: input.devKeyId });
    check(entry.algorithm === "ml-dsa-65" && entry.signatureHex.length === 6618, `${domain} is signed with ML-DSA-65`);
    const ok = await sdk.verifyUpdateStatement(entry, { trustedPublicKeys: [input.devPublicKeyHex], contentHash: manifestHash });
    check(ok.verified && ok.statementDomain === domain, `${domain} verifies`);
    const other = domain === sdk.DOMAIN_UPDATE_MANIFEST_V1 ? sdk.DOMAIN_UPDATE_SIGNAL_V1 : sdk.DOMAIN_UPDATE_MANIFEST_V1;
    await refusedWith(sdk.verifyUpdateStatement({ ...entry, statementDomain: other }, { trustedPublicKeys: [input.devPublicKeyHex], contentHash: manifestHash }),
      "invalid_signature", `${domain} signature does not verify as ${other}`);
    out[`${domain}SignatureHex`] = entry.signatureHex;
  }

  // keyslot.sign "ml-dsa-65" on this runtime's host: the same bytes as the SDK signer.
  const statementBytes = sdk.buildSignatureStatement(sdk.DOMAIN_MODULE_PUBLICATION_V1, portableHash);
  const hostSigned = await sdk.host.keyslot.sign({ slotId: "publisher", payload: b64(statementBytes), algorithm: "ml-dsa-65" });
  check(hostSigned.algorithm === "ml-dsa-65", "keyslot.sign answers ml-dsa-65");
  check(hex(unb64(hostSigned.signature)) === signed.signature.signatureHex, "keyslot.sign ml-dsa-65 = the SDK's module signature bytes");

  // PLG.SIGNATURE_ALGORITHM.
  const plg = sdk.decodePluginManifest(sdk.encodePluginManifest({
    pluginId: "com.example.pqc", name: "pqc", version: "0.14.0", pluginFamily: "analysis",
    methods: [], signature: unhex(signed.signature.signatureHex),
  }));
  check(plg.signatureAlgorithm === "ml-dsa-65", "PLG.SIGNATURE_ALGORITHM is ml-dsa-65 for a signed manifest");

  // ---- 2. hybrid X25519+ML-KEM-768 protected module delivery ------------------------------------------
  const recipient = await sdk.x25519Mlkem768KeypairFromSeed(unhex(input.recipientSeedHex));
  check(recipient.publicKey.length === 1216, "hybrid recipient public key is 1216 bytes");
  out.recipientPublicKeySha256 = hex(await sdk.sha256Bytes(recipient.publicKey));
  const envelope = await sdk.encryptBytesForRecipient({
    plaintext: wasm, recipientPublicKey: recipient.publicKey, context: "space-data-module-sdk/package", rootType: "WASM",
    encapsulationSeed: unhex(input.encapsulationSeedHex), nonceStart: unhex(input.nonceHex), timestamp: 1767225600000,
  });
  check(envelope.scheme === "x25519-mlkem768-hkdf-aes-256-gcm-rec", "envelope scheme is x25519-mlkem768-hkdf-aes-256-gcm-rec");
  const protectedBytes = unb64(envelope.protectedBlobBase64);
  const parsed = sdk.extractPublicationRecordCollection(protectedBytes);
  check(parsed.enc.keyExchange === "X25519_MLKEM768", "$ENC KEY_EXCHANGE X25519_MLKEM768");
  check(parsed.enc.symmetric === "AES_256_GCM" && parsed.enc.keyDerivation === "HKDF_SHA256", "$ENC AES_256_GCM + HKDF_SHA256");
  check(parsed.enc.ephemeralPublicKey.length === 32 && parsed.enc.kemCiphertext.length === 1088 && parsed.enc.authTag.length === 16,
    "$ENC EPHEMERAL_PUBLIC_KEY 32 B, KEM_CIPHERTEXT 1088 B, AUTH_TAG 16 B");
  out.protectedBlobSha256 = hex(await sdk.sha256Bytes(protectedBytes));
  out.encEphemeralHex = hex(parsed.enc.ephemeralPublicKey);
  out.encKemCiphertextHex = hex(parsed.enc.kemCiphertext);
  out.encContext = parsed.enc.context;
  out.encNonceHex = hex(parsed.enc.nonceStart);
  out.encAuthTagHex = hex(parsed.enc.authTag);
  out.encAadHex = hex(sdk.encodeEncRecord({ ...parsed.enc, authTag: null }));
  out.ciphertextHex = hex(parsed.payloadBytes);

  // Signed over its ciphertext, verified, then decrypted to the exact plaintext.
  const signedProtected = await sdk.signModuleArtifact(protectedBytes, { privateKeySeedHex: input.devSeedHex, keyId: input.devKeyId });
  check((await sdk.verifyModuleArtifact(signedProtected.wasmBytes, trust)).verified, "the protected module's ML-DSA-65 signature over its ciphertext verifies");
  const opened = await sdk.decryptProtectedBytes({ protectedBytes: signedProtected.wasmBytes, recipientPrivateKey: recipient.seed });
  check(hex(opened) === hex(wasm), "decrypted module = the plaintext module");
  const viaEnvelope = await sdk.decryptBytesFromEnvelope({ envelope, recipientPrivateKey: recipient.seed });
  check(hex(viaEnvelope) === hex(wasm), "decryptBytesFromEnvelope opens the envelope");

  // Tamper rejection: ciphertext, AUTH_TAG, KEM_CIPHERTEXT, X25519 ephemeral, $ENC metadata, wrong recipient.
  const reseal = (enc, payload = parsed.payloadBytes) =>
    sdk.appendPublicationRecordCollection(payload, sdk.encodePublicationRecordCollection({ enc }));
  const flip = (bytes, at) => { const c = Uint8Array.from(bytes); c[at] ^= 0x01; return c; };
  await refused(sdk.decryptProtectedBytes({ protectedBytes: reseal(parsed.enc, flip(parsed.payloadBytes, 3)), recipientPrivateKey: recipient.seed }), "tampered ciphertext is refused");
  await refused(sdk.decryptProtectedBytes({ protectedBytes: reseal({ ...parsed.enc, authTag: flip(parsed.enc.authTag, 0) }), recipientPrivateKey: recipient.seed }), "tampered AUTH_TAG is refused");
  await refused(sdk.decryptProtectedBytes({ protectedBytes: reseal({ ...parsed.enc, kemCiphertext: flip(parsed.enc.kemCiphertext, 500) }), recipientPrivateKey: recipient.seed }), "tampered KEM_CIPHERTEXT is refused");
  await refused(sdk.decryptProtectedBytes({ protectedBytes: reseal({ ...parsed.enc, ephemeralPublicKey: flip(parsed.enc.ephemeralPublicKey, 7) }), recipientPrivateKey: recipient.seed }), "tampered X25519 ephemeral key is refused");
  await refused(sdk.decryptProtectedBytes({ protectedBytes: reseal({ ...parsed.enc, rootType: "WAZM" }), recipientPrivateKey: recipient.seed }), "tampered $ENC metadata (AAD) is refused");
  const stranger = await sdk.generateX25519Mlkem768Keypair();
  await refused(sdk.decryptProtectedBytes({ protectedBytes, recipientPrivateKey: stranger.privateKey }), "another recipient cannot open it");
  await refused(sdk.encryptBytesForRecipient({ plaintext: wasm, recipientPublicKey: recipient.publicKey, recipientKeyId: recipient.publicKey }), "an oversized (>32 B) recipientKeyId is refused before encoding");

  // Classical X25519-only delivery: refused by name, as an envelope, a recipient key, a private key and a $KMF key.
  const x25519Private = unhex(input.x25519PrivateHex);
  const x25519Public = await sdk.x25519PublicKey(x25519Private);
  await refusedWith(sdk.encryptBytesForRecipient({ plaintext: wasm, recipientPublicKey: x25519Public }), "classical_delivery_refused", "a 32-byte X25519 recipient key is refused");
  const classicalEnc = {
    keyExchange: "X25519", symmetric: "AES_256_GCM", keyDerivation: "HKDF_SHA256",
    ephemeralPublicKey: x25519Public, nonceStart: unhex(input.nonceHex), context: "space-data-module-sdk/package",
  };
  const classicalBlob = sdk.appendPublicationRecordCollection(parsed.payloadBytes, sdk.encodePublicationRecordCollection({ enc: classicalEnc }));
  await refusedWith(sdk.decryptProtectedBytes({ protectedBytes: classicalBlob, recipientPrivateKey: recipient.seed }), "classical_delivery_refused", "a classical X25519 $ENC record is refused");
  await refusedWith(sdk.decryptBytesFromEnvelope({ envelope: { ...envelope, scheme: "x25519-hkdf-aes-256-gcm-rec" }, recipientPrivateKey: recipient.seed }),
    "classical_delivery_refused", "the x25519-hkdf-aes-256-gcm-rec envelope scheme is refused");
  await refusedWith(sdk.decryptProtectedBytes({ protectedBytes, recipientPrivateKey: x25519Private }), "classical_delivery_refused", "a 32-byte X25519 private key is refused");

  // $KMF 1.82.3 public keys.
  const kmf = sdk.decodePublicKeyMaterial(sdk.encodePublicKeyMaterial({ kind: "x25519-ml-kem-768", keyId: "recipient", publicKey: recipient.publicKey }));
  check(kmf.kind === "x25519-ml-kem-768" && hex(kmf.publicKey) === hex(recipient.publicKey), "$KMF HybridX25519MlKem768Public round-trips");
  const kmfSigner = sdk.decodePublicKeyMaterial(sdk.encodePublicKeyMaterial({ kind: "ml-dsa-65", keyId: input.devKeyId, publicKey: unhex(input.devPublicKeyHex) }));
  check(kmfSigner.kind === "ml-dsa-65", "$KMF MlDsa65Public round-trips");
  out.kmfRecipientHex = hex(sdk.encodePublicKeyMaterial({ kind: "x25519-ml-kem-768", keyId: "recipient", publicKey: recipient.publicKey }));

  // keyslot.unwrap "x25519-ml-kem-768" on this runtime's host.
  const encap = await sdk.x25519Mlkem768Encapsulate(recipient.publicKey, unhex(input.encapsulationSeedHex));
  const wrapKey = await sdk.hkdfBytes(encap.sharedSecret, new Uint8Array(0), new TextEncoder().encode("sdn-server/keyslot.unwrap/v1"), 32);
  const contentKey = unhex("42".repeat(32));
  const sealed = await sdk.aesGcmEncrypt(wrapKey, contentKey, unhex(input.nonceHex));
  const unwrapped = await sdk.host.keyslot.unwrap({
    slotId: "recipient", algorithm: "x25519-ml-kem-768",
    ephemeralPublicKey: b64(encap.x25519EphemeralPublicKey), kemCiphertext: b64(encap.kemCiphertext),
    nonce: b64(unhex(input.nonceHex)), ciphertext: b64(new Uint8Array([...sealed.ciphertext, ...sealed.tag])),
  });
  check(hex(unb64(unwrapped.plaintext)) === hex(contentKey), "keyslot.unwrap x25519-ml-kem-768 opens a sealed content key");

  // ---- 4. pure-PQ licensing records: $LCH / $LPF / $LGR ------------------------------------------------
  const lic = { moduleId: "com.space-data-network.pqc-licensed", moduleVersion: "1.0.0", domain: "app.example.com" };
  const requesterSigningSeed = unhex(input.requesterSigningSeedHex);
  const requesterSigningPublic = await sdk.mldsa65PublicKey(requesterSigningSeed);
  const providerSigningSeed = unhex(input.providerSigningSeedHex);
  const providerSigningPublic = await sdk.mldsa65PublicKey(providerSigningSeed);
  check(requesterSigningPublic.length === 1952 && providerSigningPublic.length === 1952, "requester and provider ML-DSA-65 keys are 1952 bytes");
  const sync = (fn) => (async () => fn())();
  const request = {
    reqId: "req-pqc-1", moduleId: lic.moduleId, moduleVersion: lic.moduleVersion, requesterPeerId: "requester-peer",
    requesterXpub: "xpub-requester", requesterSigningPublicKey: requesterSigningPublic, requesterEphemeralPublicKey: recipient.publicKey,
    requesterDomain: lic.domain, requestedTimeoutMs: 300_000, requestedAtMs: 1_767_225_600_000, providerPeerId: "provider-peer",
  };
  const lchBytes = sdk.encodeLicensingChallengeRequest(request);
  const lch = sdk.decodeLicensingChallengeMessage(lchBytes);
  check(lch.messageType === "request" && lch.requesterEphemeralPublicKey.length === 1216 && hex(lch.requesterEphemeralPublicKey) === hex(recipient.publicKey),
    "$LCH request carries the 1216 B hybrid requester encryption key");
  check(lch.requesterSigningPublicKey.length === 1952 && hex(lch.requesterSigningPublicKey) === hex(requesterSigningPublic),
    "$LCH request carries the 1952 B ML-DSA-65 requester signing key");
  out.lchRequestHex = hex(lchBytes);

  // Provider's $LCH response, signed by the requester in $LPF.
  const challengeBytes = sdk.encodeTestChallengeResponse({ reqId: request.reqId, moduleId: lic.moduleId, moduleVersion: lic.moduleVersion,
    providerPeerId: request.providerPeerId, challengeNonce: unhex("5a".repeat(32)), expiresAtMs: 1_767_225_900_000n });
  check(sdk.decodeLicensingChallengeMessage(challengeBytes).messageType === "response", "$LCH challenge response decodes");
  const proofSignature = await sdk.signLicensingChallenge({ challengeBytes, signingSeed: requesterSigningSeed });
  check(proofSignature.length === 3309, "$LPF proof signature is 3309 B ML-DSA-65");
  const lpfBytes = sdk.encodeLicensingProof({
    reqId: request.reqId, moduleId: lic.moduleId, moduleVersion: lic.moduleVersion, requesterPeerId: request.requesterPeerId,
    requesterXpub: request.requesterXpub, requesterDomain: lic.domain, requestedTimeoutMs: 300_000,
    requesterEphemeralPublicKey: recipient.publicKey, challengeNonce: unhex("5a".repeat(32)), challengeExpiresAtMs: 1_767_225_900_000,
    providerPeerId: request.providerPeerId, signature: proofSignature, requesterSigningPublicKey: requesterSigningPublic, timestampMs: 1_767_225_700_000,
  });
  const lpf = sdk.decodeLicensingProofMessage(lpfBytes);
  check(lpf.signature.length === 3309 && lpf.requesterSigningPublicKey.length === 1952 && lpf.requesterEphemeralPublicKey.length === 1216,
    "$LPF round-trips 3309 B signature, 1952 B signing key, 1216 B hybrid key");
  check((await sdk.verifyLicensingProofSignature(lpf, { challengeBytes })) === lpf, "$LPF ML-DSA-65 proof verifies over the $LCH response");
  await refusedWith(sdk.verifyLicensingProofSignature(lpf, { challengeBytes: Uint8Array.from(challengeBytes, (b, i) => (i === 20 ? b ^ 1 : b)) }),
    "invalid_proof_signature", "$LPF proof over a tampered $LCH response is refused");
  out.lpfHex = hex(lpfBytes);

  // Provider wraps the 96 B hybrid content key and signs the $LGR.
  const licenseContentKey = unhex(input.contentKeySeedHex);
  check(licenseContentKey.length === 96, "licensing content key is the 96 B hybrid seed");
  const grantContext = `license-grant:${lic.moduleId}:${lic.moduleVersion}`;
  const wrapped = await sdk.wrapLicensingContentKey({
    contentKey: licenseContentKey, contentKeyId: `${lic.moduleId}:${lic.moduleVersion}`, recipientPublicKey: recipient.publicKey, context: grantContext,
    recipientKeyId: unhex("72".repeat(16)), expiresAtMs: 1_767_229_200_000, timestamp: 1_767_225_600_000,
    encapsulationSeed: unhex(input.grantEncapsulationSeedHex), nonceStart: unhex(input.nonceHex),
  });
  const grantOptions = {
    reqId: request.reqId, moduleId: lic.moduleId, moduleVersion: lic.moduleVersion, domain: lic.domain, expiresAtMs: 1_767_229_200_000n,
    header: wrapped.header, encryptedPayload: wrapped.encryptedPayload, verifierPublicKey: providerSigningPublic, providerSignature: new Uint8Array(3309),
  };
  const signedGrantBytes = await sdk.signLicensingGrant(sdk.encodeTestGrant(grantOptions), { signingSeed: providerSigningSeed });
  const grant = sdk.validateLicensingGrant(sdk.decodeLicensingGrant(signedGrantBytes), {
    reqId: request.reqId, moduleId: lic.moduleId, moduleVersion: lic.moduleVersion, expectedDomain: lic.domain, requestedTimeoutMs: 300_000 });
  check(grant.providerSignature.length === 3309 && grant.grantVerifierPublicKey.length === 1952, "$LGR carries a 3309 B ML-DSA-65 signature and 1952 B verifier key");
  check((await sdk.verifyLicensingGrantProviderSignature(grant, { requestedAtMs: 1_767_225_600_000 })) === grant, "$LGR ML-DSA-65 provider signature verifies (hd-wallet-wasm)");
  const wck = sdk.extractWrappedContentKey(grant);
  check(wck.wrappingAlgorithm === sdk.LICENSING_WRAPPED_CONTENT_KEY_SCHEME && wck.wrappingAlgorithm === "x25519-mlkem768-hkdf-sha256-aes-256-gcm-rec",
    "$LGR wrapping algorithm is x25519-mlkem768-hkdf-sha256-aes-256-gcm-rec");
  check(wck.header.keyExchange === "X25519_MLKEM768" && wck.header.symmetric === "AES_256_GCM" && wck.header.keyDerivation === "HKDF_SHA256",
    "$LGR wrapped key header X25519_MLKEM768 + AES_256_GCM + HKDF_SHA256");
  check(wck.header.ephemeralPublicKey.length === 32 && wck.header.kemCiphertext.length === 1088 && wck.header.nonceStart.length === 12 && wck.header.authTag.length === 16,
    "$LGR wrapped key header 32 B ephemeral, 1088 B KEM_CIPHERTEXT, 12 B NONCE_START, 16 B AUTH_TAG");
  const unwrappedKey = await sdk.unwrapLicensingContentKey(grant, { recipientPrivateKey: recipient.seed });
  check(hex(unwrappedKey.keyBytes) === hex(licenseContentKey) && unwrappedKey.algorithmName === "HybridX25519MlKem768Seed",
    "$LGR content key unwraps to the exact 96 B HybridX25519MlKem768Seed");
  out.lgrSignedHex = hex(signedGrantBytes);
  out.lgrWrapAadHex = hex(sdk.encRecordAad({ ...wrapped.header }));
  out.lgrWrapEphemeralHex = hex(wck.header.ephemeralPublicKey);
  out.lgrWrapKemCiphertextHex = hex(wck.header.kemCiphertext);
  out.lgrWrapTagHex = hex(wck.header.authTag);
  out.lgrWrapCiphertextHex = hex(wck.encryptedPayload);
  out.lgrWrapContext = wck.header.context;

  // Tampering and wrong keys.
  const flippedSig = Uint8Array.from(grant.providerSignature); flippedSig[100] ^= 1;
  await refusedWith(sdk.verifyLicensingGrantProviderSignature({ ...grant, providerSignature: flippedSig }), "invalid_grant_signature", "a flipped $LGR ML-DSA-65 signature byte is refused");
  const otherProvider = await sdk.mldsa65PublicKey(unhex("11".repeat(32)));
  await refusedWith(sdk.verifyLicensingGrantProviderSignature({ ...grant, grantVerifierPublicKey: otherProvider }), "invalid_grant_signature", "$LGR under another ML-DSA-65 verifier key is refused");
  await refusedWith(sdk.unwrapLicensingContentKey(grant, { recipientPrivateKey: stranger.privateKey }), "content_key_unwrap_failed", "another recipient cannot unwrap the $LGR content key");
  const tamperedHeaderGrant = sdk.decodeLicensingGrant(sdk.encodeTestGrant({ ...grantOptions, header: { ...wrapped.header, context: grantContext + "x" } }));
  await refusedWith(sdk.unwrapLicensingContentKey(tamperedHeaderGrant, { recipientPrivateKey: recipient.seed }), "content_key_unwrap_failed", "tampered $LGR wrapped-key header (AAD) is refused");

  // Classical material: refused by name.
  const edPublicKey32 = await sdk.ed25519PublicKey(edSeed);
  await refusedWith(sync(() => sdk.encodeLicensingChallengeRequest({ ...request, requesterSigningPublicKey: edPublicKey32 })),
    "classical_signature_refused", "$LCH 32 B Ed25519 requester signing key is refused");
  await refusedWith(sync(() => sdk.encodeLicensingChallengeRequest({ ...request, requesterEphemeralPublicKey: x25519Public })),
    "classical_key_exchange_refused", "$LCH 32 B X25519 requester encryption key is refused");
  await refusedWith(sync(() => sdk.decodeLicensingChallengeMessage(sdk.encodeTestChallengeRequestRaw({ ...request, requesterSigningPublicKey: edPublicKey32 }))),
    "classical_signature_refused", "decoding a $LCH request with a 32 B Ed25519 signing key is refused");
  await refusedWith(sync(() => sdk.decodeLicensingChallengeMessage(sdk.encodeTestChallengeRequestRaw({ ...request, requesterEphemeralPublicKey: x25519Public }))),
    "classical_key_exchange_refused", "decoding a $LCH request with a 32 B X25519 encryption key is refused");
  const edProofSignature = await sdk.ed25519Sign(challengeBytes, edSeed);
  check(edProofSignature.length === 64, "the Ed25519 proof signature is itself 64 bytes");
  await refusedWith(sync(() => sdk.encodeLicensingProof({ ...lpf, requesterDomain: lic.domain, signature: edProofSignature })),
    "classical_signature_refused", "$LPF 64 B Ed25519 proof signature is refused");
  await refusedWith(sync(() => sdk.encodeLicensingProof({ ...lpf, requesterDomain: lic.domain, requesterSigningPublicKey: edPublicKey32 })),
    "classical_signature_refused", "$LPF 32 B Ed25519 signing key is refused");
  await refusedWith(sync(() => sdk.encodeLicensingProof({ ...lpf, requesterDomain: lic.domain, requesterEphemeralPublicKey: x25519Public })),
    "classical_key_exchange_refused", "$LPF 32 B X25519 encryption key is refused");
  await refusedWith(sdk.verifyLicensingProofSignature({ ...lpf, signature: edProofSignature, requesterSigningPublicKey: edPublicKey32 }, { challengeBytes }),
    "classical_signature_refused", "verifying a 64 B Ed25519 $LPF proof is refused");
  // A CORRECT Ed25519 signature over the unsigned grant, as 0.14.x wrote it.
  const edGrantBytes = sdk.encodeTestGrant({ ...grantOptions, verifierPublicKey: edPublicKey32, providerSignature: new Uint8Array(64) });
  const edGrantUnsigned = sdk.encodeUnsignedLicensingGrantForProviderSignature({ ...sdk.decodeLicensingGrant(edGrantBytes), rawBytes: null, providerSignature: new Uint8Array(64) });
  const edGrantSignature = await sdk.ed25519Sign(edGrantUnsigned, edSeed);
  const edGrant = sdk.decodeLicensingGrant(sdk.encodeTestGrant({ ...grantOptions, verifierPublicKey: edPublicKey32, providerSignature: edGrantSignature }));
  await refusedWith(sdk.verifyLicensingGrantProviderSignature(edGrant), "classical_signature_refused", "a 64 B Ed25519 $LGR provider signature is refused by name");
  await refusedWith(sync(() => sdk.validateLicensingGrant(edGrant)), "classical_signature_refused", "validateLicensingGrant refuses the Ed25519 $LGR");
  await refusedWith(sync(() => sdk.validateLicensingGrant(sdk.decodeLicensingGrant(sdk.encodeTestGrant({ ...grantOptions, verifierPublicKey: edPublicKey32 })))),
    "classical_signature_refused", "validateLicensingGrant refuses a 32 B Ed25519 verifier key");
  await refusedWith(sync(() => sdk.decodeLicensingGrant(sdk.encodeTestGrant({ ...grantOptions, header: { ...wrapped.header, keyExchange: "X25519", kemCiphertext: null } }))),
    "classical_delivery_refused", "$LGR classical X25519 wrapped key is refused");
  await refusedWith(sync(() => sdk.decodeLicensingGrant(sdk.encodeTestGrant({ ...grantOptions, header: { ...wrapped.header, keyExchange: "X25519", symmetric: "AES_256_CTR", kemCiphertext: null, authTag: null } }))),
    "classical_delivery_refused", "$LGR classical X25519 + AES_256_CTR wrapped key is refused");
  await refusedWith(sync(() => sdk.decodeLicensingGrant(sdk.encodeTestGrant({ ...grantOptions, header: { ...wrapped.header, symmetric: "AES_256_CTR" } }))),
    "classical_delivery_refused", "$LGR AES_256_CTR wrapped key is refused");
  await refusedWith(sdk.wrapLicensingContentKey({ contentKey: licenseContentKey, recipientPublicKey: x25519Public, context: grantContext }),
    "classical_key_exchange_refused", "wrapping a content key to a 32 B X25519 key is refused");

  // ---- 3. Go's answers, decapsulated here -----------------------------------------------------------
  if (go) {
    const goEnc = unhex(go.senderEnc); // Go order: ML-KEM ct || X25519 eph
    const sdsOrder = new Uint8Array([...goEnc.slice(1088), ...goEnc.slice(0, 1088)]);
    out.goSenderSharedSecretHex = hex(await sdk.x25519Mlkem768Decapsulate(recipient.seed, sdsOrder));
  }
  out.checks = checks;
  return out;
}

// Test-side provider encoders ($LCH response, raw $LCH request, $LGR), self-contained so the page can
// rebuild them from the same SDS classes: makeLicensingFixtures(fb, sds) -> { encodeTestGrant, ... }.
function makeLicensingFixtures(fb, sds) {
  const { LCH, licensingChallengeMessageType, licensingChallengeRole, LGR, ENC, PLG, licensingGrantMessageType, KeyExchange, SymmetricAlgo, KDF } = sds;
  const vec = (builder, create, bytes) => (bytes && bytes.length ? create(builder, bytes) : 0);
  const optString = (builder, text) => (text ? builder.createString(text) : 0);
  return {
    encodeTestChallengeResponse(o) {
      const b = new fb.Builder(256);
      const reqId = b.createString(o.reqId), moduleId = b.createString(o.moduleId), version = optString(b, o.moduleVersion);
      const peer = b.createString(o.providerPeerId), nonce = LCH.createChallengeNonceVector(b, o.challengeNonce);
      const root = LCH.createLCH(b, licensingChallengeMessageType.Response, licensingChallengeRole.Provider, reqId, moduleId, version,
        0, 0, 0, 0, 0, 0n, 0n, nonce, o.expiresAtMs, peer, 0, 0, 0);
      LCH.finishLCHBuffer(b, root);
      return b.asUint8Array();
    },
    // A $LCH request written without the SDK's encoder checks, to prove the decoder refuses classical keys.
    encodeTestChallengeRequestRaw(o) {
      const b = new fb.Builder(512);
      const reqId = b.createString(o.reqId), moduleId = b.createString(o.moduleId), version = optString(b, o.moduleVersion);
      const requester = b.createString(o.requesterPeerId), xpub = optString(b, o.requesterXpub);
      const signing = LCH.createRequesterSigningPubkeyVector(b, o.requesterSigningPublicKey);
      const eph = LCH.createRequesterEphemeralPubkeyVector(b, o.requesterEphemeralPublicKey);
      const domain = b.createString(o.requesterDomain), provider = b.createString(o.providerPeerId);
      const root = LCH.createLCH(b, licensingChallengeMessageType.Request, licensingChallengeRole.Requester, reqId, moduleId, version,
        requester, xpub, signing, eph, domain, BigInt(o.requestedTimeoutMs), BigInt(o.requestedAtMs), 0, 0n, provider, 0, 0, 0);
      LCH.finishLCHBuffer(b, root);
      return b.asUint8Array();
    },
    encodeTestGrant(o) {
      const b = new fb.Builder(8192);
      const h = o.header;
      const keyExchange = { X25519: KeyExchange.X25519, X25519_MLKEM768: KeyExchange.X25519_MLKEM768 }[h.keyExchange];
      const symmetric = { AES_256_CTR: SymmetricAlgo.AES_256_CTR, AES_256_GCM: SymmetricAlgo.AES_256_GCM }[h.symmetric];
      const ephemeral = vec(b, ENC.createEphemeralPublicKeyVector, h.ephemeralPublicKey);
      const nonceStart = vec(b, ENC.createNonceStartVector, h.nonceStart);
      const recipientKeyId = vec(b, ENC.createRecipientKeyIdVector, h.recipientKeyId);
      const context = optString(b, h.context), rootType = optString(b, h.rootType);
      const schemaHash = vec(b, ENC.createSchemaHashVector, h.schemaHash);
      const kem = vec(b, ENC.createKemCiphertextVector, h.kemCiphertext), tag = vec(b, ENC.createAuthTagVector, h.authTag);
      const header = ENC.createENC(b, Number(h.version ?? 1), keyExchange, symmetric, KDF.HKDF_SHA256, ephemeral, nonceStart, recipientKeyId,
        context, schemaHash, rootType, BigInt(h.timestamp ?? 0), kem, tag);
      const payload = LGR.createWrappedContentKeyPayloadVector(b, o.encryptedPayload);
      const pluginId = b.createString(o.moduleId), pluginName = b.createString(o.moduleId), pVersion = b.createString(o.moduleVersion), cid = b.createString("bafy-pqc-licensed-module");
      const wasmHash = PLG.createWasmHashVector(b, new Uint8Array(32).fill(7)), keyId = b.createString(`${o.moduleId}:${o.moduleVersion}`);
      PLG.startPLG(b);
      PLG.addPluginId(b, pluginId); PLG.addName(b, pluginName); PLG.addVersion(b, pVersion); PLG.addWasmHash(b, wasmHash); PLG.addWasmSize(b, 15n);
      PLG.addWasmCid(b, cid); PLG.addEncrypted(b, true); PLG.addKeyId(b, keyId); PLG.addMaxGrantTimeoutMs(b, 300000n);
      const descriptor = PLG.endPLG(b);
      const reqId = b.createString(o.reqId), moduleId = b.createString(o.moduleId), version = b.createString(o.moduleVersion);
      const domain = b.createString(o.domain), granted = b.createString(o.domain), status = b.createString("active");
      const verifier = LGR.createGrantVerifierPubkeyVector(b, o.verifierPublicKey);
      const signature = LGR.createProviderSignatureVector(b, o.providerSignature);
      LGR.startLGR(b);
      LGR.addMessageType(b, licensingGrantMessageType.Granted);
      LGR.addRequestId(b, reqId); LGR.addModuleId(b, moduleId); LGR.addModuleVersion(b, version);
      LGR.addRequestedDomain(b, domain); LGR.addRequestedTimeoutMs(b, 300000n);
      LGR.addGrantedDomain(b, granted); LGR.addGrantedTimeoutMs(b, 300000n); LGR.addExpiresAt(b, o.expiresAtMs);
      LGR.addGrantStatus(b, status); LGR.addModuleDescriptor(b, descriptor);
      LGR.addWrappedContentKeyHeader(b, header); LGR.addWrappedContentKeyPayload(b, payload);
      LGR.addGrantVerifierPubkey(b, verifier); LGR.addProviderSignature(b, signature);
      LGR.finishLGRBuffer(b, LGR.endLGR(b));
      return b.asUint8Array();
    },
  };
}

const LICENSING_NAMES = [
  "encodeLicensingChallengeRequest", "decodeLicensingChallengeMessage", "encodeLicensingProof", "decodeLicensingProofMessage",
  "decodeLicensingGrant", "validateLicensingGrant", "verifyLicensingGrantProviderSignature", "encodeUnsignedLicensingGrantForProviderSignature",
  "extractWrappedContentKey", "signLicensingChallenge", "verifyLicensingProofSignature", "signLicensingGrant", "wrapLicensingContentKey",
  "unwrapLicensingContentKey", "LICENSING_WRAPPED_CONTENT_KEY_SCHEME",
];

const SDK_NAMES = [
  "signModuleArtifact", "verifyModuleArtifact", "createSingleFileBundle", "DOMAIN_MODULE_PUBLICATION_V1", "DOMAIN_UPDATE_MANIFEST_V1",
  "DOMAIN_UPDATE_SIGNAL_V1", "buildSignatureStatement", "signUpdateStatement", "verifyUpdateStatement", "encodePluginManifest",
  "decodePluginManifest", "encryptBytesForRecipient", "decryptProtectedBytes", "decryptBytesFromEnvelope", "extractPublicationRecordCollection",
  "appendPublicationRecordCollection", "encodePublicationRecordCollection", "encodeEncRecord", "generateX25519Mlkem768Keypair",
  "encodePublicKeyMaterial", "decodePublicKeyMaterial", "encRecordAad",
];
const CRYPTO_NAMES = [
  "sha256Bytes", "hkdfBytes", "aesGcmEncrypt", "ed25519PublicKey", "ed25519Sign", "ed25519Verify", "x25519PublicKey",
  "x25519Mlkem768KeypairFromSeed", "x25519Mlkem768Encapsulate", "x25519Mlkem768Decapsulate", "getWasmWallet", "mldsa65PublicKey",
];

function slots(input) {
  return {
    publisher: unhex(input.devSeedHex),
    recipient: unhex(input.recipientSeedHex),
  };
}

// --- Node -----------------------------------------------------------------------------------------------
async function runInNode(go) {
  const keys = slots(INPUT);
  const host = nodeSdk.createNodeHost({ capabilities: ["wallet_sign"], walletSign: { get: ({ slotId }) => keys[slotId] } });
  const sdk = { host, ...makeLicensingFixtures(flatbuffers, SDS) };
  for (const name of SDK_NAMES) sdk[name] = nodeSdk[name];
  for (const name of LICENSING_NAMES) sdk[name] = licensingSdk[name];
  for (const name of CRYPTO_NAMES) sdk[name] = wasmCrypto[name];
  for (const [name, value] of Object.entries(sdk)) assert.ok(value !== undefined, `Node SDK export ${name}`);
  return battery(sdk, INPUT, go);
}

// --- headless Chromium ----------------------------------------------------------------------------------
async function runInChromium(go) {
  const page = `
import * as bundleExports from ${JSON.stringify(path.join(root, "src/bundle/index.js"))};
import * as transportExports from ${JSON.stringify(path.join(root, "src/transport/index.js"))};
import * as manifestExports from ${JSON.stringify(path.join(root, "src/manifest/browser.js"))};
// The package's "./bundle", "./transport" and "./manifest" (browser condition) subpaths. The root "."
// browser entry is not used: it reaches flatsql's Node-only runtime (a known, separate defect).
const sdkExports = { ...bundleExports, ...transportExports, ...manifestExports };
import * as wasmCrypto from ${JSON.stringify(path.join(root, "src/utils/wasmCrypto.js"))};
import * as licensingSdk from ${JSON.stringify(path.join(root, "src/licensing/index.js"))};
import * as flatbuffers from "flatbuffers";
import * as LCHModule from "spacedatastandards.org/lib/js/LCH/main.js";
import * as LGRModule from "spacedatastandards.org/lib/js/LGR/main.js";
const makeLicensingFixtures = ${makeLicensingFixtures.toString()};
const LICENSING_NAMES = ${JSON.stringify(LICENSING_NAMES)};
import { createBrowserHost } from ${JSON.stringify(path.join(root, "src/host/browserHost.js"))};
const SDK_NAMES = ${JSON.stringify(SDK_NAMES)};
const CRYPTO_NAMES = ${JSON.stringify(CRYPTO_NAMES)};
const battery = ${battery.toString()};
window.exercise = async (input, go) => {
  const unhex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  const keys = { publisher: unhex(input.devSeedHex), recipient: unhex(input.recipientSeedHex) };
  const host = createBrowserHost({ capabilities: ["wallet_sign"], wasmWallet: await wasmCrypto.getWasmWallet(), walletSign: { get: ({ slotId }) => keys[slotId] } });
  const sdk = { host, ...makeLicensingFixtures(flatbuffers, { ...LCHModule, ...LGRModule }) };
  for (const name of SDK_NAMES) sdk[name] = sdkExports[name];
  for (const name of LICENSING_NAMES) sdk[name] = licensingSdk[name];
  for (const name of CRYPTO_NAMES) sdk[name] = wasmCrypto[name];
  const missing = Object.entries(sdk).filter(([, value]) => value === undefined).map(([name]) => name);
  if (missing.length) throw new Error("browser SDK is missing " + missing.join(", "));
  return battery(sdk, input, go);
};`;
  const bundle = await build({
    stdin: { contents: page, resolveDir: root, sourcefile: "pqc-module-sdk-browser.js" },
    bundle: true, write: false, format: "esm", platform: "browser", conditions: ["browser"],
    nodePaths: [path.join(root, "node_modules")], logLevel: "silent",
  });
  const server = http.createServer((req, res) => {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    if (req.url === "/bundle.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(bundle.outputFiles[0].contents);
    } else if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><title>module SDK PQC E2E</title><script type="module" src="/bundle.js"></script>');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: await resolveHeadlessShell(), headless: true });
    const tab = await browser.newPage();
    const pageErrors = [];
    tab.on("pageerror", (error) => pageErrors.push(error.message));
    await tab.goto(`http://127.0.0.1:${server.address().port}/`);
    await tab.waitForFunction(() => typeof window.exercise === "function", null, { timeout: 60_000 });
    const result = await tab.evaluate(([input, goAnswer]) => window.exercise(input, goAnswer), [INPUT, go]);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("; ")}`);
    const userAgent = await tab.evaluate(() => navigator.userAgent);
    return { result, userAgent };
  } finally {
    await browser?.close();
    server.close();
  }
}

// --- Go 1.26 --------------------------------------------------------------------------------------------
function hpkeExport(sharedSecret, info, exporterContext, length) {
  const kemId = 0x647a; // MLKEM768-X25519
  const suite = concat(Buffer.from("HPKE"), [kemId >> 8, kemId & 255, 0, 1, 0xff, 0xff]);
  const extract = (salt, ikm) => createHmac("sha256", salt.length ? salt : new Uint8Array(32)).update(ikm).digest();
  const expand = (prk, infoBytes, len) => {
    let t = Buffer.alloc(0);
    const out = [];
    for (let i = 1; Buffer.concat(out).length < len; i += 1) {
      t = createHmac("sha256", prk).update(Buffer.concat([t, Buffer.from(infoBytes), Buffer.from([i])])).digest();
      out.push(t);
    }
    return Buffer.concat(out).subarray(0, len);
  };
  const utf8 = (text) => Buffer.from(text, "utf8");
  const labeledExtract = (salt, label, ikm) => extract(salt, concat(utf8("HPKE-v1"), suite, utf8(label), ikm));
  const labeledExpand = (prk, label, infoBytes, len) =>
    expand(prk, concat([len >> 8, len & 255], utf8("HPKE-v1"), suite, utf8(label), infoBytes), len);
  const context = concat([0], labeledExtract(new Uint8Array(0), "psk_id_hash", new Uint8Array(0)), labeledExtract(new Uint8Array(0), "info_hash", utf8(info)));
  const secret = labeledExtract(sharedSecret, "secret", new Uint8Array(0));
  return hex(labeledExpand(labeledExpand(secret, "exp", context, 32), "sec", utf8(exporterContext), length));
}

function runGo(goBin, hybridCiphertextSdsOrder) {
  const seed = unhex(INPUT.recipientSeedHex);
  const goCt = concat(hybridCiphertextSdsOrder.slice(32), hybridCiphertextSdsOrder.slice(0, 32));
  const result = spawnSync(goBin, [], {
    input: JSON.stringify({
      mlKemSeed: hex(seed.slice(32)), x25519Private: hex(seed.slice(0, 32)), hybridCiphertext: hex(goCt),
      hpkeInfo: "space-data-module-sdk pqc e2e", exportContext: "x25519-mlkem768-hkdf-aes-256-gcm-rec",
    }),
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`Go cross-check failed: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

// --- main -----------------------------------------------------------------------------------------------
const tmp = await mkdtemp(path.join(os.tmpdir(), "sdm-pqc-e2e-"));
try {
  // The dependency under test.
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const installedWallet = JSON.parse(await readFile(path.join(root, "node_modules/hd-wallet-wasm/package.json"), "utf8")).version;
  const installedSds = JSON.parse(await readFile(path.join(root, "node_modules/spacedatastandards.org/package.json"), "utf8")).version;
  assert.equal(pkg.dependencies["hd-wallet-wasm"], "2.3.0", "package.json pins hd-wallet-wasm 2.3.0");
  assert.equal(installedWallet, "2.3.0", "hd-wallet-wasm 2.3.0 is installed");
  assert.equal(pkg.dependencies["spacedatastandards.org"], "1.320.0", "package.json pins spacedatastandards.org 1.320.0");
  assert.equal(installedSds, "1.320.0", "spacedatastandards.org 1.320.0 is installed");
  console.log(`deps: hd-wallet-wasm ${installedWallet}, spacedatastandards.org ${installedSds}, sdk ${pkg.version}`);

  // Go 1.26 helper.
  const goEnv = { ...process.env, GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOWORK: "off" };
  const goVersion = spawnSync("go", ["env", "GOVERSION"], { cwd: path.join(root, "test/pqc-go"), env: goEnv, encoding: "utf8" });
  assert.equal(goVersion.status, 0, `Go is required: ${goVersion.stderr}`);
  assert.match(goVersion.stdout.trim(), /^go1\.(2[6-9]|[3-9]\d)(\.|$)/, `Go 1.26 or newer is required, found ${goVersion.stdout.trim()}`);
  const goBin = path.join(tmp, "pqc-go-check");
  const goBuild = spawnSync("go", ["build", "-o", goBin, "."], { cwd: path.join(root, "test/pqc-go"), env: goEnv, encoding: "utf8" });
  assert.equal(goBuild.status, 0, `go build failed: ${goBuild.stderr}`);

  // Pass 1: both runtimes without Go answers, to get the SDK's own $ENC record.
  const nodeFirst = await runInNode(null);
  const sdsCt = concat(unhex(nodeFirst.encEphemeralHex), unhex(nodeFirst.encKemCiphertextHex));
  const go = runGo(goBin, sdsCt);
  assert.match(go.goVersion, /^go1\.(2[6-9]|[3-9]\d)/, `Go runtime ${go.goVersion}`);

  // Pass 2: both runtimes with Go's answers.
  const nodeResult = await runInNode(go);
  const { result: browserResult, userAgent } = await runInChromium(go);
  console.log(`PASS node battery (${nodeResult.checks.length} checks)`);
  console.log(`PASS chromium battery (${browserResult.checks.length} checks, ${userAgent.match(/HeadlessChrome\/[\d.]+/)?.[0] ?? userAgent})`);

  // JANUS parity: identical bytes and identical checks in both runtimes.
  assert.deepEqual(browserResult, nodeResult, "Node and headless Chromium disagree");
  console.log(`PASS node == chromium: ${Object.keys(nodeResult).length - 1} result fields and ${nodeResult.checks.length} named checks byte-identical (module signature sha256 ${createHash("sha256").update(nodeResult.moduleSignatureHex).digest("hex").slice(0, 16)}…, protected blob sha256 ${nodeResult.protectedBlobSha256.slice(0, 16)}…)`);

  // Go 1.26 byte-for-byte.
  const seed = unhex(INPUT.recipientSeedHex);
  const recipient = await wasmCrypto.x25519Mlkem768KeypairFromSeed(seed);
  assert.equal(go.hybridPublicKey, hex(concat(recipient.publicKey.slice(32), recipient.publicKey.slice(0, 32))),
    "SDS hybrid public key (X25519 || ML-KEM) = Go hpke.NewHybridPrivateKey(...).PublicKey().Bytes() reordered");
  const sdkSharedSecret = await wasmCrypto.x25519Mlkem768Decapsulate(seed, sdsCt);
  assert.equal(go.xwingSharedSecret, hex(sdkSharedSecret), "the SDK $ENC record's X-Wing shared secret = Go's SHA3-256 combiner");
  assert.equal(go.recipientExport, hpkeExport(sdkSharedSecret, "space-data-module-sdk pqc e2e", "x25519-mlkem768-hkdf-aes-256-gcm-rec", 32),
    "Go hpke.NewRecipient(MLKEM768X25519) over the SDK's $ENC ciphertext derives the SDK's shared secret");
  assert.ok(go.senderRecipientMatch, "Go's own sender and recipient agree");
  for (const [runtime, result] of [["node", nodeResult], ["chromium", browserResult]]) {
    assert.equal(hpkeExport(unhex(result.goSenderSharedSecretHex), "space-data-module-sdk pqc e2e", "x25519-mlkem768-hkdf-aes-256-gcm-rec", 32), go.senderExport,
      `${runtime}: decapsulating Go hpke.NewSender's encapsulation gives Go's shared secret`);
  }
  // Go's shared secret opens the SDK envelope (HKDF-SHA256 + AES-256-GCM from node:crypto, independent of the wallet).
  const aesKey = Buffer.from(hkdfSync("sha256", unhex(go.xwingSharedSecret), new Uint8Array(0), Buffer.from(nodeResult.encContext), 32));
  const decipher = createDecipheriv("aes-256-gcm", aesKey, unhex(nodeResult.encNonceHex));
  decipher.setAAD(unhex(nodeResult.encAadHex));
  decipher.setAuthTag(unhex(nodeResult.encAuthTagHex));
  const plain = Buffer.concat([decipher.update(unhex(nodeResult.ciphertextHex)), decipher.final()]);
  assert.equal(plain.toString("hex"), "0061736d0100000000050178010203", "Go's X-Wing secret + node:crypto open the SDK envelope");
  console.log(`PASS Go ${go.goVersion} crypto/hpke.MLKEM768X25519(): X-Wing shared secret byte-identical in both directions (SDK $ENC -> Go combiner + HPKE recipient; Go HPKE sender -> Node and Chromium decapsulation); node:crypto opens the SDK envelope with Go's secret`);

  // Licensing $LGR wrapped content key, byte-for-byte: Go's X-Wing combiner + node:crypto HKDF-SHA256 /
  // AES-256-GCM with the encRecordAad bytes (the rule licensing/core and client-decrypt implement) open it.
  const grantSharedSecret = await wasmCrypto.x25519Mlkem768Decapsulate(seed, concat(unhex(nodeResult.lgrWrapEphemeralHex), unhex(nodeResult.lgrWrapKemCiphertextHex)));
  const goGrant = runGo(goBin, concat(unhex(nodeResult.lgrWrapEphemeralHex), unhex(nodeResult.lgrWrapKemCiphertextHex)));
  assert.equal(goGrant.xwingSharedSecret, hex(grantSharedSecret), "the $LGR wrap's X-Wing shared secret = Go's combiner");
  const grantAesKey = Buffer.from(hkdfSync("sha256", unhex(goGrant.xwingSharedSecret), new Uint8Array(0), Buffer.from(nodeResult.lgrWrapContext), 32));
  const grantDecipher = createDecipheriv("aes-256-gcm", grantAesKey, unhex(INPUT.nonceHex));
  grantDecipher.setAAD(unhex(nodeResult.lgrWrapAadHex));
  grantDecipher.setAuthTag(unhex(nodeResult.lgrWrapTagHex));
  const kmfPlain = Buffer.concat([grantDecipher.update(unhex(nodeResult.lgrWrapCiphertextHex)), grantDecipher.final()]);
  assert.ok(kmfPlain.includes(Buffer.from(INPUT.contentKeySeedHex, "hex")), "node:crypto opens the $LGR wrapped $KMF and it carries the 96 B content key");
  console.log(`PASS licensing $LCH/$LPF/$LGR pure PQ in node and chromium; $LGR wrap opened by Go's X-Wing secret + node:crypto with encRecordAad (${nodeResult.lgrWrapAadHex.length / 2} B AAD)`);

  console.log(`\nPQC MODULE SDK E2E PASS in ${Date.now() - started} ms`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
