import { toUint8Array } from "./encoding.js";
import { SECP256K1_CURVE } from "./walletCurves.js";

let walletPromise = null;

export async function getWasmWallet() {
  if (!walletPromise) {
    walletPromise = (async () => {
      const module = await import("hd-wallet-wasm");
      const init = module.default ?? module.createHDWallet;
      return init();
    })();
  }

  return walletPromise;
}

export async function randomBytes(length) {
  const wallet = await getWasmWallet();
  return wallet.utils.getRandomBytes(length);
}

export async function sha256Bytes(value) {
  const wallet = await getWasmWallet();
  return wallet.utils.sha256(toUint8Array(value));
}

export async function sha512Bytes(value) {
  const wallet = await getWasmWallet();
  return wallet.utils.sha512(toUint8Array(value));
}

export async function hkdfBytes(ikm, salt, info, length) {
  const wallet = await getWasmWallet();
  return wallet.utils.hkdf(
    toUint8Array(ikm),
    toUint8Array(salt),
    toUint8Array(info),
    length,
  );
}

export async function x25519PublicKey(privateKey) {
  const wallet = await getWasmWallet();
  return wallet.curves.x25519.publicKey(toUint8Array(privateKey));
}

export async function x25519SharedSecret(privateKey, publicKey) {
  const wallet = await getWasmWallet();
  return wallet.curves.x25519.ecdh(
    toUint8Array(privateKey),
    toUint8Array(publicKey),
  );
}

export async function secp256k1PublicKey(privateKey) {
  const wallet = await getWasmWallet();
  return wallet.curves.publicKeyFromPrivate(toUint8Array(privateKey), SECP256K1_CURVE);
}

// secp256k1 ECDSA. The wallet's sign / verify hash their input with sha256 (a message API); signRecoverable and
// recover take a 32-byte hash as given. Message APIs (the Go node's crypto.secp256k1.sign / verify and keyslot.sign:
// ECDSA over sha256(message)) pass the message to secp256k1SignMessage / secp256k1VerifyMessage; digest APIs
// (signDigest / verifyDigest: ECDSA over the given digest) use secp256k1SignDigest / secp256k1VerifyDigest.

/** ECDSA over sha256(message): the 64-byte raw (r || s) signature. */
export async function secp256k1SignMessage(message, privateKey) {
  const wallet = await getWasmWallet();
  return wallet.curves.secp256k1.sign(toUint8Array(message), toUint8Array(privateKey));
}

/** Whether a 64-byte raw (r || s) signature is ECDSA over sha256(message) for the public key. */
export async function secp256k1VerifyMessage(message, signature, publicKey) {
  const wallet = await getWasmWallet();
  return wallet.curves.secp256k1.verify(toUint8Array(message), toUint8Array(signature), toUint8Array(publicKey));
}

function assertDigest(digest) {
  if (digest.length !== 32) {
    throw Object.assign(new RangeError(`secp256k1 digest must be 32 bytes, got ${digest.length}.`), { hostcallCode: "invalid-params" });
  }
  return digest;
}

/** A 33-byte compressed secp256k1 public key (a 65-byte uncompressed 0x04 || X || Y is compressed). */
function compressedSecp256k1Key(publicKey) {
  if (publicKey.length === 33) return publicKey;
  if (publicKey.length === 65 && publicKey[0] === 0x04) {
    const out = new Uint8Array(33);
    out[0] = publicKey[64] & 1 ? 0x03 : 0x02;
    out.set(publicKey.subarray(1, 33), 1);
    return out;
  }
  throw new RangeError(`secp256k1 public key must be 33 or 65 bytes, got ${publicKey.length}.`);
}

/** ECDSA over the given 32-byte digest (not hashed again): the 64-byte raw (r || s) signature. */
export async function secp256k1SignDigest(digest, privateKey) {
  const wallet = await getWasmWallet();
  return wallet.curves.secp256k1.signRecoverable(assertDigest(toUint8Array(digest)), toUint8Array(privateKey)).signature;
}

/**
 * Whether a 64-byte raw (r || s) signature is ECDSA over the given 32-byte digest for the public key: the key
 * recovered with recovery id 0 or 1 equals it.
 */
