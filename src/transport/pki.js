import { canonicalBytes } from "../auth/canonicalize.js";
import * as flatbuffers from "flatbuffers";
import { KMF, keyMaterialAlgorithm, keyMaterialEncoding, keyMaterialRole } from "spacedatastandards.org/lib/js/KMF/main.js";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  hexToBytes,
  toUint8Array,
} from "../utils/encoding.js";
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  generateX25519Mlkem768Keypair as generateHybridKeypair,
  hkdfBytes,
  MLKEM768_CIPHERTEXT_SIZE,
  randomBytes,
  X25519_MLKEM768_PUBLIC_KEY_SIZE,
  X25519_MLKEM768_SEED_SIZE,
  X25519_MLKEM768_SHARED_SECRET_SIZE,
  X25519_MLKEM768_X25519_SIZE,
  x25519Mlkem768Decapsulate,
  x25519Mlkem768Encapsulate,
  x25519PublicKey,
} from "../utils/wasmCrypto.js";
import {
  appendPublicationRecordCollection,
  createEncryptedEnvelopePayload,
  decodeEncRecord,
  encodeEncRecord,
  encodePublicationRecordCollection,
  extractPublicationRecordCollection,
  PROTECTED_DELIVERY_SCHEME,
  REMOVED_PROTECTED_DELIVERY_SCHEMES,
} from "./records.js";

/**
 * Protected module delivery is post-quantum hybrid only
 * (DigitalArsenal/spacedatanetwork-stack#1628, zero backward compatibility):
 *
 *   X-Wing(X25519 + ML-KEM-768)  ->  HKDF-SHA256(ss, salt = "", info = context)
 *                                ->  AES-256-GCM(nonce = NONCE_START,
 *                                                aad = $ENC without AUTH_TAG)
 *
 * The $ENC 1.0.3 record carries KEY_EXCHANGE X25519_MLKEM768,
 * EPHEMERAL_PUBLIC_KEY (32 B X25519), KEM_CIPHERTEXT (1088 B ML-KEM-768),
 * SYMMETRIC AES_256_GCM, KEY_DERIVATION HKDF_SHA256 and AUTH_TAG (16 B). The
 * payload before the $REC trailer is the GCM ciphertext alone.
 *
 * A classical X25519-only envelope (KEY_EXCHANGE X25519, or the removed
 * "x25519-hkdf-aes-256-gcm[-rec]" schemes) is REFUSED by name
 * (`classical_delivery_refused`), never decrypted.
 */
export const MARKETPLACE_KEY_WRAP_ALGORITHM =
  "X25519-MLKEM768-HKDF-SHA256-AES-256-GCM-KMF";
const REMOVED_MARKETPLACE_KEY_WRAP_ALGORITHMS = Object.freeze([
  "X25519-HKDF-SHA256-AES-256-GCM-KMF",
]);
const GCM_TAG_LENGTH = 16;

export class ProtectedDeliveryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ProtectedDeliveryError";
    this.code = code;
  }
}

function refuseClassical(label, what) {
  return new ProtectedDeliveryError(
    "classical_delivery_refused",
    `${label}: ${what} is classical X25519-only; space-data-module-sdk delivers protected modules only under ${PROTECTED_DELIVERY_SCHEME} (hybrid X25519 + ML-KEM-768). Re-encrypt to the recipient's 1216-byte hybrid public key.`,
  );
}

/**
 * The AES-256-GCM additional authenticated data for an `$ENC` record: the
 * record's own `encodeEncRecord()` bytes with AUTH_TAG removed. Every delivery
 * parameter (key exchange, X25519 ephemeral key, ML-KEM ciphertext, nonce,
 * context, recipient key id, schema hash, root type, timestamp) is therefore
 * authenticated alongside the ciphertext.
 *
 * This is the ONE AAD rule for every `$ENC`-sealed payload: protected module
 * delivery (`encryptBytesForRecipient` / `decryptProtectedBytes`) and the
 * `$LGR` wrapped content key (`wrapLicensingContentKey` /
 * `unwrapLicensingContentKey`). `licensing/core` (key_server.cpp),
 * `licensing/client-decrypt` (client_decrypt.cpp) and sdn-js must build the
 * same `$ENC` FlatBuffer (same field values, AUTH_TAG absent) to agree byte
 * for byte; encodeEncRecord() is deterministic for a normalized record.
 */
