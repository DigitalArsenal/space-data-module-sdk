import { canonicalBytes } from "../auth/canonicalize.js";
import {
  decodePluginManifest,
  decodePlgManifest,
  encodePlgManifest,
  isPlgManifestBuffer,
  legacyManifestToPlg,
} from "../manifest/browser.js";
import { toUint8Array } from "../runtime/bufferLike.js";
import { sha256Bytes } from "../utils/crypto.js";
import { bytesToHex } from "../utils/encoding.js";
import { createDeploymentPlanBundleEntry } from "../deployment/index.js";
import {
  DEFAULT_MANIFEST_EXPORT_SYMBOL,
  DEFAULT_MANIFEST_SIZE_SYMBOL,
  SDS_CUSTOM_SECTION_PREFIX,
  SDS_DEPLOYMENT_ENTRY_ID,
  SDS_DEPLOYMENT_SECTION_NAME,
  SDS_MANIFEST_SECTION_NAME,
  SDS_MBL_CONTAINER_NAME,
} from "./constants.js";
import {
  decodeModuleBundle,
  decodeModuleBundleEntryPayload,
  encodeModuleBundle,
  findModuleBundleEntry,
  moduleBundleEncodingToName,
  moduleBundleRoleToName,
} from "./codec.js";
import {
  appendPublicationRecordCollection,
  encodePublicationRecordCollection,
  extractPublicationRecordCollection,
} from "../transport/records.js";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
const WASM_VERSION_1 = [0x01, 0x00, 0x00, 0x00];

function assertSafeNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative safe integer.`);
  }
}

function normalizeBytes(value, label) {
  const bytes = toUint8Array(value);
  if (bytes) {
    return bytes;
  }
  throw new TypeError(`${label} must be a Uint8Array, ArrayBufferView, or ArrayBuffer.`);
}

function concatBytes(chunks) {
  const totalLength = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function encodeUnsignedLeb128(value) {
  assertSafeNonNegativeInteger(value, "ULEB128 value");
  let remaining = value;
  const out = [];
  do {
    let byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) {
      byte |= 0x80;
    }
    out.push(byte);
  } while (remaining > 0);
  return Uint8Array.from(out);
}

export function decodeUnsignedLeb128(bytes, offset = 0) {
  const view = normalizeBytes(bytes, "bytes");
  let result = 0;
  let shift = 0;
  let cursor = offset;
  while (cursor < view.length) {
    const byte = view[cursor++];
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: cursor };
    }
    shift += 7;
    if (shift > 49) {
      throw new Error("ULEB128 value exceeds supported integer range.");
    }
  }
  throw new Error("Unexpected end of data while decoding ULEB128.");
}

export function parseWasmModuleSections(bytes) {
  const protectedArtifact = extractPublicationRecordCollection(bytes);
  const wasmBytes = normalizeBytes(
    protectedArtifact?.payloadBytes ?? bytes,
    "wasm bytes",
  );
  if (wasmBytes.length < 8) {
    throw new Error("WASM module is truncated.");
  }
  for (let index = 0; index < 4; index += 1) {
    if (wasmBytes[index] !== WASM_MAGIC[index]) {
      throw new Error("WASM magic header mismatch.");
    }
    if (wasmBytes[index + 4] !== WASM_VERSION_1[index]) {
      throw new Error("Unsupported WASM version header.");
    }
  }
  const sections = [];
  let offset = 8;
  while (offset < wasmBytes.length) {
    const start = offset;
    const id = wasmBytes[offset++];
    const sizeInfo = decodeUnsignedLeb128(wasmBytes, offset);
    const payloadStart = sizeInfo.nextOffset;
    const payloadEnd = payloadStart + sizeInfo.value;
    if (payloadEnd > wasmBytes.length) {
      throw new Error("WASM section extends past end of file.");
    }
    const section = {
      id,
      start,
      end: payloadEnd,
      payloadStart,
      payloadEnd,
      size: sizeInfo.value,
      rawBytes: wasmBytes.subarray(start, payloadEnd),
    };
    if (id === 0) {
      const nameInfo = decodeUnsignedLeb128(wasmBytes, payloadStart);
      const nameStart = nameInfo.nextOffset;
      const nameEnd = nameStart + nameInfo.value;
      if (nameEnd > payloadEnd) {
        throw new Error("WASM custom section name extends past payload.");
      }
      Object.assign(section, {
        name: textDecoder.decode(wasmBytes.subarray(nameStart, nameEnd)),
        nameStart,
        nameEnd,
        dataStart: nameEnd,
        dataEnd: payloadEnd,
        dataBytes: wasmBytes.subarray(nameEnd, payloadEnd),
      });
    }
    sections.push(section);
    offset = payloadEnd;
  }
  if (offset !== wasmBytes.length) {
    throw new Error("WASM parser ended on a non-terminal offset.");
  }
  return {
    bytes: wasmBytes,
    headerBytes: wasmBytes.subarray(0, 8),
    sections,
  };
}

export function listWasmCustomSections(bytes) {
  return parseWasmModuleSections(bytes).sections
    .filter((section) => section.id === 0)
    .map((section) => ({
      name: section.name,
      dataBytes: new Uint8Array(section.dataBytes),
      start: section.start,
      end: section.end,
    }));
}

export function getWasmCustomSections(bytes, name) {
  return listWasmCustomSections(bytes)
    .filter((section) => section.name === name)
    .map((section) => section.dataBytes);
}

export function encodeWasmCustomSection(name, payload) {
  const normalizedName = String(name ?? "").trim();
  if (!normalizedName) {
    throw new Error("Custom section name is required.");
  }
  const payloadBytes = normalizeBytes(payload, "custom section payload");
  const nameBytes = textEncoder.encode(normalizedName);
  const nameLengthBytes = encodeUnsignedLeb128(nameBytes.length);
  const sectionSize =
    nameLengthBytes.length + nameBytes.length + payloadBytes.length;
  const sectionSizeBytes = encodeUnsignedLeb128(sectionSize);
  return concatBytes([
    Uint8Array.of(0),
    sectionSizeBytes,
    nameLengthBytes,
    nameBytes,
    payloadBytes,
  ]);
}

export const NON_ESSENTIAL_WASM_CUSTOM_SECTION_NAMES = Object.freeze([
  "name",
  "sourceMappingURL",
  "external_debug_info",
  "producers",
]);

export const NON_ESSENTIAL_WASM_CUSTOM_SECTION_PREFIXES = Object.freeze([
  ".debug",
]);

function isPreservedWasmCustomSectionName(name) {
  if (typeof name !== "string") {
    return true;
  }
  return (
    name === "target_features" ||
    name === "third-party-notice" ||
    name.endsWith("-notice") ||
    name.startsWith(SDS_CUSTOM_SECTION_PREFIX)
  );
}

export function isNonEssentialWasmCustomSectionName(name) {
  if (typeof name !== "string" || isPreservedWasmCustomSectionName(name)) {
    return false;
  }
  return (
    NON_ESSENTIAL_WASM_CUSTOM_SECTION_NAMES.includes(name) ||
    NON_ESSENTIAL_WASM_CUSTOM_SECTION_PREFIXES.some((prefix) =>
      name.startsWith(prefix),
    )
  );
}

export function stripWasmCustomSections(bytes, predicate = () => false) {
  const parsed = parseWasmModuleSections(bytes);
  const chunks = [parsed.headerBytes];
  for (const section of parsed.sections) {
    if (section.id === 0 && predicate(section)) {
      continue;
    }
    chunks.push(parsed.bytes.subarray(section.start, section.end));
  }
  return concatBytes(chunks);
}

/**
 * Deterministically strip non-essential debug and toolchain custom sections
 * (`id === 0`) from portable WASM bytes before bundling or signing:
 *   - removes `.debug*` (any name starting with `.debug`), `name`,
 *     `sourceMappingURL`, `external_debug_info`, and `producers`;
 *   - strictly preserves `target_features`, `third-party-notice`, any
 *     `*-notice` section, `sds.*`, all other custom sections, and every
 *     non-custom WASM section byte-for-byte in original order.
 *
 * Refuses artifacts carrying an appended publication trailer (REC/MBL/ENC/PNM)
 * so callers never silently invalidate signatures, drop MBL bundle entries, or
 * parse encrypted ciphertext; pass portable WASM bytes before bundling/signing.
 *
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} wasmBytes - portable WASM bytes
 * @param {Object} [options]
 * @returns {{ wasmBytes: Uint8Array, removedSections: string[], removedBytes: number }}
 */
export function stripNonEssentialWasmSections(wasmBytes, options = {}) {
  if (options !== undefined && options !== null && typeof options !== "object") {
    throw new TypeError("options must be an object when provided.");
  }
  const input = normalizeBytes(wasmBytes, "wasmBytes");
  const publication = extractPublicationRecordCollection(input);
  if (publication) {
    if (publication.enc) {
      throw new Error(
        "stripNonEssentialWasmSections cannot operate on an ENC-protected artifact; decrypt it first.",
      );
    }
    throw new Error(
      "stripNonEssentialWasmSections requires portable WASM bytes without a publication trailer (REC/MBL/PNM); strip before bundling or signing.",
    );
  }
  const parsed = parseWasmModuleSections(input);
  const chunks = [parsed.headerBytes];
  const removedSections = [];
  for (const section of parsed.sections) {
    if (section.id === 0 && isNonEssentialWasmCustomSectionName(section.name)) {
      removedSections.push(section.name);
      continue;
    }
    chunks.push(parsed.bytes.subarray(section.start, section.end));
  }
  const strippedBytes = concatBytes(chunks);
  return {
    wasmBytes: strippedBytes,
    removedSections,
    removedBytes: parsed.bytes.length - strippedBytes.length,
  };
}

export function appendWasmCustomSection(bytes, name, payload) {
  return concatBytes([
    normalizeBytes(bytes, "wasm bytes"),
    encodeWasmCustomSection(name, payload),
  ]);
}

function normalizeJsonPayload(value) {
  if (value === undefined || value === null) {
    return null;
  }
  const bytes = toUint8Array(value);
  if (bytes) {
    return new Uint8Array(bytes);
  }
  if (typeof value === "string") {
    return textEncoder.encode(value);
  }
  return new Uint8Array(canonicalBytes(value));
}

function encodeBundleManifest(manifest) {
  return encodePlgManifest(legacyManifestToPlg(manifest));
}

function decodeBundleManifest(payloadBytes) {
  return isPlgManifestBuffer(payloadBytes)
    ? decodePlgManifest(payloadBytes)
    : decodePluginManifest(payloadBytes);
}

function normalizeManifestEntry(manifest, manifestBytes) {
  if (!manifest && !manifestBytes) {
    return null;
  }
  const payload = manifestBytes ?? encodeBundleManifest(manifest);
  const isPlg = isPlgManifestBuffer(payload);
  return {
    entryId: "manifest",
    role: "manifest",
    sectionName: SDS_MANIFEST_SECTION_NAME,
    payloadEncoding: "flatbuffer",
    typeRef: isPlg
      ? {
          schemaName: "PLG.fbs",
          fileIdentifier: "$PLG",
        }
      : {
          schemaName: "PluginManifest.fbs",
          fileIdentifier: "PMAN",
        },
    payload,
    description: "Canonical plugin manifest.",
  };
}

function normalizeStandardEntries(options = {}) {
  const entries = [];
  if (options.authorization !== undefined) {
    entries.push({
      entryId: "authorization",
      role: "authorization",
      sectionName: "sds.authorization",
      payloadEncoding: "json-utf8",
      mediaType: "application/json",
      payload: normalizeJsonPayload(options.authorization),
      description: "Deployment authorization envelope.",
    });
  }
  if (options.signature !== undefined) {
    entries.push({
      entryId: "signature",
      role: "signature",
      sectionName: "sds.signature",
      payloadEncoding: "json-utf8",
      mediaType: "application/json",
      payload: normalizeJsonPayload(options.signature),
      description: "Detached signature payload.",
    });
  }
  if (options.transportEnvelope !== undefined) {
    entries.push({
      entryId: "transport",
      role: "transport",
      sectionName: "sds.transport",
      payloadEncoding: "json-utf8",
      mediaType: "application/json",
      payload: normalizeJsonPayload(options.transportEnvelope),
      description: "Transport envelope metadata.",
    });
  }
  if (options.deploymentPlan !== undefined) {
    entries.push(createDeploymentPlanBundleEntry(options.deploymentPlan));
  }
  return entries.filter((entry) => entry.payload !== null);
}

function normalizeAdditionalEntries(entries = []) {
  if (!Array.isArray(entries)) {
    return [];
  }
  return entries.map((entry, index) => ({
    entryId: entry.entryId ?? `entry-${index + 1}`,
    ...entry,
  }));
}

async function withSha256(entry) {
  const payloadBytes =
    toUint8Array(entry.payload) ??
    ((entry.payloadEncoding === "json-utf8" ||
      moduleBundleEncodingToName(entry.payloadEncoding) === "json-utf8")
      ? canonicalBytes(entry.payload)
      : normalizeBytes(entry.payload, `entry "${entry.entryId}" payload`));
  return {
    ...entry,
    payload: payloadBytes,
    sha256: await sha256Bytes(payloadBytes),
  };
}

function buildParsedEntries(bundle) {
  return (Array.isArray(bundle?.entries) ? bundle.entries : []).map((entry) => {
    const payloadBytes = new Uint8Array(entry.payload ?? []);
    const parsedEntry = {
      ...entry,
      roleName: moduleBundleRoleToName(entry.role),
      payloadEncodingName: moduleBundleEncodingToName(entry.payloadEncoding),
      payloadBytes,
      sha256Bytes: new Uint8Array(entry.sha256 ?? []),
    };
    try {
      parsedEntry.decodedPayload = decodeModuleBundleEntryPayload(entry);
    } catch {
      parsedEntry.decodedPayload = payloadBytes;
    }
    if (
      parsedEntry.roleName === "manifest" &&
      parsedEntry.payloadEncodingName === "flatbuffer"
    ) {
      try {
        parsedEntry.decodedManifest = decodeBundleManifest(payloadBytes);
      } catch {
        parsedEntry.decodedManifest = null;
      }
    }
    if (
      parsedEntry.entryId === SDS_DEPLOYMENT_ENTRY_ID ||
      parsedEntry.sectionName === SDS_DEPLOYMENT_SECTION_NAME
    ) {
      parsedEntry.decodedDeploymentPlan =
        parsedEntry.payloadEncodingName === "json-utf8" &&
        parsedEntry.decodedPayload &&
        typeof parsedEntry.decodedPayload === "object"
          ? parsedEntry.decodedPayload
          : null;
    }
    return parsedEntry;
  });
}

export async function computeCanonicalModuleHash(
  bytes,
  options = {},
) {
  const protectedArtifact = extractPublicationRecordCollection(bytes);
  const candidateBytes = protectedArtifact?.payloadBytes ?? bytes;
  const prefix = String(
    options.customSectionPrefix ?? SDS_CUSTOM_SECTION_PREFIX,
  );
  const canonicalWasmBytes = stripWasmCustomSections(candidateBytes, (section) =>
    section.name.startsWith(prefix),
  );
  const hashBytes = await sha256Bytes(canonicalWasmBytes);
  return {
    canonicalWasmBytes,
    hashBytes,
    hashHex: bytesToHex(hashBytes),
  };
}

export async function createSingleFileBundle(options = {}) {
  const protectedArtifact = extractPublicationRecordCollection(options.wasmBytes);
  const wasmBytes = normalizeBytes(
    protectedArtifact?.payloadBytes ?? options.wasmBytes,
    "wasmBytes",
  );
  const manifestBytes =
    options.manifestBytes !== undefined
      ? normalizeBytes(options.manifestBytes, "manifestBytes")
      : options.manifest
        ? encodeBundleManifest(options.manifest)
        : null;
  const manifestEntry = normalizeManifestEntry(options.manifest, manifestBytes);
  const rawEntries = [
    ...(manifestEntry ? [manifestEntry] : []),
    ...normalizeStandardEntries(options),
    ...normalizeAdditionalEntries(options.entries),
  ];
  const entries = [];
  for (const entry of rawEntries) {
    entries.push(await withSha256(entry));
  }
  const canonicalization = {
    version: 1,
    strippedCustomSectionPrefix:
      options.customSectionPrefix ?? SDS_CUSTOM_SECTION_PREFIX,
    bundleSectionName: options.bundleSectionName ?? SDS_MBL_CONTAINER_NAME,
    hashAlgorithm: "sha256",
  };
  const canonical = await computeCanonicalModuleHash(wasmBytes, {
    customSectionPrefix: canonicalization.strippedCustomSectionPrefix,
  });
  const manifestHash = manifestBytes ? await sha256Bytes(manifestBytes) : [];
  const bundle = {
    bundleVersion: Number(options.bundleVersion ?? 1),
    moduleFormat: options.moduleFormat ?? "space-data-module",
    canonicalization,
    canonicalModuleHash: canonical.hashBytes,
    manifestHash,
    manifestExportSymbol:
      options.manifestExportSymbol ?? DEFAULT_MANIFEST_EXPORT_SYMBOL,
    manifestSizeSymbol:
      options.manifestSizeSymbol ?? DEFAULT_MANIFEST_SIZE_SYMBOL,
    entries,
  };
  const bundleBytes = encodeModuleBundle(bundle);
  const baseWasmBytes = stripWasmCustomSections(wasmBytes, (section) =>
    section.name.startsWith(canonicalization.strippedCustomSectionPrefix),
  );
  const outputWasmBytes = appendPublicationRecordCollection(
    baseWasmBytes,
    encodePublicationRecordCollection({
      version: protectedArtifact?.version,
      mbl: bundle,
      enc: protectedArtifact?.enc,
      pnm: protectedArtifact?.pnm,
    }),
  );
  return {
    bundle,
    bundleBytes,
    canonicalWasmBytes: canonical.canonicalWasmBytes,
    canonicalModuleHash: canonical.hashBytes,
    canonicalModuleHashHex: canonical.hashHex,
    manifestHash,
    manifestHashHex: bytesToHex(manifestHash),
    wasmBytes: outputWasmBytes,
  };
}

/**
 * The trailer of an ENCRYPTED artifact (`ciphertext || REC` with an ENC
 * record) written again with the given bundle entries and signature. The
 * payload is never read as wasm: it is ciphertext, and it is copied as it is.
 * The ENC and PNM records and the record collection's version are kept. With
 * no bundle in the old trailer, the new one records `contentHash` as its
 * canonical module hash and no manifest hash, as the engine's envelope signer
 * does.
 *
 * @param {Object} options
 * @param {Object} options.publicationRecords - extractPublicationRecordCollection() of the artifact
 * @param {Array} options.entries - bundle entries to keep (no signature entry)
 * @param {Object} options.signature - the signature entry's JSON payload
 * @param {Uint8Array} options.contentHash - sha256 of the payload
 * @returns {Promise<Uint8Array>}
 */
export async function rewriteProtectedEnvelopeTrailer(options = {}) {
  const records = options.publicationRecords;
  if (!records?.enc) {
    throw new Error(
      "rewriteProtectedEnvelopeTrailer takes only an artifact whose trailer carries an ENC record.",
    );
  }
  const kept = normalizeAdditionalEntries(options.entries ?? []);
  const manifestEntries = kept.filter((entry) => entry.entryId === "manifest");
  const otherEntries = kept.filter((entry) => entry.entryId !== "manifest");
  const rawEntries = [
    ...manifestEntries,
    ...normalizeStandardEntries({ signature: options.signature }),
    ...otherEntries,
  ];
  const entries = [];
  for (const entry of rawEntries) {
    entries.push(await withSha256(entry));
  }
  const base = records.mbl ?? {
    bundleVersion: 1,
    moduleFormat: "space-data-module",
    canonicalization: {
      version: 1,
      strippedCustomSectionPrefix: SDS_CUSTOM_SECTION_PREFIX,
      bundleSectionName: SDS_MBL_CONTAINER_NAME,
      hashAlgorithm: "sha256",
    },
    canonicalModuleHash: normalizeBytes(options.contentHash, "contentHash"),
    manifestHash: [],
    manifestExportSymbol: DEFAULT_MANIFEST_EXPORT_SYMBOL,
    manifestSizeSymbol: DEFAULT_MANIFEST_SIZE_SYMBOL,
  };
  return appendPublicationRecordCollection(
    records.payloadBytes,
    encodePublicationRecordCollection({
      version: records.version,
      mbl: { ...base, entries },
      enc: records.enc,
      pnm: records.pnm,
    }),
  );
}

export async function parseSingleFileBundle(bytes, options = {}) {
  const protectedArtifact = extractPublicationRecordCollection(bytes);
  if (!protectedArtifact?.mbl) {
    throw new Error("Missing required REC trailer containing an MBL record.");
  }
  const wasmBytes = normalizeBytes(
    protectedArtifact.payloadBytes,
    "wasm bytes",
  );
  const customSections = listWasmCustomSections(wasmBytes);
  const bundle = protectedArtifact.mbl;
  const bundleBytes = protectedArtifact.mblBytes ?? encodeModuleBundle(bundle);
  const prefix =
    bundle.canonicalization?.strippedCustomSectionPrefix ??
    SDS_CUSTOM_SECTION_PREFIX;
  const canonical = await computeCanonicalModuleHash(wasmBytes, {
    customSectionPrefix: prefix,
  });
  const parsedEntries = buildParsedEntries(bundle);
  const manifestEntry = findModuleBundleEntry(bundle, "manifest");
  let manifest = null;
  if (manifestEntry) {
    try {
      manifest = decodeBundleManifest(new Uint8Array(manifestEntry.payload ?? []));
    } catch {
      manifest = null;
    }
  }
  const deploymentEntry =
    parsedEntries.find(
      (entry) =>
        entry.entryId === SDS_DEPLOYMENT_ENTRY_ID ||
        entry.sectionName === SDS_DEPLOYMENT_SECTION_NAME,
    ) ?? null;
  return {
    wasmBytes,
    protectedArtifactBytes: protectedArtifact.protectedBytes,
    publicationRecords: protectedArtifact,
    bundleBytes,
    bundle,
    entries: parsedEntries,
    manifest,
    deploymentPlan: deploymentEntry?.decodedDeploymentPlan ?? null,
    customSections,
    canonicalWasmBytes: canonical.canonicalWasmBytes,
    canonicalModuleHash: canonical.hashBytes,
    canonicalModuleHashHex: canonical.hashHex,
  };
}
