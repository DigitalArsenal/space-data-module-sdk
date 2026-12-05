import test from "node:test";
import assert from "node:assert/strict";

import {
  decodePublicKeyMaterial,
  decryptBytesFromEnvelope,
  decryptProtectedBytes,
  encodePublicKeyMaterial,
  encryptBytesForRecipient,
  generateX25519Keypair,
  generateX25519Mlkem768Keypair,
} from "../src/transport/pki.js";
import {
  appendPublicationRecordCollection,
  encodePublicationRecordCollection,
  extractPublicationRecordCollection,
  PROTECTED_DELIVERY_SCHEME,
} from "../src/transport/records.js";
import { base64ToBytes } from "../src/utils/encoding.js";
import {
  aesGcmEncrypt,
  hkdfBytes,
  x25519Mlkem768Decapsulate,
  x25519SharedSecret,
} from "../src/utils/wasmCrypto.js";

const PLAINTEXT = new TextEncoder().encode(
  "authenticated module delivery payload",
);

async function createEncryptedFixture() {
  const recipient = await generateX25519Mlkem768Keypair();
  const envelope = await encryptBytesForRecipient({
    plaintext: PLAINTEXT,
    recipientPublicKey: recipient.publicKey,
    context: "space-data-module-sdk/package",
    schemaHash: new Uint8Array(32).fill(3),
    rootType: "WASM",
  });
  return { recipient, envelope };
}

const isClassicalRefusal = (error) => error?.code === "classical_delivery_refused";

test("ENC delivery emits hybrid X25519+ML-KEM-768 AES-256-GCM records and round-trips", async () => {
  const { recipient, envelope } = await createEncryptedFixture();
  assert.equal(recipient.publicKey.length, 1216);
  assert.equal(recipient.privateKey.length, 96);

  assert.equal(envelope.scheme, PROTECTED_DELIVERY_SCHEME);
  assert.equal(envelope.scheme, "x25519-mlkem768-hkdf-aes-256-gcm-rec");
  assert.ok(envelope.encRecordBase64);

  const protectedBytes = base64ToBytes(envelope.protectedBlobBase64);
  const parsed = extractPublicationRecordCollection(protectedBytes);
  assert.ok(parsed?.enc);
  assert.equal(parsed.enc.symmetric, "AES_256_GCM");
  assert.equal(parsed.enc.keyExchange, "X25519_MLKEM768");
  assert.equal(parsed.enc.keyDerivation, "HKDF_SHA256");
  assert.equal(parsed.enc.nonceStart.length, 12);
  assert.equal(parsed.enc.ephemeralPublicKey.length, 32);
  assert.equal(parsed.enc.kemCiphertext.length, 1088);
  assert.equal(parsed.enc.authTag.length, 16);
  // The GCM tag travels in $ENC AUTH_TAG: the payload is the ciphertext alone.
  assert.equal(parsed.payloadBytes.length, PLAINTEXT.length);

  const viaBlob = await decryptProtectedBytes({
    protectedBytes,
    recipientPrivateKey: recipient.privateKey,
  });
  assert.deepEqual(Array.from(viaBlob), Array.from(PLAINTEXT));

  const viaEnvelope = await decryptBytesFromEnvelope({
    envelope: {
      scheme: envelope.scheme,
      ciphertextBase64: envelope.ciphertextBase64,
      encRecordBase64: envelope.encRecordBase64,
      context: envelope.context,
    },
    recipientPrivateKey: recipient.privateKey,
  });
  assert.deepEqual(Array.from(viaEnvelope), Array.from(PLAINTEXT));
});

