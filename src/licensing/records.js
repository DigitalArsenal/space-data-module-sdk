import * as flatbuffers from "flatbuffers";

import {
  LCH,
  licensingChallengeMessageType,
  licensingChallengeRole,
} from "spacedatastandards.org/lib/js/LCH/main.js";
import { KMF, keyMaterialAlgorithm, keyMaterialEncoding, keyMaterialRole } from "spacedatastandards.org/lib/js/KMF/main.js";
import {
  ENC,
  KDF,
  KeyExchange,
  LGR,
  PLG,
  SymmetricAlgo,
  licensingGrantMessageType,
} from "spacedatastandards.org/lib/js/LGR/main.js";
import { LPF, licensingProofMessageType } from "spacedatastandards.org/lib/js/LPF/main.js";

import { decryptBytesWithEncRecord, encryptBytesToEncRecord } from "../transport/pki.js";
import { mldsa65Sign, mldsa65Verify } from "../utils/wasmCrypto.js";

/**
 * Licensing records are post-quantum only
 * (DigitalArsenal/spacedatanetwork-stack#1652, zero backward compatibility):
 *
 *   - requester encryption key ($LCH / $LPF REQUESTER_EPHEMERAL_PUBKEY):
 *     1216 B hybrid X25519 (32) || ML-KEM-768 (1184) public key;
 *   - requester signing key ($LCH REQUESTER_SIGNING_PUBKEY, $LPF SIGNING_PUBKEY)
 *     and provider grant verifier key ($LGR GRANT_VERIFIER_PUBKEY): 1952 B
 *     ML-DSA-65 (FIPS 204) verification key;
 *   - proof signature ($LPF SIGNATURE, over the provider's $LCH response bytes)
 *     and provider grant signature ($LGR PROVIDER_SIGNATURE, over the $LGR with
 *     the signature vector zeroed): 3309 B pure ML-DSA-65, empty context;
 *   - wrapped content key ($LGR WRAPPED_CONTENT_KEY_HEADER / _PAYLOAD): $ENC
 *     KEY_EXCHANGE X25519_MLKEM768, KEY_DERIVATION HKDF_SHA256, SYMMETRIC
 *     AES_256_GCM, 32 B X25519 ephemeral key, 1088 B KEM_CIPHERTEXT, 12 B
 *     NONCE_START, 16 B AUTH_TAG; AAD = encRecordAad(header) (transport/pki.js).
 *     The payload is the GCM ciphertext of a $KMF frame carrying the 96 B
 *     HybridX25519MlKem768Seed content key.
 *
 * Classical 32 B Ed25519/X25519 keys, 64 B Ed25519 signatures and X25519 /
 * AES_256_CTR wrapped keys are refused by name, never accepted.
 */
export const LICENSING_SIGNING_PUBLIC_KEY_LENGTH = 1952;
export const LICENSING_SIGNATURE_LENGTH = 3309;
export const LICENSING_ENCRYPTION_PUBLIC_KEY_LENGTH = 1216;
export const LICENSING_CONTENT_KEY_LENGTH = 96;
export const LICENSING_WRAPPED_CONTENT_KEY_SCHEME =
  "x25519-mlkem768-hkdf-sha256-aes-256-gcm-rec";
const PROVIDER_SIGNATURE_LENGTH = LICENSING_SIGNATURE_LENGTH;
const CLASSICAL_KEY_LENGTH = 32;
const CLASSICAL_SIGNATURE_LENGTH = 64;
const X25519_EPHEMERAL_KEY_LENGTH = 32;
const MLKEM768_CIPHERTEXT_LENGTH = 1088;
const GCM_NONCE_LENGTH = 12;
const GCM_TAG_LENGTH = 16;

export class LicensingProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LicensingProtocolError";
    this.code = code;
  }
}

function assertSigningPublicKey(bytes, label) {
  if (bytes.length === CLASSICAL_KEY_LENGTH) {
    throw new LicensingProtocolError(
      "classical_signature_refused",
      `${label} is a 32-byte classical Ed25519 key; licensing requires a ${LICENSING_SIGNING_PUBLIC_KEY_LENGTH}-byte ML-DSA-65 verification key.`,
    );
  }
  if (bytes.length !== LICENSING_SIGNING_PUBLIC_KEY_LENGTH) {
    throw new LicensingProtocolError(
      "invalid_signing_public_key",
      `${label} must be ${LICENSING_SIGNING_PUBLIC_KEY_LENGTH} bytes (ML-DSA-65), got ${bytes.length}.`,
    );
  }
  return bytes;
}

function assertSignature(bytes, label) {
  if (bytes.length === CLASSICAL_SIGNATURE_LENGTH) {
    throw new LicensingProtocolError(
      "classical_signature_refused",
      `${label} is a 64-byte classical Ed25519 signature; licensing requires a ${LICENSING_SIGNATURE_LENGTH}-byte pure ML-DSA-65 signature.`,
    );
  }
  if (bytes.length !== LICENSING_SIGNATURE_LENGTH) {
    throw new LicensingProtocolError(
      "invalid_signature",
      `${label} must be ${LICENSING_SIGNATURE_LENGTH} bytes (ML-DSA-65), got ${bytes.length}.`,
    );
  }
  return bytes;
}

function assertEncryptionPublicKey(bytes, label) {
  if (bytes.length === CLASSICAL_KEY_LENGTH) {
    throw new LicensingProtocolError(
      "classical_key_exchange_refused",
      `${label} is a 32-byte classical X25519 key; licensing requires the ${LICENSING_ENCRYPTION_PUBLIC_KEY_LENGTH}-byte hybrid X25519 || ML-KEM-768 public key.`,
    );
  }
  if (bytes.length !== LICENSING_ENCRYPTION_PUBLIC_KEY_LENGTH) {
    throw new LicensingProtocolError(
      "invalid_encryption_public_key",
      `${label} must be ${LICENSING_ENCRYPTION_PUBLIC_KEY_LENGTH} bytes (32 B X25519 || 1184 B ML-KEM-768), got ${bytes.length}.`,
    );
  }
  return bytes;
}

export function encodeLicensingChallengeRequest(options) {
  const builder = new flatbuffers.Builder(512);
  const reqIdOffset = builder.createString(
    normalizeRequiredString(options.reqId, "reqId"),
  );
  const moduleIdOffset = builder.createString(
    normalizeRequiredString(options.moduleId, "moduleId"),
  );
  const moduleVersionOffset = createOptionalString(builder, options.moduleVersion);
  const requesterPeerIdOffset = builder.createString(
    normalizeRequiredString(options.requesterPeerId, "requesterPeerId"),
  );
  const requesterXpubOffset = createOptionalString(builder, options.requesterXpub);
  const requesterSigningPubkeyOffset = LCH.createRequesterSigningPubkeyVector(
    builder,
    assertSigningPublicKey(
      cloneRequiredBytes(options.requesterSigningPublicKey, "requesterSigningPublicKey"),
      "requesterSigningPublicKey",
    ),
  );
  const requesterEphemeralPubkeyOffset = LCH.createRequesterEphemeralPubkeyVector(
    builder,
    assertEncryptionPublicKey(
      cloneRequiredBytes(options.requesterEphemeralPublicKey, "requesterEphemeralPublicKey"),
      "requesterEphemeralPublicKey",
    ),
  );
  const requesterDomainOffset = builder.createString(
    normalizeRequiredString(options.requesterDomain, "requesterDomain"),
  );
  const providerPeerIdOffset = builder.createString(
    normalizeRequiredString(options.providerPeerId, "providerPeerId"),
  );
  // The requester's $EPM, re-sent per grant: an allowlisted module needs it to
  // bind the requester's xpub to the signing key it is about to prove.
  const requesterEpmOffset =
    options.requesterEpm == null
      ? 0
      : LCH.createRequesterEpmVector(
          builder,
          cloneRequiredBytes(options.requesterEpm, "requesterEpm"),
        );
  const root = LCH.createLCH(
    builder,
    licensingChallengeMessageType.Request,
    licensingChallengeRole.Requester,
    reqIdOffset,
    moduleIdOffset,
    moduleVersionOffset,
    requesterPeerIdOffset,
    requesterXpubOffset,
    requesterSigningPubkeyOffset,
    requesterEphemeralPubkeyOffset,
    requesterDomainOffset,
    BigInt(normalizePositiveInteger(options.requestedTimeoutMs, "requestedTimeoutMs")),
    BigInt(normalizeInteger(options.requestedAtMs, "requestedAtMs")),
    0,
    0n,
    providerPeerIdOffset,
    0,
    0,
    requesterEpmOffset,
  );
  LCH.finishLCHBuffer(builder, root);
  return builder.asUint8Array();
}