export function encRecordAad(enc) {
  return encodeEncRecord({ ...enc, authTag: null });
}

function assertHybridEncRecord(label, enc) {
  if (!enc) {
    throw new ProtectedDeliveryError("missing_enc_record", `${label}: no $ENC record.`);
  }
  if (enc.keyExchange === "X25519") {
    throw refuseClassical(label, "the $ENC record's KEY_EXCHANGE (X25519)");
  }
  if (enc.keyExchange !== "X25519_MLKEM768") {
    throw new ProtectedDeliveryError(
      "unsupported_key_exchange",
      `${label}: unsupported $ENC KEY_EXCHANGE "${enc.keyExchange}"; protected modules use X25519_MLKEM768.`,
    );
  }
  if (enc.symmetric !== "AES_256_GCM") {
    throw new ProtectedDeliveryError(
      "unsupported_symmetric_algorithm",
      `${label}: unsupported $ENC SYMMETRIC "${enc.symmetric}"; only AES_256_GCM is supported.`,
    );
  }
  if (enc.keyDerivation !== "HKDF_SHA256") {
    throw new ProtectedDeliveryError(
      "unsupported_key_derivation",
      `${label}: unsupported $ENC KEY_DERIVATION "${enc.keyDerivation}"; this SDK derives with HKDF_SHA256.`,
    );
  }
  if (enc.ephemeralPublicKey?.length !== X25519_MLKEM768_X25519_SIZE) {
    throw new ProtectedDeliveryError("invalid_enc_record", `${label}: X25519 ephemeral public key must be 32 bytes.`);
  }
  if (enc.kemCiphertext?.length !== MLKEM768_CIPHERTEXT_SIZE) {
    throw new ProtectedDeliveryError("invalid_enc_record", `${label}: ML-KEM-768 ciphertext must be ${MLKEM768_CIPHERTEXT_SIZE} bytes.`);
  }
  if (enc.authTag?.length !== GCM_TAG_LENGTH) {
    throw new ProtectedDeliveryError("invalid_enc_record", `${label}: AES-256-GCM AUTH_TAG must be ${GCM_TAG_LENGTH} bytes.`);
  }
  if (enc.nonceStart?.length !== 12) {
    throw new ProtectedDeliveryError("invalid_enc_record", `${label}: NONCE_START must be 12 bytes.`);
  }
}

function normalizeKeyBytes(value) {
  if (typeof value === "string") {
    return hexToBytes(value);
  }
  return toUint8Array(value);
}

function normalizeRecipientPublicKey(label, value) {
  const publicKey = normalizeKeyBytes(value);
  if (publicKey.length === X25519_MLKEM768_X25519_SIZE) {
    throw refuseClassical(label, "the 32-byte recipient public key");
  }
  if (publicKey.length !== X25519_MLKEM768_PUBLIC_KEY_SIZE) {
    throw new ProtectedDeliveryError(
      "invalid_recipient_public_key",
      `${label}: recipient public key must be ${X25519_MLKEM768_PUBLIC_KEY_SIZE} bytes (32 B X25519 || 1184 B ML-KEM-768), got ${publicKey.length}.`,
    );
  }
  return publicKey;
}

function normalizeRecipientSeed(label, value) {
  const seed = normalizeKeyBytes(value);
  if (seed.length === X25519_MLKEM768_X25519_SIZE) {
    throw refuseClassical(label, "the 32-byte recipient private key");
  }
  if (seed.length !== X25519_MLKEM768_SEED_SIZE) {
    throw new ProtectedDeliveryError(
      "invalid_recipient_private_key",
      `${label}: recipient private key must be the ${X25519_MLKEM768_SEED_SIZE}-byte hybrid seed (X25519 sk || ML-KEM-768 d || z), got ${seed.length}.`,
    );
  }
  return seed;
}

async function deriveAesKey(sharedSecret, context) {
  return hkdfBytes(
    sharedSecret,
    new Uint8Array(0),
    new TextEncoder().encode(context),
    32,
  );
}