export async function secp256k1VerifyDigest(digest, signature, publicKey) {
  const wallet = await getWasmWallet();
  const hash = assertDigest(toUint8Array(digest));
  const sig = toUint8Array(signature);
  const expected = compressedSecp256k1Key(toUint8Array(publicKey));
  if (sig.length !== 64) return false;
  for (const recoveryId of [0, 1]) {
    let recovered;
    try {
      recovered = toUint8Array(wallet.curves.secp256k1.recover(hash, sig, recoveryId));
    } catch {
      continue;
    }
    if (recovered.length === 33 && recovered.every((b, i) => b === expected[i])) return true;
  }
  return false;
}

export async function ed25519PublicKey(seed) {
  const wallet = await getWasmWallet();
  return wallet.curves.ed25519.publicKeyFromSeed(toUint8Array(seed));
}

export async function ed25519Sign(message, seed) {
  const wallet = await getWasmWallet();
  return wallet.curves.ed25519.sign(
    toUint8Array(message),
    toUint8Array(seed),
  );
}

export async function ed25519Verify(message, signature, publicKey) {
  const wallet = await getWasmWallet();
  return wallet.curves.ed25519.verify(
    toUint8Array(message),
    toUint8Array(signature),
    toUint8Array(publicKey),
  );
}

export async function aesGcmEncrypt(key, plaintext, iv, aad = null) {
  const wallet = await getWasmWallet();
  return wallet.utils.aesGcm.encrypt(
    toUint8Array(key),
    toUint8Array(plaintext),
    toUint8Array(iv),
    aad ? toUint8Array(aad) : undefined,
  );
}

export async function aesGcmDecrypt(key, ciphertext, tag, iv, aad = null) {
  const wallet = await getWasmWallet();
  return wallet.utils.aesGcm.decrypt(
    toUint8Array(key),
    toUint8Array(ciphertext),
    toUint8Array(tag),
    toUint8Array(iv),
    aad ? toUint8Array(aad) : undefined,
  );
}

// ---------------------------------------------------------------------------
// Post-quantum primitives (hd-wallet-wasm 2.3.0 `wallet.pqc`, OpenSSL 3.5).
//
// Every secret input is a SEED, never an expanded key:
//   ML-DSA-65 / ML-DSA-87     32 B xi            (FIPS 204, pure, empty context)
//   SLH-DSA-SHA2-256s         96 B SK.seed || SK.prf || PK.seed (FIPS 205)
//   X25519+ML-KEM-768 hybrid  96 B X25519 sk || ML-KEM d || z
//
// The hybrid KEM is X-Wing exactly as Go 1.26 crypto/hpke.MLKEM768X25519()
// combines it. SDS v1.318.0 orders the public key and the ciphertext X25519
// FIRST: public key 1216 B = X25519 (32) || ML-KEM-768 (1184); ciphertext
// 1120 B = X25519 ephemeral (32) || ML-KEM-768 ciphertext (1088). These helpers
// are the ONE implementation every runtime uses (Node, browser, WasmEdge).
// ---------------------------------------------------------------------------

export const ML_DSA_SEED_SIZE = 32;
export const SLH_DSA_SEED_SIZE = 96;
export const X25519_MLKEM768_SEED_SIZE = 96;
export const X25519_MLKEM768_PUBLIC_KEY_SIZE = 1216;
export const X25519_MLKEM768_X25519_SIZE = 32;
export const MLKEM768_CIPHERTEXT_SIZE = 1088;
export const X25519_MLKEM768_SHARED_SECRET_SIZE = 32;

/**
 * Sizes of the signature algorithms the module verifier dispatches on, keyed
 * by the wire name a signature entry or PLG.SIGNATURE_ALGORITHM carries.
 */
export const PQ_SIGNATURE_ALGORITHMS = Object.freeze({
  "ml-dsa-65": Object.freeze({ publicKeySize: 1952, signatureSize: 3309, seedSize: 32 }),
  "ml-dsa-87": Object.freeze({ publicKeySize: 2592, signatureSize: 4627, seedSize: 32 }),
  "slh-dsa-sha2-256s": Object.freeze({ publicKeySize: 64, signatureSize: 29792, seedSize: 96 }),
});