export function decodeLicensingChallengeMessage(bytes) {
  const payload = toUint8Array(bytes, "challenge bytes");
  const bb = new flatbuffers.ByteBuffer(payload);
  if (!LCH.bufferHasIdentifier(bb)) {
    throw new LicensingProtocolError(
      "invalid_response",
      "invalid licensing challenge identifier",
    );
  }

  const message = LCH.getRootAsLCH(bb);
  const reqId = message.REQUEST_ID();
  const moduleId = message.MODULE_ID();
  if (!reqId || !moduleId) {
    throw new LicensingProtocolError(
      "invalid_response",
      "challenge message is missing required identifiers",
    );
  }

  const messageType = challengeMessageTypeName(message.MESSAGE_TYPE());
  const role = challengeRoleName(message.ROLE());

  if (message.MESSAGE_TYPE() === licensingChallengeMessageType.Error) {
    return {
      messageType,
      role,
      reqId,
      moduleId,
      moduleVersion: trimOptional(message.MODULE_VERSION()),
      errorCode: normalizeProtocolCode(message.ERROR_CODE(), "challenge_rejected"),
      errorMessage: trimOptional(message.ERROR_MESSAGE()),
      rawBytes: cloneBytes(payload),
    };
  }

  const decoded = {
    messageType,
    role,
    reqId,
    moduleId,
    moduleVersion: trimOptional(message.MODULE_VERSION()),
    requesterPeerId: trimOptional(message.REQUESTER_PEER_ID()),
    requesterXpub: trimOptional(message.REQUESTER_XPUB()),
    requesterSigningPublicKey: cloneOptionalBytes(
      message.requesterSigningPubkeyArray(),
    ),
    requesterEphemeralPublicKey: cloneOptionalBytes(
      message.requesterEphemeralPubkeyArray(),
    ),
    requestedDomain: trimOptional(message.REQUESTED_DOMAIN()),
    requestedTimeoutMs: numberFromUint64(
      message.REQUESTED_TIMEOUT_MS(),
      "challenge.REQUESTED_TIMEOUT_MS",
    ),
    requestedAtMs: numberFromUint64(
      message.REQUESTED_AT(),
      "challenge.REQUESTED_AT",
    ),
    challengeNonce: cloneOptionalBytes(message.challengeNonceArray()),
    expiresAtMs: numberFromUint64(message.EXPIRES_AT(), "challenge.EXPIRES_AT"),
    providerPeerId: trimOptional(message.PROVIDER_PEER_ID()),
    errorCode: trimOptional(message.ERROR_CODE()),
    errorMessage: trimOptional(message.ERROR_MESSAGE()),
    rawBytes: cloneBytes(payload),
  };

  if (
    message.MESSAGE_TYPE() === licensingChallengeMessageType.Request ||
    decoded.requesterSigningPublicKey.length > 0
  ) {
    assertSigningPublicKey(
      decoded.requesterSigningPublicKey,
      "challenge REQUESTER_SIGNING_PUBKEY",
    );
  }
  if (
    message.MESSAGE_TYPE() === licensingChallengeMessageType.Request ||
    decoded.requesterEphemeralPublicKey.length > 0
  ) {
    assertEncryptionPublicKey(
      decoded.requesterEphemeralPublicKey,
      "challenge REQUESTER_EPHEMERAL_PUBKEY",
    );
  }

  if (
    message.MESSAGE_TYPE() === licensingChallengeMessageType.Response &&
    decoded.challengeNonce.length === 0
  ) {
    throw new LicensingProtocolError(
      "invalid_response",
      "challenge response is missing the challenge nonce",
    );
  }

  return decoded;
}

export function encodeLicensingProof(options) {
  const builder = new flatbuffers.Builder(512);
  const reqIdOffset = builder.createString(
    normalizeRequiredString(options.reqId, "reqId"),
  );
  const moduleIdOffset = builder.createString(
    normalizeRequiredString(options.moduleId, "moduleId"),
  );
  const moduleVersionOffset = createOptionalString(builder, options.moduleVersion);
  const requesterPeerIdOffset = builder.createString(
    normalizeRequiredString(options.requesterPeerId, "requesterPeerId"),
  );
  const requesterXpubOffset = createOptionalString(builder, options.requesterXpub);
  const requesterDomainOffset = builder.createString(
    normalizeRequiredString(options.requesterDomain, "requesterDomain"),
  );
  const requesterEphemeralPubkeyOffset = LPF.createRequesterEphemeralPubkeyVector(
    builder,
    assertEncryptionPublicKey(
      cloneRequiredBytes(options.requesterEphemeralPublicKey, "requesterEphemeralPublicKey"),
      "requesterEphemeralPublicKey",
    ),
  );
  const challengeNonceOffset = LPF.createChallengeNonceVector(
    builder,
    cloneRequiredBytes(options.challengeNonce, "challengeNonce"),
  );
  const providerPeerIdOffset = builder.createString(
    normalizeRequiredString(options.providerPeerId, "providerPeerId"),
  );
  const signatureOffset = LPF.createSignatureVector(
    builder,
    assertSignature(cloneRequiredBytes(options.signature, "signature"), "proof signature"),
  );
  const signingPubkeyOffset = LPF.createSigningPubkeyVector(
    builder,
    assertSigningPublicKey(
      cloneRequiredBytes(options.requesterSigningPublicKey, "requesterSigningPublicKey"),
      "requesterSigningPublicKey",
    ),
  );
  const root = LPF.createLPF(
    builder,
    licensingProofMessageType.ProofRequest,
    reqIdOffset,
    moduleIdOffset,
    moduleVersionOffset,
    requesterPeerIdOffset,
    requesterXpubOffset,
    requesterDomainOffset,
    BigInt(normalizePositiveInteger(options.requestedTimeoutMs, "requestedTimeoutMs")),
    requesterEphemeralPubkeyOffset,
    challengeNonceOffset,
    BigInt(normalizeInteger(options.challengeExpiresAtMs, "challengeExpiresAtMs")),
    providerPeerIdOffset,
    signatureOffset,
    signingPubkeyOffset,
    BigInt(normalizeInteger(options.timestampMs, "timestampMs")),
    0,
    0,
  );
  LPF.finishLPFBuffer(builder, root);
  return builder.asUint8Array();
}