// The recipient's hybrid seed never has to enter this module: a caller (a
// browser session backed by hd-wallet-wasm, a host keyslot) may supply a
// `keyDecapsulation` provider that performs the X-Wing decapsulation (the
// ONLY step that needs the seed) behind its own custody boundary and resolves
// the 32-byte shared secret. HKDF and AES-GCM stay here.
async function resolveSharedSecret(
  label,
  { recipientPrivateKey, keyDecapsulation, ephemeralPublicKey, kemCiphertext, context },
) {
  if (recipientPrivateKey && keyDecapsulation) {
    throw new Error(
      `${label} accepts either recipientPrivateKey or keyDecapsulation, not both.`,
    );
  }
  if (keyDecapsulation) {
    const sharedSecret = toUint8Array(
      await keyDecapsulation({
        keyExchange: "X25519_MLKEM768",
        x25519EphemeralPublicKey: ephemeralPublicKey,
        kemCiphertext,
        context,
      }),
    );
    if (sharedSecret.length !== X25519_MLKEM768_SHARED_SECRET_SIZE) {
      throw new Error(
        `${label} keyDecapsulation provider must resolve a 32-byte shared secret.`,
      );
    }
    return sharedSecret;
  }
  if (!recipientPrivateKey) {
    throw new Error(`${label} requires recipientPrivateKey or keyDecapsulation.`);
  }
  return x25519Mlkem768Decapsulate(
    normalizeRecipientSeed(label, recipientPrivateKey),
    { x25519EphemeralPublicKey: ephemeralPublicKey, kemCiphertext },
  );
}

function normalizeOptionalBytes(value) {
  if (value === null || value === undefined) {
    return new Uint8Array(0);
  }
  if (typeof value === "string") {
    return hexToBytes(value);
  }
  return toUint8Array(value);
}

function normalizeRequiredString(value, name) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new Error(`${name} is required.`);
  }
  return normalized;
}

function normalizeArtifactBinding(artifact = {}) {
  const listingId = normalizeRequiredString(artifact.listingId, "artifact.listingId");
  const moduleId = normalizeRequiredString(artifact.moduleId, "artifact.moduleId");
  const version = normalizeRequiredString(artifact.version, "artifact.version");
  const encryptedCid = normalizeRequiredString(
    artifact.encryptedCid,
    "artifact.encryptedCid",
  );
  const providerId = normalizeRequiredString(artifact.providerId, "artifact.providerId");
  const policyId = normalizeRequiredString(artifact.policyId, "artifact.policyId");
  const keyEpoch = normalizeRequiredString(artifact.keyEpoch, "artifact.keyEpoch");
  const contentKeyId =
    String(artifact.contentKeyId ?? "").trim() ||
    `${listingId}:${moduleId}:${version}:${keyEpoch}`;
  const encryptedHash = normalizeOptionalBytes(artifact.encryptedHash);
  if (encryptedHash.length !== 32) {
    throw new Error("artifact.encryptedHash must be 32 bytes.");
  }
  const manifestHash = normalizeOptionalBytes(artifact.manifestHash);
  if (manifestHash.length !== 32) {
    throw new Error("artifact.manifestHash must be 32 bytes.");
  }
  return {
    listingId,
    moduleId,
    version,
    encryptedCid,
    encryptedHash: bytesToHex(encryptedHash),
    providerId,
    policyId,
    keyEpoch,
    manifestHash: bytesToHex(manifestHash),
    contentKeyId,
  };
}

export function createMarketplaceContentAad(artifact = {}) {
  const binding = normalizeArtifactBinding(artifact);
  return canonicalBytes({
    encryptedCid: binding.encryptedCid,
    encryptedHash: binding.encryptedHash,
    keyEpoch: binding.keyEpoch,
    listingId: binding.listingId,
    manifestHash: binding.manifestHash,
    moduleId: binding.moduleId,
    policyId: binding.policyId,
    providerId: binding.providerId,
    version: binding.version,
  });
}