function exactLength(bytes, size, label) {
  if (bytes.length !== size) {
    throw new RangeError(`${label} must be ${size} bytes, got ${bytes.length}.`);
  }
  return bytes;
}

async function pqc() {
  const wallet = await getWasmWallet();
  if (!wallet?.pqc?.mlDsa || !wallet?.pqc?.hybrid) {
    throw new Error(
      "hd-wallet-wasm does not expose wallet.pqc; space-data-module-sdk requires hd-wallet-wasm 2.3.0 or later.",
    );
  }
  return wallet.pqc;
}

// Plain function declarations and arrow-function exports only: nothing here
// runs at module scope, so bundlers (esbuild, Rollup) drop hd-wallet-wasm from
// bundles that never call ML-DSA, such as OrbPro's SDN delivery compile
// worker (stack#1652). Do not reintroduce module-scope calls in this file.
async function mlDsaPublicKey(level, seed) {
  return new Uint8Array((await pqc()).mlDsa.keygen(level, exactLength(toUint8Array(seed), ML_DSA_SEED_SIZE, `ML-DSA-${level} seed`)));
}

// Deterministic signing (FIPS 204 rnd = 0^32): one seed and one message
// always give the same bytes in every runtime.
async function mlDsaSign(level, message, seed) {
  return new Uint8Array(
    (await pqc()).mlDsa.sign(
      level,
      exactLength(toUint8Array(seed), ML_DSA_SEED_SIZE, `ML-DSA-${level} seed`),
      toUint8Array(message),
      { deterministic: true },
    ),
  );
}

async function mlDsaVerify(level, message, signature, publicKey) {
  try {
    return Boolean(
      (await pqc()).mlDsa.verify(level, toUint8Array(publicKey), toUint8Array(message), toUint8Array(signature)),
    );
  } catch {
    return false;
  }
}

/** ML-DSA-65 verification key (1952 B) from a 32-byte seed. */
export const mldsa65PublicKey = (seed) => mlDsaPublicKey(65, seed);
/** Pure ML-DSA-65 signature (3309 B), deterministic, empty context. */
export const mldsa65Sign = (message, seed) => mlDsaSign(65, message, seed);
/** Whether `signature` is a pure ML-DSA-65 signature over `message` for `publicKey`. */
export const mldsa65Verify = (message, signature, publicKey) => mlDsaVerify(65, message, signature, publicKey);
/** ML-DSA-87 verification key (2592 B) from a 32-byte seed. */
export const mldsa87PublicKey = (seed) => mlDsaPublicKey(87, seed);
/** Pure ML-DSA-87 signature (4627 B), deterministic, empty context. */
export const mldsa87Sign = (message, seed) => mlDsaSign(87, message, seed);
/** Whether `signature` is a pure ML-DSA-87 signature over `message` for `publicKey`. */
export const mldsa87Verify = (message, signature, publicKey) => mlDsaVerify(87, message, signature, publicKey);

/** SLH-DSA-SHA2-256s verification key (64 B) from a 96-byte seed. */
export async function slhDsaSha2256sPublicKey(seed) {
  return new Uint8Array((await pqc()).slhDsa.keygen(exactLength(toUint8Array(seed), SLH_DSA_SEED_SIZE, "SLH-DSA-SHA2-256s seed")));
}

/** SLH-DSA-SHA2-256s signature (29792 B), deterministic. */
export async function slhDsaSha2256sSign(message, seed) {
  return new Uint8Array(
    (await pqc()).slhDsa.sign(
      exactLength(toUint8Array(seed), SLH_DSA_SEED_SIZE, "SLH-DSA-SHA2-256s seed"),
      toUint8Array(message),
      { deterministic: true },
    ),
  );
}

export async function slhDsaSha2256sVerify(message, signature, publicKey) {
  try {
    return Boolean((await pqc()).slhDsa.verify(toUint8Array(publicKey), toUint8Array(message), toUint8Array(signature)));
  } catch {
    return false;
  }
}

/**
 * Verify a signature under one of {@link PQ_SIGNATURE_ALGORITHMS}. Unknown
 * algorithms (Ed25519 included) are refused by name: this is the dispatch the
 * module verifier uses, and a classical signature never verifies here.
 */