export function decodeLicensingProofMessage(bytes) {
  const payload = toUint8Array(bytes, "proof bytes");
  const bb = new flatbuffers.ByteBuffer(payload);
  if (!LPF.bufferHasIdentifier(bb)) {
    throw new LicensingProtocolError(
      "invalid_response",
      "invalid licensing proof identifier",
    );
  }

  const message = LPF.getRootAsLPF(bb);
  const reqId = message.REQUEST_ID();
  const moduleId = message.MODULE_ID();
  if (!reqId || !moduleId) {
    throw new LicensingProtocolError(
      "invalid_response",
      "proof message is missing required identifiers",
    );
  }

  const decoded = {
    messageType: proofMessageTypeName(message.MESSAGE_TYPE()),
    reqId,
    moduleId,
    moduleVersion: trimOptional(message.MODULE_VERSION()),
    requesterPeerId: trimOptional(message.REQUESTER_PEER_ID()),
    requesterXpub: trimOptional(message.REQUESTER_XPUB()),
    requestedDomain: trimOptional(message.REQUESTED_DOMAIN()),
    requestedTimeoutMs: numberFromUint64(
      message.REQUESTED_TIMEOUT_MS(),
      "proof.REQUESTED_TIMEOUT_MS",
    ),
    requesterEphemeralPublicKey: cloneOptionalBytes(
      message.requesterEphemeralPubkeyArray(),
    ),
    challengeNonce: cloneOptionalBytes(message.challengeNonceArray()),
    challengeExpiresAtMs: numberFromUint64(
      message.CHALLENGE_EXPIRES_AT(),
      "proof.CHALLENGE_EXPIRES_AT",
    ),
    providerPeerId: trimOptional(message.PROVIDER_PEER_ID()),
    signature: cloneOptionalBytes(message.signatureArray()),
    requesterSigningPublicKey: cloneOptionalBytes(message.signingPubkeyArray()),
    timestampMs: numberFromUint64(message.TIMESTAMP_MS(), "proof.TIMESTAMP_MS"),
    rejectionCode: trimOptional(message.REJECTION_CODE()),
    rejectionMessage: trimOptional(message.REJECTION_MESSAGE()),
    rawBytes: cloneBytes(payload),
  };
  const isProofRequest =
    message.MESSAGE_TYPE() === licensingProofMessageType.ProofRequest;
  if (isProofRequest || decoded.requesterEphemeralPublicKey.length > 0) {
    assertEncryptionPublicKey(
      decoded.requesterEphemeralPublicKey,
      "proof REQUESTER_EPHEMERAL_PUBKEY",
    );
  }
  if (isProofRequest || decoded.requesterSigningPublicKey.length > 0) {
    assertSigningPublicKey(decoded.requesterSigningPublicKey, "proof SIGNING_PUBKEY");
  }
  if (isProofRequest || decoded.signature.length > 0) {
    assertSignature(decoded.signature, "proof SIGNATURE");
  }
  return decoded;
}

/**
 * Pure ML-DSA-65 (empty context, deterministic) signature a requester puts in
 * $LPF SIGNATURE: it signs the provider's $LCH challenge-response bytes
 * exactly as received. `signingSeed` is the requester's 32-byte ML-DSA-65
 * seed; a host keyslot may instead pass `sign(message) -> Uint8Array`.
 */
export async function signLicensingChallenge({ challengeBytes, signingSeed, sign } = {}) {
  const message = cloneRequiredBytes(
    challengeBytes == null ? null : toUint8Array(challengeBytes, "challengeBytes"),
    "challengeBytes",
  );
  if (signingSeed && sign) {
    throw new TypeError("signLicensingChallenge accepts signingSeed or sign, not both.");
  }
  const signature = sign
    ? cloneOptionalBytes(await sign(message))
    : await mldsa65Sign(message, cloneRequiredBytes(signingSeed, "signingSeed"));
  return assertSignature(signature, "proof signature");
}

/**
 * Verify a decoded $LPF proof's ML-DSA-65 SIGNATURE over the $LCH challenge
 * response bytes under the proof's 1952-byte SIGNING_PUBKEY. Classical 64-byte
 * Ed25519 signatures and 32-byte keys are refused (`classical_signature_refused`).
 */
export async function verifyLicensingProofSignature(proof, { challengeBytes } = {}) {
  const signature = assertSignature(cloneOptionalBytes(proof?.signature), "proof SIGNATURE");
  const publicKey = assertSigningPublicKey(
    cloneOptionalBytes(proof?.requesterSigningPublicKey),
    "proof SIGNING_PUBKEY",
  );
  const message = cloneRequiredBytes(
    challengeBytes == null ? null : toUint8Array(challengeBytes, "challengeBytes"),
    "challengeBytes",
  );
  if (!(await mldsa65Verify(message, signature, publicKey))) {
    throw new LicensingProtocolError(
      "invalid_proof_signature",
      "licensing proof ML-DSA-65 signature verification failed",
    );
  }
  return proof;
}

export function decodeLicensingGrant(bytes) {
  const payload = toUint8Array(bytes, "grant bytes");
  const bb = new flatbuffers.ByteBuffer(payload);
  if (!LGR.bufferHasIdentifier(bb)) {
    throw new LicensingProtocolError(
      "invalid_response",
      "invalid licensing grant identifier",
    );
  }

  const grant = LGR.getRootAsLGR(bb);
  const reqId = grant.REQUEST_ID();
  const moduleId = grant.MODULE_ID();
  if (!reqId || !moduleId) {
    throw new LicensingProtocolError(
      "invalid_response",
      "grant response is missing required identifiers",
    );
  }

  const messageType = grantMessageTypeName(grant.MESSAGE_TYPE());
  const decoded = {
    messageType,
    reqId,
    moduleId,
    moduleVersion: trimOptional(grant.MODULE_VERSION()),
    requesterPeerId: trimOptional(grant.REQUESTER_PEER_ID()),
    requesterXpub: trimOptional(grant.REQUESTER_XPUB()),
    requestedDomain: trimOptional(grant.REQUESTED_DOMAIN()),
    requestedTimeoutMs: numberFromUint64(
      grant.REQUESTED_TIMEOUT_MS(),
      "grant.REQUESTED_TIMEOUT_MS",
    ),
    grantedDomain: trimOptional(grant.GRANTED_DOMAIN()),
    grantedTimeoutMs: numberFromUint64(
      grant.GRANTED_TIMEOUT_MS(),
      "grant.GRANTED_TIMEOUT_MS",
    ),
    expiresAtMs: numberFromUint64(grant.EXPIRES_AT(), "grant.EXPIRES_AT"),
    requiredScope: trimOptional(grant.REQUIRED_SCOPE()),
    grantStatus: trimOptional(grant.GRANT_STATUS()),
    denialReason: trimOptional(grant.DENIAL_REASON()),
    capabilityToken: cloneOptionalBytes(grant.capabilityTokenArray()),
    grantVerifierPublicKey: cloneOptionalBytes(
      grant.grantVerifierPubkeyArray(),
    ),
    providerSignature: cloneOptionalBytes(grant.providerSignatureArray()),
    moduleDescriptor: null,
    wrappedContentKey: null,
    rawBytes: cloneBytes(payload),
  };

  if (grant.MESSAGE_TYPE() === licensingGrantMessageType.Granted) {
    decoded.moduleDescriptor = decodeGrantModuleDescriptor(grant.MODULE_DESCRIPTOR());
    decoded.wrappedContentKey = decodeWrappedContentKey(
      grant.WRAPPED_CONTENT_KEY_HEADER(),
      grant.wrappedContentKeyPayloadArray(),
      decoded.expiresAtMs,
    );
  }

  return decoded;
}