function createWrapAad({ artifact, recipient, algorithm }) {
  return canonicalBytes({
    algorithm,
    contentKeyId: artifact.contentKeyId,
    encryptedCid: artifact.encryptedCid,
    expiresAtMs: Number(recipient.expiresAtMs ?? 0),
    grantId: normalizeRequiredString(recipient.grantId, "recipient.grantId"),
    keyEpoch: artifact.keyEpoch,
    providerId: artifact.providerId,
    recipientKeyId: normalizeRequiredString(
      recipient.recipientKeyId,
      "recipient.recipientKeyId",
    ),
    scope: normalizeRequiredString(recipient.scope, "recipient.scope"),
  });
}

function encodeContentKeyMaterial({ keyId, keyBytes, expiresAtMs }) {
  const builder = new flatbuffers.Builder(256);
  const keyIdOffset = builder.createString(keyId);
  const keyBytesOffset = KMF.createKeyBytesVector(builder, keyBytes);
  const root = KMF.createKMF(
    builder,
    keyIdOffset,
    keyMaterialRole.PublicationContent,
    keyMaterialAlgorithm.Aes256Gcm,
    keyMaterialEncoding.RawBytes,
    keyBytesOffset,
    1,
    BigInt(Number(expiresAtMs ?? 0)),
  );
  KMF.finishKMFBuffer(builder, root);
  return builder.asUint8Array();
}

function decodeContentKeyMaterial(bytes) {
  const payload = toUint8Array(bytes);
  const bb = new flatbuffers.ByteBuffer(payload);
  if (!KMF.bufferHasIdentifier(bb)) {
    throw new Error("Wrapped marketplace content key payload is not a KMF record.");
  }
  const kmf = KMF.getRootAsKMF(bb);
  if (kmf.ROLE() !== keyMaterialRole.PublicationContent) {
    throw new Error("Wrapped marketplace key material is not a publication content key.");
  }
  if (kmf.ALGORITHM() !== keyMaterialAlgorithm.Aes256Gcm) {
    throw new Error("Wrapped marketplace key material is not an AES-256-GCM key.");
  }
  const keyBytes = kmf.keyBytesArray();
  if (!keyBytes || keyBytes.length !== 32) {
    throw new Error("Wrapped marketplace content key must be 32 bytes.");
  }
  return new Uint8Array(keyBytes);
}

/**
 * A raw X25519 keypair. Classical key agreement for host crypto operations;
 * it is NOT a protected-module delivery key (see
 * {@link generateX25519Mlkem768Keypair}).
 */
export async function generateX25519Keypair() {
  const privateKey = await randomBytes(32);
  const publicKey = await x25519PublicKey(privateKey);
  return {
    publicKey,
    privateKey,
  };
}

/**
 * A protected-delivery recipient keypair: `privateKey` is the 96-byte hybrid
 * seed (X25519 sk || ML-KEM-768 d || z), `publicKey` the 1216-byte hybrid
 * public key (32 B X25519 || 1184 B ML-KEM-768).
 */
export async function generateX25519Mlkem768Keypair() {
  const { seed, publicKey } = await generateHybridKeypair();
  return { privateKey: seed, publicKey };
}