export async function pqSignatureVerify(algorithm, message, signature, publicKey) {
  switch (algorithm) {
    case "ml-dsa-65":
      return mldsa65Verify(message, signature, publicKey);
    case "ml-dsa-87":
      return mldsa87Verify(message, signature, publicKey);
    case "slh-dsa-sha2-256s":
      return slhDsaSha2256sVerify(message, signature, publicKey);
    default:
      throw new Error(`unsupported post-quantum signature algorithm: ${algorithm}`);
  }
}

/**
 * Hybrid X25519+ML-KEM-768 keypair from a 96-byte seed (X25519 sk || d || z):
 * `{ seed, publicKey }`, publicKey 1216 B = X25519 (32) || ML-KEM-768 (1184).
 */
export async function x25519Mlkem768KeypairFromSeed(seed) {
  const seedBytes = exactLength(toUint8Array(seed), X25519_MLKEM768_SEED_SIZE, "X25519+ML-KEM-768 seed");
  const publicKey = new Uint8Array((await pqc()).hybrid.keygen(seedBytes));
  return { seed: new Uint8Array(seedBytes), publicKey };
}

/** A fresh random hybrid keypair. */
export async function generateX25519Mlkem768Keypair() {
  return x25519Mlkem768KeypairFromSeed(await randomBytes(X25519_MLKEM768_SEED_SIZE));
}

/**
 * Encapsulate to a 1216-byte hybrid public key. Returns the X-Wing shared
 * secret (32 B) and the ciphertext split as SDS $ENC carries it:
 * `x25519EphemeralPublicKey` (EPHEMERAL_PUBLIC_KEY, 32 B) and `kemCiphertext`
 * (KEM_CIPHERTEXT, 1088 B). `eseed` (64 B) makes it deterministic, for tests.
 */
export async function x25519Mlkem768Encapsulate(publicKey, eseed = null) {
  const pk = exactLength(toUint8Array(publicKey), X25519_MLKEM768_PUBLIC_KEY_SIZE, "X25519+ML-KEM-768 public key");
  const result = (await pqc()).hybrid.encapsulate(pk, eseed ? toUint8Array(eseed) : null);
  const ciphertext = new Uint8Array(result.ciphertext);
  return {
    sharedSecret: new Uint8Array(result.sharedSecret),
    ciphertext,
    x25519EphemeralPublicKey: ciphertext.slice(0, X25519_MLKEM768_X25519_SIZE),
    kemCiphertext: ciphertext.slice(X25519_MLKEM768_X25519_SIZE),
  };
}

/**
 * Decapsulate with the 96-byte hybrid seed. `ciphertext` is either the full
 * 1120-byte hybrid ciphertext or `{ x25519EphemeralPublicKey, kemCiphertext }`
 * as $ENC carries them. Returns the 32-byte X-Wing shared secret.
 */
export async function x25519Mlkem768Decapsulate(seed, ciphertext) {
  const seedBytes = exactLength(toUint8Array(seed), X25519_MLKEM768_SEED_SIZE, "X25519+ML-KEM-768 seed");
  let full;
  if (ciphertext && !ArrayBuffer.isView(ciphertext) && !(ciphertext instanceof ArrayBuffer) && !Array.isArray(ciphertext)) {
    const eph = exactLength(toUint8Array(ciphertext.x25519EphemeralPublicKey), X25519_MLKEM768_X25519_SIZE, "X25519 ephemeral public key");
    const kem = exactLength(toUint8Array(ciphertext.kemCiphertext), MLKEM768_CIPHERTEXT_SIZE, "ML-KEM-768 ciphertext");
    full = new Uint8Array(eph.length + kem.length);
    full.set(eph, 0);
    full.set(kem, eph.length);
  } else {
    full = exactLength(toUint8Array(ciphertext), X25519_MLKEM768_X25519_SIZE + MLKEM768_CIPHERTEXT_SIZE, "X25519+ML-KEM-768 ciphertext");
  }
  return new Uint8Array((await pqc()).hybrid.decapsulate(seedBytes, full));
}