export function validateLicensingGrant(grant, options = {}) {
  if (!grant || typeof grant !== "object") {
    throw new TypeError("grant is required");
  }

  if (grant.messageType === "denied") {
    throw new LicensingProtocolError(
      normalizeProtocolCode(grant.grantStatus, "grant_denied"),
      grant.denialReason || "grant request denied",
    );
  }

  if (grant.messageType !== "granted") {
    throw new LicensingProtocolError(
      "unexpected_response",
      "expected licensing grant response",
    );
  }

  if (!grant.moduleDescriptor || !grant.wrappedContentKey) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "grant response is missing the module descriptor or wrapped content key",
    );
  }

  const grantedDomain = trimOptional(grant.grantedDomain);
  if (!grantedDomain) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "grant response is missing the granted domain",
    );
  }
  if (grant.grantedTimeoutMs <= 0) {
    throw new LicensingProtocolError(
      "grant_policy_mismatch",
      "grant timeout must be a positive duration",
    );
  }

  if (options.reqId && grant.reqId !== options.reqId) {
    throw new LicensingProtocolError(
      "request_mismatch",
      "grant response request id mismatch",
    );
  }
  if (options.moduleId && grant.moduleId !== options.moduleId) {
    throw new LicensingProtocolError(
      "request_mismatch",
      "grant response module id mismatch",
    );
  }
  if (
    options.moduleVersion &&
    grant.moduleVersion &&
    grant.moduleVersion !== options.moduleVersion
  ) {
    throw new LicensingProtocolError(
      "request_mismatch",
      "grant response module version mismatch",
    );
  }
  if (
    (options.expectedDomain ?? grant.requestedDomain) &&
    grantedDomain !== (options.expectedDomain ?? grant.requestedDomain)
  ) {
    throw new LicensingProtocolError(
      "grant_policy_mismatch",
      "grant domain does not match the requested domain",
    );
  }
  if (
    Number.isFinite(options.requestedTimeoutMs) &&
    (grant.grantedTimeoutMs <= 0 ||
      grant.grantedTimeoutMs > options.requestedTimeoutMs)
  ) {
    throw new LicensingProtocolError(
      "grant_policy_mismatch",
      "grant timeout exceeds the requested timeout",
    );
  }
  assertSigningPublicKey(
    cloneOptionalBytes(grant.grantVerifierPublicKey),
    "grant GRANT_VERIFIER_PUBKEY",
  );
  assertSignature(
    cloneOptionalBytes(grant.providerSignature),
    "grant PROVIDER_SIGNATURE",
  );
  assertPqWrappedContentKeyHeader(grant.wrappedContentKey.header);

  return grant;
}

export function encodeUnsignedLicensingGrantForProviderSignature(grant) {
  if (!grant || typeof grant !== "object") {
    throw new TypeError("grant is required");
  }

  const rawBytes = cloneOptionalBytes(grant.rawBytes);
  if (rawBytes.length > 0) {
    const root = LGR.getRootAsLGR(new flatbuffers.ByteBuffer(rawBytes));
    if (root.MESSAGE_TYPE() !== licensingGrantMessageType.Granted) {
      throw new LicensingProtocolError(
        "invalid_grant",
        "expected granted licensing record",
      );
    }
    return encodeUnsignedGrantFromRawRoot(root, rawBytes);
  }

  return encodeUnsignedGrantFromDecodedMessage(grant);
}

/**
 * Verify the $LGR PROVIDER_SIGNATURE: pure ML-DSA-65 (FIPS 204, empty context)
 * over {@link encodeUnsignedLicensingGrantForProviderSignature} under the
 * 1952-byte GRANT_VERIFIER_PUBKEY, via hd-wallet-wasm's ML-DSA-65 verifier.
 * `options.verify(publicKey, payload, signature)` may override the verifier
 * (a host keyslot); sizes are enforced either way and classical 32-byte keys /
 * 64-byte signatures are refused (`classical_signature_refused`).
 */
export async function verifyLicensingGrantProviderSignature(grant, options = {}) {
  const providerSignature = assertSignature(
    cloneOptionalBytes(grant?.providerSignature),
    "licensing grant provider signature",
  );
  const verifierPublicKey = assertSigningPublicKey(
    cloneOptionalBytes(grant?.grantVerifierPublicKey),
    "licensing grant verifier public key",
  );
  if (providerSignature.every((byte) => byte === 0)) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "licensing grant provider signature must not be all zeroes",
    );
  }
  if (
    Number.isFinite(options.requestedAtMs) &&
    grant.expiresAtMs > 0 &&
    grant.expiresAtMs <= options.requestedAtMs
  ) {
    throw new LicensingProtocolError(
      "grant_expired",
      "licensing grant has expired",
    );
  }
  const status = trimOptional(grant.grantStatus)?.toLowerCase();
  if (status === "revoked") {
    throw new LicensingProtocolError(
      "grant_revoked",
      "licensing grant has been revoked",
    );
  }
  if (status && status !== "active" && status !== "granted") {
    throw new LicensingProtocolError(
      "grant_status_invalid",
      `licensing grant status is not active: ${status}`,
    );
  }

  if (options.verify != null && typeof options.verify !== "function") {
    throw new TypeError("verifyLicensingGrantProviderSignature verify must be a function.");
  }
  const unsignedGrant = encodeUnsignedLicensingGrantForProviderSignature(grant);
  const signatureValid = options.verify
    ? await options.verify(verifierPublicKey, unsignedGrant, providerSignature)
    : await mldsa65Verify(unsignedGrant, providerSignature, verifierPublicKey);
  if (!signatureValid) {
    throw new LicensingProtocolError(
      "invalid_grant_signature",
      "licensing grant provider signature verification failed",
    );
  }
  return grant;
}

/**
 * Provider side: sign an encoded granted $LGR with pure ML-DSA-65. The
 * PROVIDER_SIGNATURE vector must already be present (3309 bytes, any content);
 * it is zeroed, the result signed, and the signature written in place. The
 * returned bytes verify under {@link verifyLicensingGrantProviderSignature}.
 */
export async function signLicensingGrant(grantBytes, { signingSeed, sign } = {}) {
  const raw = cloneBytes(toUint8Array(grantBytes, "grant bytes"));
  const root = LGR.getRootAsLGR(new flatbuffers.ByteBuffer(raw));
  if (root.MESSAGE_TYPE() !== licensingGrantMessageType.Granted) {
    throw new LicensingProtocolError("invalid_grant", "expected granted licensing record");
  }
  const unsigned = encodeUnsignedGrantFromRawRoot(root, raw);
  if (signingSeed && sign) {
    throw new TypeError("signLicensingGrant accepts signingSeed or sign, not both.");
  }
  const signature = assertSignature(
    sign
      ? cloneOptionalBytes(await sign(unsigned))
      : await mldsa65Sign(unsigned, cloneRequiredBytes(signingSeed, "signingSeed")),
    "licensing grant provider signature",
  );
  const signedRoot = LGR.getRootAsLGR(new flatbuffers.ByteBuffer(unsigned));
  signedRoot.providerSignatureArray().set(signature);
  return unsigned;
}