export async function protectMarketplaceContent({
  plaintext,
  artifact,
  recipients = [],
  contentKey = null,
  contentNonce = null,
  encapsulationSeed = null,
  wrapNonce = null,
} = {}) {
  if (!Array.isArray(recipients) || recipients.length === 0) {
    throw new Error("protectMarketplaceContent requires at least one recipient.");
  }
  const binding = normalizeArtifactBinding(artifact);
  const keyBytes = contentKey ? toUint8Array(contentKey) : await randomBytes(32);
  if (keyBytes.length !== 32) {
    throw new Error("Marketplace content keys must be 32 bytes.");
  }
  const nonce = contentNonce ? toUint8Array(contentNonce) : await randomBytes(12);
  if (nonce.length !== 12) {
    throw new Error("AES-256-GCM content encryption requires a 12-byte nonce.");
  }
  const aad = createMarketplaceContentAad(binding);
  const encrypted = await aesGcmEncrypt(
    keyBytes,
    toUint8Array(plaintext),
    nonce,
    aad,
  );
  const wrappedKeys = [];
  for (const recipient of recipients) {
    const recipientPublicKey = normalizeRecipientPublicKey(
      "protectMarketplaceContent",
      recipient.publicKey,
    );
    const wrapIv = wrapNonce ? toUint8Array(wrapNonce) : await randomBytes(12);
    if (wrapIv.length !== 12) {
      throw new Error("AES-256-GCM key wrapping requires a 12-byte nonce.");
    }
    const wrapAad = createWrapAad({
      artifact: binding,
      recipient,
      algorithm: MARKETPLACE_KEY_WRAP_ALGORITHM,
    });
    const encapsulation = await x25519Mlkem768Encapsulate(
      recipientPublicKey,
      encapsulationSeed,
    );
    const wrapContext = `marketplace-content-key:${binding.providerId}:${binding.contentKeyId}:${recipient.recipientKeyId}`;
    const wrapKey = await deriveAesKey(encapsulation.sharedSecret, wrapContext);
    const keyMaterial = encodeContentKeyMaterial({
      keyId: binding.contentKeyId,
      keyBytes,
      expiresAtMs: recipient.expiresAtMs,
    });
    const wrapped = await aesGcmEncrypt(wrapKey, keyMaterial, wrapIv, wrapAad);
    wrappedKeys.push({
      algorithm: MARKETPLACE_KEY_WRAP_ALGORITHM,
      contentKeyId: binding.contentKeyId,
      recipientPeerId: normalizeRequiredString(
        recipient.recipientPeerId,
        "recipient.recipientPeerId",
      ),
      recipientKeyId: normalizeRequiredString(
        recipient.recipientKeyId,
        "recipient.recipientKeyId",
      ),
      providerId: binding.providerId,
      encryptedCid: binding.encryptedCid,
      grantId: normalizeRequiredString(recipient.grantId, "recipient.grantId"),
      scope: normalizeRequiredString(recipient.scope, "recipient.scope"),
      expiresAtMs: Number(recipient.expiresAtMs ?? 0),
      providerEphemeralPublicKey: encapsulation.x25519EphemeralPublicKey,
      kemCiphertext: encapsulation.kemCiphertext,
      nonce: wrapIv,
      aad: wrapAad,
      ciphertext: wrapped.ciphertext,
      tag: wrapped.tag,
    });
  }
  return {
    algorithm: "AES-256-GCM",
    contentKeyId: binding.contentKeyId,
    artifact: binding,
    aad,
    encryptedPayload: {
      algorithm: "AES-256-GCM",
      nonce,
      aad,
      ciphertext: encrypted.ciphertext,
      tag: encrypted.tag,
    },
    wrappedKeys,
  };
}

export async function decryptMarketplaceContentKeyWrap({
  wrap,
  recipientPrivateKey,
  keyDecapsulation,
} = {}) {
  if (!wrap) {
    throw new Error("decryptMarketplaceContentKeyWrap requires wrap.");
  }
  if (REMOVED_MARKETPLACE_KEY_WRAP_ALGORITHMS.includes(wrap.algorithm)) {
    throw refuseClassical(
      "decryptMarketplaceContentKeyWrap",
      `the key wrap algorithm "${wrap.algorithm}"`,
    );
  }
  if (wrap.algorithm !== MARKETPLACE_KEY_WRAP_ALGORITHM) {
    throw new ProtectedDeliveryError(
      "unsupported_key_wrap_algorithm",
      `decryptMarketplaceContentKeyWrap: unsupported key wrap algorithm "${wrap.algorithm}"; expected ${MARKETPLACE_KEY_WRAP_ALGORITHM}.`,
    );
  }
  const wrapContext = `marketplace-content-key:${wrap.providerId}:${wrap.contentKeyId}:${wrap.recipientKeyId}`;
  const sharedSecret = await resolveSharedSecret(
    "decryptMarketplaceContentKeyWrap",
    {
      recipientPrivateKey,
      keyDecapsulation,
      ephemeralPublicKey: toUint8Array(wrap.providerEphemeralPublicKey),
      kemCiphertext: toUint8Array(wrap.kemCiphertext ?? []),
      context: wrapContext,
    },
  );
  const wrapKey = await deriveAesKey(sharedSecret, wrapContext);
  const keyMaterial = await aesGcmDecrypt(
    wrapKey,
    wrap.ciphertext,
    wrap.tag,
    wrap.nonce,
    wrap.aad,
  );
  return decodeContentKeyMaterial(keyMaterial);
}