test("deterministic encapsulation and nonce give byte-identical envelopes", async () => {
  const recipient = await generateX25519Mlkem768Keypair();
  const options = {
    plaintext: PLAINTEXT,
    recipientPublicKey: recipient.publicKey,
    encapsulationSeed: new Uint8Array(64).fill(7),
    nonceStart: new Uint8Array(12).fill(9),
    timestamp: 1_700_000_000_000,
  };
  const a = await encryptBytesForRecipient(options);
  const b = await encryptBytesForRecipient(options);
  assert.equal(a.protectedBlobBase64, b.protectedBlobBase64);
});

test("decryptProtectedBytes accepts a keyDecapsulation provider instead of the hybrid seed", async () => {
  const { recipient, envelope } = await createEncryptedFixture();
  const protectedBytes = base64ToBytes(envelope.protectedBlobBase64);

  const seen = [];
  // Simulates a wallet: the seed (recipient.privateKey) never crosses into
  // pki.js — only the resolved X-Wing shared secret does.
  const keyDecapsulation = async (request) => {
    seen.push(request);
    return x25519Mlkem768Decapsulate(recipient.privateKey, request);
  };

  const viaProvider = await decryptProtectedBytes({
    protectedBytes,
    keyDecapsulation,
  });
  assert.deepEqual(Array.from(viaProvider), Array.from(PLAINTEXT));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].keyExchange, "X25519_MLKEM768");
  assert.equal(seen[0].x25519EphemeralPublicKey.length, 32);
  assert.equal(seen[0].kemCiphertext.length, 1088);
  assert.equal(seen[0].context, "space-data-module-sdk/package");
});

test("decryptProtectedBytes refuses recipientPrivateKey and keyDecapsulation together", async () => {
  const { recipient, envelope } = await createEncryptedFixture();
  await assert.rejects(
    decryptProtectedBytes({
      protectedBytes: base64ToBytes(envelope.protectedBlobBase64),
      recipientPrivateKey: recipient.privateKey,
      keyDecapsulation: async () => new Uint8Array(32),
    }),
    /accepts either recipientPrivateKey or keyDecapsulation, not both/,
  );
});

test("decryptProtectedBytes rejects a keyDecapsulation provider that resolves the wrong length", async () => {
  const { envelope } = await createEncryptedFixture();
  await assert.rejects(
    decryptProtectedBytes({
      protectedBytes: base64ToBytes(envelope.protectedBlobBase64),
      keyDecapsulation: async () => new Uint8Array(16),
    }),
    /must resolve a 32-byte shared secret/,
  );
});

test("tampered ENC ciphertext fails authentication", async () => {
  const { recipient, envelope } = await createEncryptedFixture();
  const tampered = new Uint8Array(base64ToBytes(envelope.protectedBlobBase64));
  tampered[0] ^= 0x01;
  await assert.rejects(
    decryptProtectedBytes({ protectedBytes: tampered, recipientPrivateKey: recipient.privateKey }),
  );
});

test("tampered ENC auth tag, KEM ciphertext or metadata fails authentication", async () => {
  const { recipient, envelope } = await createEncryptedFixture();
  const parsed = extractPublicationRecordCollection(base64ToBytes(envelope.protectedBlobBase64));
  assert.ok(parsed?.enc);
  const flip = (bytes, index) => {
    const out = new Uint8Array(bytes);
    out[index] ^= 0x80;
    return out;
  };
  for (const enc of [
    { ...parsed.enc, authTag: flip(parsed.enc.authTag, 15) },
    { ...parsed.enc, kemCiphertext: flip(parsed.enc.kemCiphertext, 100) },
    { ...parsed.enc, ephemeralPublicKey: flip(parsed.enc.ephemeralPublicKey, 3) },
    // The schema hash does not enter key derivation: only the GCM AAD binds it.
    { ...parsed.enc, schemaHash: new Uint8Array(32).fill(0x42) },
  ]) {
    const forged = appendPublicationRecordCollection(
      parsed.payloadBytes,
      encodePublicationRecordCollection({ enc }),
    );
    await assert.rejects(
      decryptProtectedBytes({ protectedBytes: forged, recipientPrivateKey: recipient.privateKey }),
    );
  }
});