export function extractGrantModuleDescriptor(grant) {
  if (!grant?.moduleDescriptor) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "grant response is missing the module descriptor",
    );
  }
  return grant.moduleDescriptor;
}

function encodeUnsignedGrantFromRawRoot(root, rawBytes) {
  assertSignature(
    cloneOptionalBytes(root.providerSignatureArray()),
    "licensing grant provider signature",
  );

  const signingBytes = cloneBytes(rawBytes);
  const signingRoot = LGR.getRootAsLGR(new flatbuffers.ByteBuffer(signingBytes));
  signingRoot.providerSignatureArray().fill(0);
  return signingBytes;
}

function encodeUnsignedGrantFromDecodedMessage(grant) {
  const builder = new flatbuffers.Builder(2048);
  const requestIdOffset = builder.createString(grant.reqId || "");
  const moduleIdOffset = builder.createString(grant.moduleId || "");
  const moduleVersionOffset = createOptionalString(builder, grant.moduleVersion);
  const requesterPeerIdOffset = createOptionalString(builder, grant.requesterPeerId);
  const requesterXpubOffset = createOptionalString(builder, grant.requesterXpub);
  const requestedDomainOffset = createOptionalString(builder, grant.requestedDomain);
  const grantedDomainOffset = createOptionalString(builder, grant.grantedDomain);
  const requiredScopeOffset = createOptionalString(builder, grant.requiredScope);
  const grantStatusOffset = createOptionalString(builder, grant.grantStatus);
  const denialReasonOffset = createOptionalString(builder, grant.denialReason);
  const capabilityTokenOffset = createOptionalVector(
    builder,
    LGR.createCapabilityTokenVector,
    grant.capabilityToken,
  );
  const moduleDescriptorOffset = grant.moduleDescriptor
    ? encodeDecodedModuleDescriptor(builder, grant.moduleDescriptor)
    : 0;
  const wrappedHeaderOffset = grant.wrappedContentKey?.header
    ? encodeDecodedWrappedHeader(builder, grant.wrappedContentKey.header)
    : 0;
  const wrappedPayloadOffset = createOptionalVector(
    builder,
    LGR.createWrappedContentKeyPayloadVector,
    grant.wrappedContentKey?.encryptedPayload,
  );
  const verifierPubkeyOffset = createOptionalVector(
    builder,
    LGR.createGrantVerifierPubkeyVector,
    grant.grantVerifierPublicKey,
  );
  const providerSignatureOffset = LGR.createProviderSignatureVector(
    builder,
    new Uint8Array(PROVIDER_SIGNATURE_LENGTH),
  );

  LGR.startLGR(builder);
  LGR.addMessageType(builder, licensingGrantMessageType.Granted);
  LGR.addRequestId(builder, requestIdOffset);
  LGR.addModuleId(builder, moduleIdOffset);
  if (moduleVersionOffset !== 0) LGR.addModuleVersion(builder, moduleVersionOffset);
  if (requesterPeerIdOffset !== 0) LGR.addRequesterPeerId(builder, requesterPeerIdOffset);
  if (requesterXpubOffset !== 0) LGR.addRequesterXpub(builder, requesterXpubOffset);
  if (requestedDomainOffset !== 0) LGR.addRequestedDomain(builder, requestedDomainOffset);
  LGR.addRequestedTimeoutMs(builder, BigInt(grant.requestedTimeoutMs ?? 0));
  if (grantedDomainOffset !== 0) LGR.addGrantedDomain(builder, grantedDomainOffset);
  LGR.addGrantedTimeoutMs(builder, BigInt(grant.grantedTimeoutMs ?? 0));
  LGR.addExpiresAt(builder, BigInt(grant.expiresAtMs ?? 0));
  if (requiredScopeOffset !== 0) LGR.addRequiredScope(builder, requiredScopeOffset);
  if (grantStatusOffset !== 0) LGR.addGrantStatus(builder, grantStatusOffset);
  if (denialReasonOffset !== 0) LGR.addDenialReason(builder, denialReasonOffset);
  if (capabilityTokenOffset !== 0) LGR.addCapabilityToken(builder, capabilityTokenOffset);
  if (moduleDescriptorOffset !== 0) LGR.addModuleDescriptor(builder, moduleDescriptorOffset);
  if (wrappedHeaderOffset !== 0) LGR.addWrappedContentKeyHeader(builder, wrappedHeaderOffset);
  if (wrappedPayloadOffset !== 0) LGR.addWrappedContentKeyPayload(builder, wrappedPayloadOffset);
  if (verifierPubkeyOffset !== 0) LGR.addGrantVerifierPubkey(builder, verifierPubkeyOffset);
  LGR.addProviderSignature(builder, providerSignatureOffset);
  const rootOffset = LGR.endLGR(builder);
  LGR.finishLGRBuffer(builder, rootOffset);
  return builder.asUint8Array();
}

function encodeDecodedModuleDescriptor(builder, descriptor) {
  const pluginIdOffset = builder.createString(descriptor.moduleId || "");
  const nameOffset = createOptionalString(builder, descriptor.moduleId);
  const versionOffset = createOptionalString(builder, descriptor.moduleVersion);
  const wasmHashOffset = createOptionalVector(builder, PLG.createWasmHashVector, descriptor.contentHash);
  const wasmCidOffset = createOptionalString(builder, descriptor.cid);
  const requiredScopeOffset = createOptionalString(builder, descriptor.requiredScope);
  const keyIdOffset = createOptionalString(builder, descriptor.keyId);
  const allowedXpubsOffset = createOptionalStringVector(
    builder,
    PLG.createAllowedXpubsVector,
    descriptor.allowedXpubs ?? [],
  );

  PLG.startPLG(builder);
  PLG.addPluginId(builder, pluginIdOffset);
  if (nameOffset !== 0) PLG.addName(builder, nameOffset);
  if (versionOffset !== 0) PLG.addVersion(builder, versionOffset);
  if (wasmHashOffset !== 0) PLG.addWasmHash(builder, wasmHashOffset);
  PLG.addWasmSize(builder, BigInt(descriptor.sizeBytes ?? 0));
  if (wasmCidOffset !== 0) PLG.addWasmCid(builder, wasmCidOffset);
  PLG.addEncrypted(builder, Boolean(descriptor.encrypted));
  if (requiredScopeOffset !== 0) PLG.addRequiredScope(builder, requiredScopeOffset);
  if (keyIdOffset !== 0) PLG.addKeyId(builder, keyIdOffset);
  if (allowedXpubsOffset !== 0) PLG.addAllowedXpubs(builder, allowedXpubsOffset);
  PLG.addMaxGrantTimeoutMs(builder, BigInt(descriptor.maxGrantTimeoutMs ?? 0));
  return PLG.endPLG(builder);
}