/**
 * Open AES-256-GCM `ciphertext` sealed under a hybrid `$ENC` record
 * (X25519_MLKEM768 + HKDF_SHA256 + AES_256_GCM, AAD = {@link encRecordAad}).
 * Classical X25519 records are refused (`classical_delivery_refused`).
 */
export async function decryptBytesWithEncRecord({
  enc,
  ciphertext,
  recipientPrivateKey,
  keyDecapsulation,
  label = "decryptBytesWithEncRecord",
} = {}) {
  return decryptWithEncRecord(label, { enc, ciphertext, recipientPrivateKey, keyDecapsulation });
}

async function decryptWithEncRecord(label, { enc, ciphertext, recipientPrivateKey, keyDecapsulation }) {
  assertHybridEncRecord(label, enc);
  const sharedSecret = await resolveSharedSecret(label, {
    recipientPrivateKey,
    keyDecapsulation,
    ephemeralPublicKey: enc.ephemeralPublicKey,
    kemCiphertext: enc.kemCiphertext,
    context: enc.context ?? "",
  });
  const aesKey = await deriveAesKey(sharedSecret, enc.context ?? "");
  return aesGcmDecrypt(
    aesKey,
    toUint8Array(ciphertext),
    enc.authTag,
    enc.nonceStart,
    encRecordAad(enc),
  );
}

export async function decryptProtectedBytes({
  protectedBytes,
  recipientPrivateKey,
  keyDecapsulation,
} = {}) {
  const parsed = extractPublicationRecordCollection(protectedBytes);
  if (!parsed?.enc) {
    return toUint8Array(protectedBytes);
  }
  return decryptWithEncRecord("decryptProtectedBytes", {
    enc: parsed.enc,
    ciphertext: parsed.payloadBytes,
    recipientPrivateKey,
    keyDecapsulation,
  });
}

/**
 * Seal `plaintext` to a recipient's 1216-byte hybrid X25519+ML-KEM-768 public
 * key and return the bare `{ enc, ciphertext }` pair: the hybrid `$ENC` record
 * (AUTH_TAG set) and the AES-256-GCM ciphertext, AAD = {@link encRecordAad}.
 * {@link encryptBytesForRecipient} frames this pair as a `$REC` trailer; the
 * `$LGR` wrapped content key carries the same pair as
 * WRAPPED_CONTENT_KEY_HEADER / WRAPPED_CONTENT_KEY_PAYLOAD. `encapsulationSeed`
 * (64 B) and `nonceStart` (12 B) are for known-answer tests only.
 */
export async function encryptBytesToEncRecord({
  plaintext,
  recipientPublicKey,
  context = "space-data-module-sdk/package",
  recipientKeyId = null,
  schemaHash = null,
  rootType = null,
  encapsulationSeed = null,
  nonceStart = null,
  timestamp = null,
  label = "encryptBytesToEncRecord",
} = {}) {
  if (!recipientPublicKey) {
    throw new Error(`${label} requires recipientPublicKey.`);
  }
  const publicKey = normalizeRecipientPublicKey(label, recipientPublicKey);
  const nonce = nonceStart ? toUint8Array(nonceStart) : await randomBytes(12);
  if (nonce.length !== 12) {
    throw new Error(`${label} nonceStart must be 12 bytes.`);
  }
  const encapsulation = await x25519Mlkem768Encapsulate(publicKey, encapsulationSeed);
  const aesKey = await deriveAesKey(encapsulation.sharedSecret, context);
  const enc = {
    version: 1,
    keyExchange: "X25519_MLKEM768",
    symmetric: "AES_256_GCM",
    keyDerivation: "HKDF_SHA256",
    ephemeralPublicKey: encapsulation.x25519EphemeralPublicKey,
    kemCiphertext: encapsulation.kemCiphertext,
    nonceStart: nonce,
    recipientKeyId,
    context,
    schemaHash,
    rootType,
    timestamp: timestamp ?? Date.now(),
    authTag: null,
  };
  const { ciphertext, tag } = await aesGcmEncrypt(
    aesKey,
    toUint8Array(plaintext),
    nonce,
    encRecordAad(enc),
  );
  enc.authTag = toUint8Array(tag);
  return { enc, ciphertext: toUint8Array(ciphertext) };
}