test("ENC records claiming AES_256_CTR are rejected", async () => {
  const { recipient, envelope } = await createEncryptedFixture();
  const parsed = extractPublicationRecordCollection(base64ToBytes(envelope.protectedBlobBase64));
  const ctrBlob = appendPublicationRecordCollection(
    parsed.payloadBytes,
    encodePublicationRecordCollection({ enc: { ...parsed.enc, symmetric: "AES_256_CTR" } }),
  );
  await assert.rejects(
    decryptProtectedBytes({ protectedBytes: ctrBlob, recipientPrivateKey: recipient.privateKey }),
    /only AES_256_GCM/,
  );
});

test("classical X25519-only delivery is refused by name: keys, envelopes and $ENC records", async () => {
  const classical = await generateX25519Keypair();
  await assert.rejects(
    encryptBytesForRecipient({ plaintext: PLAINTEXT, recipientPublicKey: classical.publicKey }),
    isClassicalRefusal,
  );

  // A classical $ENC record, built the way 0.13.x wrote it.
  const sender = await generateX25519Keypair();
  const nonceStart = new Uint8Array(12).fill(1);
  const shared = await x25519SharedSecret(sender.privateKey, classical.publicKey);
  const key = await hkdfBytes(shared, new Uint8Array(0), new TextEncoder().encode("ctx"), 32);
  const { ciphertext, tag } = await aesGcmEncrypt(key, PLAINTEXT, nonceStart);
  const enc = {
    keyExchange: "X25519",
    symmetric: "AES_256_GCM",
    keyDerivation: "HKDF_SHA256",
    ephemeralPublicKey: sender.publicKey,
    nonceStart,
    context: "ctx",
  };
  const payload = new Uint8Array([...ciphertext, ...tag]);
  const blob = appendPublicationRecordCollection(payload, encodePublicationRecordCollection({ enc }));
  const hybrid = await generateX25519Mlkem768Keypair();
  await assert.rejects(
    decryptProtectedBytes({ protectedBytes: blob, recipientPrivateKey: hybrid.privateKey }),
    isClassicalRefusal,
  );
  // A 32-byte X25519 private key is refused before any decryption.
  const { envelope } = await createEncryptedFixture();
  await assert.rejects(
    decryptProtectedBytes({
      protectedBytes: base64ToBytes(envelope.protectedBlobBase64),
      recipientPrivateKey: classical.privateKey,
    }),
    isClassicalRefusal,
  );
  // The removed envelope schemes are refused by name.
  for (const scheme of ["x25519-hkdf-aes-256-gcm-rec", "x25519-hkdf-aes-256-gcm"]) {
    await assert.rejects(
      decryptBytesFromEnvelope({ envelope: { ...envelope, scheme }, recipientPrivateKey: hybrid.privateKey }),
      isClassicalRefusal,
    );
  }
});

test("$KMF 1.82.3 carries hybrid recipient keys and ML-DSA-65 signer keys; X25519Public is refused", async () => {
  const recipient = await generateX25519Mlkem768Keypair();
  const encoded = encodePublicKeyMaterial({
    kind: "x25519-ml-kem-768",
    keyId: "recipient-1",
    publicKey: recipient.publicKey,
  });
  const decoded = decodePublicKeyMaterial(encoded);
  assert.equal(decoded.kind, "x25519-ml-kem-768");
  assert.equal(decoded.keyId, "recipient-1");
  assert.deepEqual(decoded.publicKey, recipient.publicKey);
  const signer = decodePublicKeyMaterial(
    encodePublicKeyMaterial({ kind: "ml-dsa-65", publicKey: new Uint8Array(1952).fill(5) }),
  );
  assert.equal(signer.kind, "ml-dsa-65");
  assert.throws(() => encodePublicKeyMaterial({ kind: "x25519", publicKey: new Uint8Array(32) }));
});
