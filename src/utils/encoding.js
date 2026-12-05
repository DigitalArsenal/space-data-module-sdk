function assertByteValue(value) {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new TypeError("Expected byte values in range 0..255.");
  }
}

export function toUint8Array(value) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (Array.isArray(value)) {
    value.forEach(assertByteValue);
    return Uint8Array.from(value);
  }
  throw new TypeError(
    "Expected Uint8Array, ArrayBuffer, ArrayBufferView, or byte array.",
  );
}

export function bytesToHex(bytes) {
  return Array.from(toUint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function hexToBytes(hex) {
  const normalized = String(hex ?? "")
    .trim()
    .replace(/^0x/i, "")
    .toLowerCase();
  if (normalized.length === 0 || normalized.length % 2 !== 0) {
    throw new TypeError("Expected even-length hex string.");
  }
  const bytes = new Uint8Array(normalized.length / 2);
  for (let index = 0; index < normalized.length; index += 2) {
    bytes[index / 2] = parseInt(normalized.slice(index, index + 2), 16);
  }
  return bytes;
}

// Base64 in plain JavaScript, ONE implementation for every runtime (Node,
// browser, WasmEdge): Node's Buffer does not exist in a browser, and a
// runtime-detected fork would make the browser host a different program.
const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_VALUES = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  // The URL-safe alphabet decodes too, as Node's Buffer decodes it.
  table["-".charCodeAt(0)] = 62;
  table["_".charCodeAt(0)] = 63;
  return table;
})();

export function bytesToBase64(bytes) {
  const data = toUint8Array(bytes);
  let out = "";
  let i = 0;
  for (; i + 2 < data.length; i += 3) {
    const n = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    out +=
      BASE64_ALPHABET[(n >>> 18) & 63] +
      BASE64_ALPHABET[(n >>> 12) & 63] +
      BASE64_ALPHABET[(n >>> 6) & 63] +
      BASE64_ALPHABET[n & 63];
  }
  const rest = data.length - i;
  if (rest === 1) {
    const n = data[i] << 16;
    out += `${BASE64_ALPHABET[(n >>> 18) & 63]}${BASE64_ALPHABET[(n >>> 12) & 63]}==`;
  } else if (rest === 2) {
    const n = (data[i] << 16) | (data[i + 1] << 8);
    out += `${BASE64_ALPHABET[(n >>> 18) & 63]}${BASE64_ALPHABET[(n >>> 12) & 63]}${BASE64_ALPHABET[(n >>> 6) & 63]}=`;
  }
  return out;
}

const MAX_BASE64_LENGTH = 256 * 1024 * 1024;

export function base64ToBytes(base64) {
  const str = String(base64 ?? "").trim();
  if (str.length > MAX_BASE64_LENGTH) {
    throw new RangeError(
      `Base64 input exceeds ${MAX_BASE64_LENGTH} character limit.`,
    );
  }
  // Decoded as Node's Buffer.from(str, "base64") decodes: characters outside
  // the alphabet are skipped, decoding stops at the first "=", and trailing
  // bits that do not fill a byte are dropped.
  const out = new Uint8Array(Math.floor((str.length * 3) / 4) + 3);
  let length = 0;
  let accumulator = 0;
  let bits = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code === 61) break; // "="
    const value = code < 128 ? BASE64_VALUES[code] : -1;
    if (value < 0) continue;
    accumulator = ((accumulator << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[length] = (accumulator >>> bits) & 0xff;
      length += 1;
    }
  }
  return out.slice(0, length);
}