/**
 * Encrypt bytes to a recipient's 1216-byte hybrid X25519+ML-KEM-768 public
 * key under {@link PROTECTED_DELIVERY_SCHEME}. `encapsulationSeed` (64 B) and
 * `nonceStart` (12 B) make the output deterministic, for known-answer tests
 * only; production leaves them unset.
 */
export async function encryptBytesForRecipient({
  plaintext,
  recipientPublicKey,
  context = "space-data-module-sdk/package",
  recipientKeyId = null,
  schemaHash = null,
  rootType = null,
  encapsulationSeed = null,
  nonceStart = null,
  timestamp = null,
} = {}) {
  const { enc, ciphertext } = await encryptBytesToEncRecord({
    plaintext,
    recipientPublicKey,
    context,
    recipientKeyId,
    schemaHash,
    rootType,
    encapsulationSeed,
    nonceStart,
    timestamp,
    label: "encryptBytesForRecipient",
  });
  const payloadBytes = ciphertext;
  const recordCollectionBytes = encodePublicationRecordCollection({ enc });
  const protectedBlobBytes = appendPublicationRecordCollection(
    payloadBytes,
    recordCollectionBytes,
  );
  return createEncryptedEnvelopePayload({
    protectedBlobBytes,
    parsedProtectedBlob: {
      payloadBytes,
      recordCollectionBytes,
      enc,
      pnm: null,
    },
    enc,
    context,
    scheme: PROTECTED_DELIVERY_SCHEME,
  });
}

export async function decryptBytesFromEnvelope({
  envelope,
  recipientPrivateKey,
  keyDecapsulation,
} = {}) {
  if (!envelope || (!recipientPrivateKey && !keyDecapsulation)) {
    throw new Error(
      "decryptBytesFromEnvelope requires envelope and recipientPrivateKey (or keyDecapsulation).",
    );
  }
  const scheme = String(envelope.scheme ?? "").trim();
  if (REMOVED_PROTECTED_DELIVERY_SCHEMES.includes(scheme)) {
    throw refuseClassical("decryptBytesFromEnvelope", `the envelope scheme "${scheme}"`);
  }
  if (scheme !== PROTECTED_DELIVERY_SCHEME) {
    throw new ProtectedDeliveryError(
      "unsupported_delivery_scheme",
      `decryptBytesFromEnvelope: unsupported envelope scheme "${scheme}"; expected ${PROTECTED_DELIVERY_SCHEME}.`,
    );
  }
  if (envelope.protectedBlobBase64) {
    return decryptProtectedBytes({
      protectedBytes: base64ToBytes(envelope.protectedBlobBase64),
      recipientPrivateKey,
      keyDecapsulation,
    });
  }
  if (envelope.ciphertextBase64 && envelope.encRecordBase64) {
    return decryptWithEncRecord("decryptBytesFromEnvelope", {
      enc: decodeEncRecord(base64ToBytes(envelope.encRecordBase64)),
      ciphertext: base64ToBytes(envelope.ciphertextBase64),
      recipientPrivateKey,
      keyDecapsulation,
    });
  }
  throw new ProtectedDeliveryError(
    "invalid_envelope",
    "decryptBytesFromEnvelope: the envelope carries neither protectedBlobBase64 nor ciphertextBase64 + encRecordBase64.",
  );
}

export async function encryptJsonForRecipient(options = {}) {
  return encryptBytesForRecipient({
    ...options,
    plaintext: canonicalBytes(options.payload ?? {}),
  });
}