function encodeDecodedWrappedHeader(builder, header) {
  const ephemeralPublicKeyOffset = createOptionalVector(
    builder,
    ENC.createEphemeralPublicKeyVector,
    header.ephemeralPublicKey,
  );
  const nonceStartOffset = createOptionalVector(
    builder,
    ENC.createNonceStartVector,
    header.nonceStart,
  );
  const recipientKeyIdOffset = createOptionalVector(
    builder,
    ENC.createRecipientKeyIdVector,
    header.recipientKeyId,
  );
  const contextOffset = createOptionalString(builder, header.context);
  const schemaHashOffset = createOptionalVector(
    builder,
    ENC.createSchemaHashVector,
    header.schemaHash,
  );
  const rootTypeOffset = createOptionalString(builder, header.rootType);
  // ENC 1.0.3: carried through unchanged when the header has them.
  const kemCiphertextOffset = createOptionalVector(
    builder,
    ENC.createKemCiphertextVector,
    header.kemCiphertext,
  );
  const authTagOffset = createOptionalVector(
    builder,
    ENC.createAuthTagVector,
    header.authTag,
  );
  return ENC.createENC(
    builder,
    Number(header.version ?? 1),
    normalizeKeyExchange(header.keyExchange),
    normalizeSymmetricAlgorithm(header.symmetric),
    normalizeKeyDerivation(header.keyDerivation),
    ephemeralPublicKeyOffset,
    nonceStartOffset,
    recipientKeyIdOffset,
    contextOffset,
    schemaHashOffset,
    rootTypeOffset,
    BigInt(header.timestamp ?? 0),
    kemCiphertextOffset,
    authTagOffset,
  );
}

export function extractWrappedContentKey(grant) {
  if (!grant?.wrappedContentKey) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "grant response is missing the wrapped content key",
    );
  }
  assertPqWrappedContentKeyHeader(grant.wrappedContentKey.header);
  return grant.wrappedContentKey;
}

/**
 * Provider side: wrap a 96-byte HybridX25519MlKem768Seed content key to the
 * requester's 1216-byte hybrid public key. The plaintext is a $KMF frame
 * (PublicationContent, HybridX25519MlKem768Seed, RawBytes); the result is the
 * `{ header, encryptedPayload }` pair to place in $LGR
 * WRAPPED_CONTENT_KEY_HEADER / WRAPPED_CONTENT_KEY_PAYLOAD
 * (X25519_MLKEM768 + HKDF_SHA256 + AES_256_GCM, AAD = encRecordAad(header)).
 */
export async function wrapLicensingContentKey({
  contentKey,
  contentKeyId,
  recipientPublicKey,
  context,
  recipientKeyId = null,
  expiresAtMs = 0,
  timestamp = null,
  encapsulationSeed = null,
  nonceStart = null,
} = {}) {
  const keyBytes = cloneRequiredBytes(contentKey, "contentKey");
  if (keyBytes.length !== LICENSING_CONTENT_KEY_LENGTH) {
    throw new LicensingProtocolError(
      "invalid_content_key",
      `licensing content key must be the ${LICENSING_CONTENT_KEY_LENGTH}-byte hybrid X25519+ML-KEM-768 seed, got ${keyBytes.length}.`,
    );
  }
  const publicKey = assertEncryptionPublicKey(
    cloneRequiredBytes(recipientPublicKey, "recipientPublicKey"),
    "recipientPublicKey",
  );
  const kmfBuilder = new flatbuffers.Builder(256);
  const keyIdOffset = createOptionalString(kmfBuilder, contentKeyId);
  const keyBytesOffset = KMF.createKeyBytesVector(kmfBuilder, keyBytes);
  const kmfOffset = KMF.createKMF(
    kmfBuilder,
    keyIdOffset,
    keyMaterialRole.PublicationContent,
    keyMaterialAlgorithm.HybridX25519MlKem768Seed,
    keyMaterialEncoding.RawBytes,
    keyBytesOffset,
    1,
    BigInt(normalizeInteger(expiresAtMs, "expiresAtMs")),
  );
  KMF.finishKMFBuffer(kmfBuilder, kmfOffset);
  const { enc, ciphertext } = await encryptBytesToEncRecord({
    plaintext: kmfBuilder.asUint8Array(),
    recipientPublicKey: publicKey,
    context: normalizeRequiredString(context, "context"),
    recipientKeyId,
    rootType: "$KMF",
    encapsulationSeed,
    nonceStart,
    timestamp: timestamp ?? Date.now(),
    label: "wrapLicensingContentKey",
  });
  return { header: enc, encryptedPayload: ciphertext };
}

/**
 * Requester side: open the $LGR wrapped content key with the requester's
 * 96-byte hybrid seed (or a `keyDecapsulation` provider, see
 * transport/pki.js) and return the $KMF frame it carries; `keyBytes` is the
 * 96-byte HybridX25519MlKem768Seed content key.
 */
export async function unwrapLicensingContentKey(grant, { recipientPrivateKey, keyDecapsulation } = {}) {
  const wrapped = extractWrappedContentKey(grant);
  let plaintext;
  try {
    plaintext = await decryptBytesWithEncRecord({
      enc: wrappedHeaderToEncRecord(wrapped.header),
      ciphertext: wrapped.encryptedPayload,
      recipientPrivateKey,
      keyDecapsulation,
      label: "unwrapLicensingContentKey",
    });
  } catch (error) {
    if (error instanceof LicensingProtocolError) throw error;
    const wrappedError = new LicensingProtocolError(
      error?.code === "classical_delivery_refused"
        ? "classical_delivery_refused"
        : "content_key_unwrap_failed",
      `licensing wrapped content key could not be opened: ${error?.message ?? error}`,
    );
    wrappedError.cause = error;
    throw wrappedError;
  }
  const keyMaterial = decodeWrappedKeyMaterialFrame(plaintext);
  if (!keyMaterial) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "licensing wrapped content key plaintext is not a $KMF frame",
    );
  }
  if (keyMaterial.algorithm !== keyMaterialAlgorithm.HybridX25519MlKem768Seed) {
    throw new LicensingProtocolError(
      "invalid_content_key",
      `licensing content key algorithm must be HybridX25519MlKem768Seed, got ${keyMaterial.algorithmName}.`,
    );
  }
  if (keyMaterial.keyBytes.length !== LICENSING_CONTENT_KEY_LENGTH) {
    throw new LicensingProtocolError(
      "invalid_content_key",
      `licensing content key must be ${LICENSING_CONTENT_KEY_LENGTH} bytes, got ${keyMaterial.keyBytes.length}.`,
    );
  }
  return keyMaterial;
}

function wrappedHeaderToEncRecord(header) {
  return {
    version: header.version,
    keyExchange: header.keyExchange,
    symmetric: header.symmetric,
    keyDerivation: header.keyDerivation,
    ephemeralPublicKey: header.ephemeralPublicKey,
    nonceStart: header.nonceStart,
    recipientKeyId: header.recipientKeyId,
    context: header.context,
    schemaHash: header.schemaHash,
    rootType: header.rootType,
    timestamp: header.timestamp ?? 0,
    kemCiphertext: header.kemCiphertext,
    authTag: header.authTag,
  };
}

function assertPqWrappedContentKeyHeader(header) {
  if (!header) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "wrapped content key header is missing",
    );
  }
  if (header.keyExchange === "X25519" || header.symmetric === "AES_256_CTR") {
    throw new LicensingProtocolError(
      "classical_delivery_refused",
      `wrapped content key uses classical ${header.keyExchange}/${header.symmetric}; licensing requires X25519_MLKEM768 + HKDF_SHA256 + AES_256_GCM.`,
    );
  }
  const fail = (message) => {
    throw new LicensingProtocolError("invalid_grant", `wrapped content key ${message}`);
  };
  if (header.keyExchange !== "X25519_MLKEM768") fail(`KEY_EXCHANGE must be X25519_MLKEM768, got ${header.keyExchange}`);
  if (header.symmetric !== "AES_256_GCM") fail(`SYMMETRIC must be AES_256_GCM, got ${header.symmetric}`);
  if (header.keyDerivation !== "HKDF_SHA256") fail(`KEY_DERIVATION must be HKDF_SHA256, got ${header.keyDerivation}`);
  if (header.ephemeralPublicKey?.length !== X25519_EPHEMERAL_KEY_LENGTH) fail(`EPHEMERAL_PUBLIC_KEY must be ${X25519_EPHEMERAL_KEY_LENGTH} bytes`);
  if (header.kemCiphertext?.length !== MLKEM768_CIPHERTEXT_LENGTH) fail(`KEM_CIPHERTEXT must be ${MLKEM768_CIPHERTEXT_LENGTH} bytes`);
  if (header.nonceStart?.length !== GCM_NONCE_LENGTH) fail(`NONCE_START must be ${GCM_NONCE_LENGTH} bytes`);
  if (header.authTag?.length !== GCM_TAG_LENGTH) fail(`AUTH_TAG must be ${GCM_TAG_LENGTH} bytes`);
}

function decodeGrantModuleDescriptor(moduleDescriptor) {
  if (!moduleDescriptor) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "grant response is missing the module descriptor",
    );
  }

  const cid = moduleDescriptor.WASM_CID();
  if (!cid) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "grant response is missing the published CID",
    );
  }

  const encrypted = Boolean(moduleDescriptor.ENCRYPTED());
  const contentHash = encrypted
    ? cloneOptionalBytes(
        moduleDescriptor.encryptedWasmHashArray() ??
          moduleDescriptor.wasmHashArray(),
      )
    : cloneOptionalBytes(moduleDescriptor.wasmHashArray());
  const sizeBytes =
    encrypted && moduleDescriptor.ENCRYPTED_WASM_SIZE() > 0n
      ? numberFromUint64(
          moduleDescriptor.ENCRYPTED_WASM_SIZE(),
          "moduleDescriptor.ENCRYPTED_WASM_SIZE",
        )
      : numberFromUint64(
          moduleDescriptor.WASM_SIZE(),
          "moduleDescriptor.WASM_SIZE",
        );

  return {
    cid,
    contentHash,
    sizeBytes,
    moduleId: normalizeRequiredString(
      moduleDescriptor.PLUGIN_ID() || "",
      "moduleDescriptor.PLUGIN_ID",
    ),
    moduleVersion: trimOptional(moduleDescriptor.VERSION()),
    requiredScope: trimOptional(moduleDescriptor.REQUIRED_SCOPE()),
    keyId: trimOptional(moduleDescriptor.KEY_ID()),
    allowedXpubs: readAllowedXpubs(moduleDescriptor),
    maxGrantTimeoutMs: numberFromUint64(
      moduleDescriptor.MAX_GRANT_TIMEOUT_MS(),
      "moduleDescriptor.MAX_GRANT_TIMEOUT_MS",
    ),
    encrypted,
  };
}

function decodeWrappedContentKey(header, payload, expiresAtMs) {
  const encryptedPayload = cloneOptionalBytes(payload);
  if (!header || encryptedPayload.length === 0) {
    throw new LicensingProtocolError(
      "invalid_grant",
      "grant response is missing the wrapped content key payload",
    );
  }

  const providerEphemeralPublicKey = cloneOptionalBytes(
    header.ephemeralPublicKeyArray(),
  );
  const nonceStart = cloneOptionalBytes(header.nonceStartArray());
  const recipientKeyIdBytes = cloneOptionalBytes(header.recipientKeyIdArray());
  const schemaHash = cloneOptionalBytes(header.schemaHashArray());
  const kemCiphertext = cloneOptionalBytes(header.kemCiphertextArray());
  const authTag = cloneOptionalBytes(header.authTagArray());

  const keyMaterial = decodeWrappedKeyMaterialFrame(encryptedPayload);
  const decoded = {
    wrappingAlgorithm: wrappedContentKeySchemeName(header),
    contentKeyId: keyMaterial?.keyId,
    contentKeyRole: keyMaterial?.roleName,
    contentKeyAlgorithm: keyMaterial?.algorithmName,
    contentKeyEncoding: keyMaterial?.encodingName,
    keyBytes: keyMaterial?.keyBytes ?? new Uint8Array(0),
    contentKeyVersion: keyMaterial?.version,
    recipientKeyId:
      recipientKeyIdBytes.length > 0 ? bytesToHex(recipientKeyIdBytes) : undefined,
    requesterEphemeralPublicKey: new Uint8Array(0),
    providerEphemeralPublicKey,
    hkdfSalt: new Uint8Array(0),
    iv: nonceStart,
    ciphertext: encryptedPayload,
    tag: authTag,
    kemCiphertext,
    expiresAtMs,
    recipientPublicKey: new Uint8Array(0),
    ephemeralPublicKey: providerEphemeralPublicKey,
    nonce: nonceStart,
    header: {
      version: header.VERSION(),
      keyExchange: keyExchangeName(header.KEY_EXCHANGE()),
      symmetric: symmetricAlgorithmName(header.SYMMETRIC()),
      keyDerivation: keyDerivationName(header.KEY_DERIVATION()),
      ephemeralPublicKey: providerEphemeralPublicKey,
      nonceStart,
      recipientKeyId: recipientKeyIdBytes,
      context: trimOptional(header.CONTEXT()),
      schemaHash,
      rootType: trimOptional(header.ROOT_TYPE()),
      kemCiphertext,
      authTag,
      timestamp:
        header.TIMESTAMP() > 0n
          ? numberFromUint64(
              header.TIMESTAMP(),
              "wrappedContentKeyHeader.TIMESTAMP",
            )
          : undefined,
    },
    encryptedPayload,
    recipientKeyIdBytes,
    schemaHash,
    keyMaterialRootType: trimOptional(header.ROOT_TYPE()),
  };
  assertPqWrappedContentKeyHeader(decoded.header);
  return decoded;
}

function decodeWrappedKeyMaterialFrame(bytes) {
  const bb = new flatbuffers.ByteBuffer(bytes);
  if (!KMF.bufferHasIdentifier(bb)) {
    return null;
  }

  const kmf = KMF.getRootAsKMF(bb);
  return {
    keyId: trimOptional(kmf.KEY_ID()),
    role: kmf.ROLE(),
    roleName: keyMaterialRoleName(kmf.ROLE()),
    algorithm: kmf.ALGORITHM(),
    algorithmName: keyMaterialAlgorithmName(kmf.ALGORITHM()),
    encoding: kmf.ENCODING(),
    encodingName: keyMaterialEncodingName(kmf.ENCODING()),
    keyBytes: cloneOptionalBytes(kmf.keyBytesArray()),
    version: kmf.VERSION(),
    expiresAtMs: numberFromUint64(kmf.EXPIRES_AT(), "kmf.EXPIRES_AT"),
  };
}

function createOptionalString(builder, value) {
  const normalized = trimOptional(value);
  return normalized ? builder.createString(normalized) : 0;
}

function createOptionalVector(builder, createVector, value) {
  const bytes = cloneOptionalBytes(value);
  return bytes.length > 0 ? createVector.call(LGR, builder, bytes) : 0;
}

function createOptionalStringVector(builder, createVector, values) {
  const offsets = (values ?? [])
    .map((value) => trimOptional(value))
    .filter(Boolean)
    .map((value) => builder.createString(value));
  return offsets.length > 0 ? createVector.call(PLG, builder, offsets) : 0;
}