export async function decryptJsonFromEnvelope(options = {}) {
  const bytes = await decryptBytesFromEnvelope(options);
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function decryptPublicationRecordCollection({
  protectedBytes,
  recipientPrivateKey,
  keyDecapsulation,
} = {}) {
  const parsed = extractPublicationRecordCollection(protectedBytes);
  if (!parsed) {
    return {
      payloadBytes: toUint8Array(protectedBytes),
      decryptedBytes: toUint8Array(protectedBytes),
      publication: null,
    };
  }
  const decryptedBytes = parsed.enc
    ? await decryptProtectedBytes({ protectedBytes, recipientPrivateKey, keyDecapsulation })
    : parsed.payloadBytes;
  return {
    payloadBytes: parsed.payloadBytes,
    decryptedBytes,
    publication: parsed,
  };
}

// ---- $KMF 1.82.3 public key material -------------------------------------

const PUBLIC_KEY_MATERIAL = Object.freeze({
  "x25519-ml-kem-768": {
    algorithm: keyMaterialAlgorithm.HybridX25519MlKem768Public,
    encoding: keyMaterialEncoding.HybridPublic,
    role: keyMaterialRole.DecryptKey,
    size: X25519_MLKEM768_PUBLIC_KEY_SIZE,
  },
  "ml-dsa-65": {
    algorithm: keyMaterialAlgorithm.MlDsa65Public,
    encoding: keyMaterialEncoding.MlDsaPublic,
    role: keyMaterialRole.VerificationKey,
    size: 1952,
  },
});

/**
 * Encode a public key as a $KMF 1.82.3 record: a protected-delivery recipient
 * key (`kind: "x25519-ml-kem-768"`, HybridX25519MlKem768Public / HybridPublic,
 * 1216 B) or a module signer key (`kind: "ml-dsa-65"`, MlDsa65Public /
 * MlDsaPublic, 1952 B).
 */
export function encodePublicKeyMaterial({ kind, keyId = "", publicKey, expiresAtMs = 0 } = {}) {
  const spec = PUBLIC_KEY_MATERIAL[kind];
  if (!spec) {
    throw new Error(`encodePublicKeyMaterial: unsupported kind "${kind}".`);
  }
  const keyBytes = normalizeKeyBytes(publicKey);
  if (keyBytes.length !== spec.size) {
    throw new Error(`encodePublicKeyMaterial: a ${kind} public key is ${spec.size} bytes, got ${keyBytes.length}.`);
  }
  const builder = new flatbuffers.Builder(keyBytes.length + 128);
  const keyIdOffset = builder.createString(String(keyId ?? ""));
  const keyBytesOffset = KMF.createKeyBytesVector(builder, keyBytes);
  const root = KMF.createKMF(
    builder,
    keyIdOffset,
    spec.role,
    spec.algorithm,
    spec.encoding,
    keyBytesOffset,
    1,
    BigInt(Number(expiresAtMs ?? 0)),
  );
  KMF.finishKMFBuffer(builder, root);
  return builder.asUint8Array();
}

/** Decode a $KMF public key record written by {@link encodePublicKeyMaterial}. */
export function decodePublicKeyMaterial(bytes) {
  const bb = new flatbuffers.ByteBuffer(toUint8Array(bytes));
  if (!KMF.bufferHasIdentifier(bb)) {
    throw new Error("decodePublicKeyMaterial: not a $KMF record.");
  }
  const kmf = KMF.getRootAsKMF(bb);
  const kind = Object.keys(PUBLIC_KEY_MATERIAL).find(
    (name) =>
      PUBLIC_KEY_MATERIAL[name].algorithm === kmf.ALGORITHM() &&
      PUBLIC_KEY_MATERIAL[name].encoding === kmf.ENCODING(),
  );
  if (!kind) {
    if (kmf.ALGORITHM() === keyMaterialAlgorithm.X25519Public) {
      throw refuseClassical("decodePublicKeyMaterial", "the $KMF X25519Public key");
    }
    throw new Error(`decodePublicKeyMaterial: unsupported $KMF algorithm ${kmf.ALGORITHM()} / encoding ${kmf.ENCODING()}.`);
  }
  const publicKey = new Uint8Array(kmf.keyBytesArray() ?? []);
  if (publicKey.length !== PUBLIC_KEY_MATERIAL[kind].size) {
    throw new Error(`decodePublicKeyMaterial: ${kind} key is ${publicKey.length} bytes.`);
  }
  return {
    kind,
    keyId: kmf.KEY_ID() ?? "",
    publicKey,
    expiresAtMs: Number(kmf.EXPIRES_AT()),
  };
}