function toUint8Array(value, label) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`${label} must be a Uint8Array, ArrayBuffer, or view.`);
}

function normalizeRequiredString(value, name) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new Error(`${name} is required`);
  }
  return normalized;
}

function trimOptional(value) {
  const normalized = String(value ?? "").trim();
  return normalized || undefined;
}

function normalizeInteger(value, name) {
  if (!Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number`);
  }
  return Math.trunc(value);
}

function normalizePositiveInteger(value, name) {
  const normalized = normalizeInteger(value, name);
  if (normalized <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return normalized;
}

function cloneRequiredBytes(value, name) {
  const bytes = cloneOptionalBytes(value);
  if (bytes.length === 0) {
    throw new Error(`${name} is required`);
  }
  return bytes;
}

function cloneOptionalBytes(value) {
  if (!value) {
    return new Uint8Array(0);
  }
  return value instanceof Uint8Array ? value.slice() : Uint8Array.from(value);
}

function cloneBytes(value) {
  return value.slice();
}

function numberFromUint64(value, name) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new LicensingProtocolError(
      "invalid_response",
      `${name} exceeds JavaScript safe integer range`,
    );
  }
  return Number(value);
}

function normalizeProtocolCode(value, fallback) {
  const normalized = String(value ?? "").trim();
  return normalized || fallback;
}

function normalizeKeyExchange(value) {
  if (typeof value === "number") {
    return value;
  }
  switch (String(value ?? "X25519_MLKEM768").trim().toUpperCase()) {
    case "X25519_MLKEM768":
    case "X25519-MLKEM768":
      return KeyExchange.X25519_MLKEM768;
    default:
      throw new LicensingProtocolError(
        "classical_delivery_refused",
        `wrapped content key KEY_EXCHANGE ${value} is not X25519_MLKEM768`,
      );
  }
}

function normalizeSymmetricAlgorithm(value) {
  if (typeof value === "number") {
    return value;
  }
  switch (String(value ?? "AES_256_GCM").trim().toUpperCase()) {
    case "AES_256_GCM":
      return SymmetricAlgo.AES_256_GCM;
    default:
      throw new LicensingProtocolError(
        "classical_delivery_refused",
        `wrapped content key SYMMETRIC ${value} is not AES_256_GCM`,
      );
  }
}

function normalizeKeyDerivation(value) {
  if (typeof value === "number") {
    return value;
  }
  switch (String(value ?? "HKDF_SHA256").trim().toUpperCase()) {
    case "HKDF_SHA256":
      return KDF.HKDF_SHA256;
    default:
      return KDF.HKDF_SHA256;
  }
}

function challengeMessageTypeName(value) {
  switch (value) {
    case licensingChallengeMessageType.Request:
      return "request";
    case licensingChallengeMessageType.Response:
      return "response";
    case licensingChallengeMessageType.Error:
      return "error";
    default:
      return `unknown_${value}`;
  }
}

function challengeRoleName(value) {
  switch (value) {
    case licensingChallengeRole.Requester:
      return "requester";
    case licensingChallengeRole.Provider:
      return "provider";
    default:
      return `unknown_${value}`;
  }
}

function proofMessageTypeName(value) {
  switch (value) {
    case licensingProofMessageType.ProofRequest:
      return "proof-request";
    case licensingProofMessageType.ProofAccepted:
      return "proof-accepted";
    case licensingProofMessageType.ProofRejected:
      return "proof-rejected";
    default:
      return `unknown_${value}`;
  }
}

function grantMessageTypeName(value) {
  switch (value) {
    case licensingGrantMessageType.Request:
      return "request";
    case licensingGrantMessageType.Granted:
      return "granted";
    case licensingGrantMessageType.Denied:
      return "denied";
    default:
      return `unknown_${value}`;
  }
}

function wrappedContentKeySchemeName(value) {
  if (
    value.KEY_EXCHANGE() === KeyExchange.X25519_MLKEM768 &&
    value.KEY_DERIVATION() === KDF.HKDF_SHA256 &&
    value.SYMMETRIC() === SymmetricAlgo.AES_256_GCM
  ) {
    return LICENSING_WRAPPED_CONTENT_KEY_SCHEME;
  }
  return [
    keyExchangeName(value.KEY_EXCHANGE()),
    keyDerivationName(value.KEY_DERIVATION()),
    symmetricAlgorithmName(value.SYMMETRIC()),
    "rec",
  ]
    .join("-")
    .toLowerCase();
}

function keyExchangeName(value) {
  switch (value) {
    case KeyExchange.X25519:
      return "X25519";
    case KeyExchange.Secp256k1:
      return "Secp256k1";
    case KeyExchange.P256:
      return "P256";
    case KeyExchange.X25519_MLKEM768:
      return "X25519_MLKEM768";
    default:
      return `UNKNOWN_${value}`;
  }
}

function symmetricAlgorithmName(value) {
  switch (value) {
    case SymmetricAlgo.AES_256_CTR:
      return "AES_256_CTR";
    case SymmetricAlgo.AES_256_GCM:
      return "AES_256_GCM";
    default:
      return `UNKNOWN_${value}`;
  }
}

function keyDerivationName(value) {
  switch (value) {
    case KDF.HKDF_SHA256:
      return "HKDF_SHA256";
    case KDF.HKDF_SHA384:
      return "HKDF_SHA384";
    case KDF.SHAKE256:
      return "SHAKE256";
    default:
      return `UNKNOWN_${value}`;
  }
}

function keyMaterialRoleName(value) {
  switch (value) {
    case keyMaterialRole.PublicationContent:
      return "PublicationContent";
    case keyMaterialRole.RequesterSigning:
      return "RequesterSigning";
    case keyMaterialRole.VerificationKey:
      return "VerificationKey";
    case keyMaterialRole.DecryptKey:
      return "DecryptKey";
    case keyMaterialRole.Unknown:
      return "Unknown";
    default:
      return `UNKNOWN_${value}`;
  }
}

// Every $KMF keyMaterialAlgorithm member by name, the post-quantum members
// (MlDsa65Seed, MlDsa65Public, HybridX25519MlKem768Seed, ...) included; $KRF
// keyReferenceAlgorithm carries the same names (SDS 1.320.0).
function keyMaterialAlgorithmName(value) {
  const name = keyMaterialAlgorithm[value];
  return typeof name === "string" ? name : `UNKNOWN_${value}`;
}

function keyMaterialEncodingName(value) {
  switch (value) {
    case keyMaterialEncoding.RawBytes:
      return "RawBytes";
    case keyMaterialEncoding.Seed32:
      return "Seed32";
    case keyMaterialEncoding.PublicKey32:
      return "PublicKey32";
    case keyMaterialEncoding.Unknown:
      return "Unknown";
    default:
      return `UNKNOWN_${value}`;
  }
}

function bytesToHex(bytes) {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}

function readAllowedXpubs(descriptor) {
  const allowedXpubs = [];
  for (let index = 0; index < descriptor.allowedXpubsLength(); index += 1) {
    const xpub = descriptor.ALLOWED_XPUBS(index);
    if (xpub) {
      allowedXpubs.push(xpub);
    }
  }
  return allowedXpubs;
}

export {
  bytesToHex,
  keyDerivationName,
  keyExchangeName,
  symmetricAlgorithmName,
};
