import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";

import {
  DefaultInvokeExports,
  DefaultManifestExports,
  DrainPolicy,
  ExternalInterfaceDirection,
  ExternalInterfaceKind,
  InvokeSurface,
  ProtocolRole,
  ProtocolTransportKind,
  RuntimeTarget,
} from "../runtime/constants.js";
import {
  LegIncompatibleCapabilityIds,
  RecommendedCapabilityIds,
  StandaloneWasiCapabilityIds,
} from "../capabilities.js";
import {
  PLG_FILE_IDENTIFIER,
  decodePlgManifest,
  isPlgManifestBuffer,
} from "../manifest/plgCodec.js";
import {
  isPayloadSchemaHashValid,
  payloadSchemaIdentitiesEqual,
} from "../manifest/typeRefs.js";
import {
  PluginFamilyNames,
  pluginFamilyByName,
} from "../manifest/normalize.js";
import { isLegacyWildcardPort } from "./legacyWildcardPorts.js";
import { isDataProxyManifest, validateDataProxyManifest } from "./dataProxyFamily.js";
import { SDS_MANIFEST_SECTION_NAME } from "../bundle/constants.js";
import { readBoundManifestBytes } from "../bundle/codeManifest.js";
import {
  decodeUnsignedLeb128,
  getWasmCustomSections,
  parseWasmModuleSections,
} from "../bundle/wasm.js";
import {
  extractPublicationRecordCollection,
  stripPublicationRecordCollection,
} from "../transport/records.js";

const RecommendedCapabilitySet = new Set(RecommendedCapabilityIds);
const StandaloneWasiCapabilitySet = new Set(StandaloneWasiCapabilityIds);
const RecommendedRuntimeTargets = Object.freeze(Object.values(RuntimeTarget));
const RecommendedRuntimeTargetSet = new Set(RecommendedRuntimeTargets);
const DrainPolicySet = new Set(Object.values(DrainPolicy));
const InvokeSurfaceSet = new Set(Object.values(InvokeSurface));
const ExternalInterfaceDirectionSet = new Set(
  Object.values(ExternalInterfaceDirection),
);
const ExternalInterfaceKindSet = new Set(Object.values(ExternalInterfaceKind));
const ProtocolRoleSet = new Set(Object.values(ProtocolRole));
const ProtocolTransportKindSet = new Set(Object.values(ProtocolTransportKind));
// One entry per runtime leg that has a declaration policy, built from the
// single table in capabilities.js. This used to be a browser-only constant,
// which is why an engine-hosted capability could only ever be described as
// "not available in the browser" — the exact inverse of the truth.
const LegIncompatibleCapabilitySets = Object.freeze(
  Object.fromEntries(
    Object.entries(LegIncompatibleCapabilityIds).map(([leg, ids]) => [
      leg,
      new Set(ids),
    ]),
  ),
);
const StandaloneWasiProtocolTransportKindSet = new Set([
  ProtocolTransportKind.WASI_PIPE,
]);
const IgnoredDirectoryNames = new Set([
  ".git",
  ".hg",
  ".svn",
  ".next",
  ".turbo",
  "build",
  "Build",
  "dist",
  "coverage",
  "node_modules",
  "vendor",
  "docs-html",
  "out",
]);

function createIssue(severity, code, message, location) {
  return { severity, code, message, location };
}

function pushIssue(issues, severity, code, message, location) {
  issues.push(createIssue(severity, code, message, location));
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function hasNonEmptyByteSequence(value) {
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (ArrayBuffer.isView(value)) {
    return value.byteLength > 0;
  }
  return false;
}

function normalizePayloadWireFormatName(value) {
  if (value === undefined || value === null || value === "") {
    return "flatbuffer";
  }
  if (value === 0) {
    return "flatbuffer";
  }
  if (value === 1) {
    return "aligned-binary";
  }
  const normalized = String(value)
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (normalized === "flatbuffer") {
    return "flatbuffer";
  }
  if (normalized === "aligned-binary") {
    return "aligned-binary";
  }
  return null;
}

function validateStringField(issues, value, location, label) {
  if (!isNonEmptyString(value)) {
    pushIssue(issues, "error", "missing-string", `${label} must be a non-empty string.`, location);
    return false;
  }
  return true;
}

/**
 * `pluginFamily` is an ENUM, not a free string.
 *
 * This used to be `validateStringField`, so any spelling passed compliance and
 * `normalizePluginFamily` then silently coerced it to ANALYSIS — the two
 * halves of the same defect. Compliance now enforces the same vocabulary the
 * normalizer refuses on, so a bad family is caught at check time with the
 * valid set named, instead of at load time as a mislabelled module.
 *
 * Ruling: graph/findings/official-harness-shapes.md §4.7 / §8.3
 */
function validatePluginFamilyField(issues, value, location) {
  if (!isNonEmptyString(value)) {
    pushIssue(
      issues,
      "error",
      "missing-string",
      "pluginFamily must be a non-empty string.",
      location,
    );
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (pluginFamilyByName[normalized] === undefined) {
    pushIssue(
      issues,
      "error",
      "unknown-plugin-family",
      `pluginFamily "${value}" is not a member of the plugin family vocabulary. ` +
        `Valid families: ${PluginFamilyNames.join(", ")}. ` +
        `A new family is appended to schemas/PluginManifest.fbs (a projection ` +
        `of the authoritative SDS pluginCategory), never invented in a manifest.`,
      location,
    );
    return false;
  }
  return true;
}

function validateCapabilityEntry(capability, issues, location) {
  if (isNonEmptyString(capability)) {
    return capability;
  }
  if (!capability || typeof capability !== "object" || Array.isArray(capability)) {
    pushIssue(
      issues,
      "error",
      "invalid-capability",
      "Capability entries must be non-empty strings or host capability records.",
      location,
    );
    return null;
  }
  if (!validateStringField(issues, capability.capability, `${location}.capability`, "Capability id")) {
    return null;
  }
  validateOptionalStringField(
    issues,
    capability.scope,
    `${location}.scope`,
    "Capability scope",
  );
  validateOptionalBooleanField(
    issues,
    capability.required,
    `${location}.required`,
    "Capability required",
  );
  validateOptionalStringField(
    issues,
    capability.description,
    `${location}.description`,
    "Capability description",
  );
  return capability.capability;
}

function validateIntegerField(
  issues,
  value,
  location,
  label,
  { min = null, max = null } = {},
) {
  if (!Number.isInteger(value)) {
    pushIssue(issues, "error", "invalid-integer", `${label} must be an integer.`, location);
    return false;
  }
  if (min !== null && value < min) {
    pushIssue(
      issues,
      "error",
      "integer-range",
      `${label} must be greater than or equal to ${min}.`,
      location,
    );
    return false;
  }
  if (max !== null && value > max) {
    pushIssue(
      issues,
      "error",
      "integer-range",
      `${label} must be less than or equal to ${max}.`,
      location,
    );
    return false;
  }
  return true;
}

function validateOptionalIntegerField(
  issues,
  value,
  location,
  label,
  options = {},
) {
  if (value === undefined || value === null) {
    return true;
  }
  return validateIntegerField(issues, value, location, label, options);
}

function validateOptionalBooleanField(issues, value, location, label) {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value !== "boolean") {
    pushIssue(
      issues,
      "error",
      "invalid-boolean",
      `${label} must be a boolean when present.`,
      location,
    );
    return false;
  }
  return true;
}

function validateOptionalStringField(issues, value, location, label) {
  if (value === undefined || value === null) {
    return true;
  }
  return validateStringField(issues, value, location, label);
}

function normalizeProtocolTransportKind(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const normalized = String(value)
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (normalized === "websocket") {
    return ProtocolTransportKind.WS;
  }
  if (normalized === "pipe") {
    return ProtocolTransportKind.WASI_PIPE;
  }
  return normalized;
}

function normalizeProtocolRole(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const normalized = String(value)
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (normalized === "handler") {
    return ProtocolRole.HANDLE;
  }
  return normalized;
}

/* ------------------------------------------------------------------------- *
 * WILDCARD PORT BOUNDARY — ruled 2026-07-29 (P1 `upstream-module-sdk-1`).
 *
 * `acceptsAnyFlatbuffer` is a wildcard: the port declares that it does not know
 * its payload's SDS identity. Both halves of that are real, so the boundary is
 * mechanical, not editorial:
 *
 *  TIER A — PERMITTED, nothing to declare. The manifest PROVES it is
 *    application-blind at the HOST boundary: it declares an `externalInterfaces`
 *    entry of kind `host-service` whose `capability` it also declares in
 *    `capabilities`. Such a port's payload is defined by a HOST OP, not by SDS
 *    (`hostcap/http-request`, `storage-ingest`, `clock`, `random`, `file`,
 *    `flatsql-query`, `p2p-discovery`, `data-source/retrieval`'s polymorphic row
 *    stream). Compiled flows inherit their dependencies' host-service interfaces,
 *    so the flow compiler's OWN synthesized wildcard ports (wildcardPortDefinition)
 *    validate here with no change to compiler output and no artifact hash churn.
 *
 *  TIER B — PERMITTED when justified. A schema-aware module with a genuinely
 *    untyped port declares `acceptedTypeSet.wildcardJustification = {kind, detail,
 *    mediaType?}`, mirroring `sequentialJustification`: closed kind enum, each
 *    kind carrying a predicate this checker enforces, `detail` substantive, and
 *    `mediaType` (foreign/control frames) rejected outright when it is
 *    FlatBuffer/SDS-bearing — you cannot claim "no SDS identity" while carrying
 *    an SDS record.
 *
 *  TIER C — WARNING. The (pluginId, methodId, direction, portId) is in the frozen
 *    legacy ledger (`legacyWildcardPorts.js`): shipped and hash-frozen before this
 *    rule existed. Shrink-only debt, not permission.
 *
 *  TIER D — ERROR `wildcard-port-type`, unchanged. This is what correctly forced
 *    the CCSDS 124 codec (`capabilities: []`, `externalInterfaces: []`, not in the
 *    ledger) to declare typed `$CPS`/`$SPP` ports instead of shipping a wildcard.
 *
 * TWO LIMITS, STATED RATHER THAN HIDDEN:
 *
 *  1. Tier A is MANIFEST-scoped, not port-scoped: one matching host-service
 *     interface permits every wildcard port of every method in that manifest. So
 *     adding a host-service capability is a THIRD exit from the legacy ledger
 *     alongside "declare the type" and "declare a justification", and a product
 *     module that later acquires one stops warning about ports that do carry an
 *     SDS identity. Scoping Tier A to the methods that actually bind the
 *     interface is tracked, not done here.
 *  2. The Tier A proof lives only in the JSON manifest. `externalInterfaces` is
 *     NOT representable in the embedded FlatBuffer manifest (see
 *     `src/manifest/normalize.js`), so a verifier holding only the compiled
 *     `.wasm` cannot reproduce this verdict — `capabilities` is embedded, the
 *     interfaces are not.
 * ------------------------------------------------------------------------- */

export const WildcardJustificationKind = Object.freeze({
  /** Payload is defined by a host capability op, not by SDS. */
  HostBoundaryOpaque: "host-boundary-opaque",
  /** Payload is an external, non-SDS wire format (CSV/TLE/vendor JSON/...). */
  ForeignWireFormat: "foreign-wire-format",
  /** Control frame produced and consumed inside one flow; never persisted. */
  IntraFlowControlFrame: "intra-flow-control-frame",
});

const WildcardJustificationKindSet = new Set(
  Object.values(WildcardJustificationKind),
);

const WildcardJustificationKindsRequiringMediaType = new Set([
  WildcardJustificationKind.ForeignWireFormat,
  WildcardJustificationKind.IntraFlowControlFrame,
]);

const WILDCARD_JUSTIFICATION_MIN_DETAIL_LENGTH = 24;

const MediaTypePattern =
  /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*(?:;[\x20-\x7e]*)?$/;

function mediaTypeCarriesSdsFlatbuffer(mediaType) {
  const value = String(mediaType).toLowerCase();
  return (
    value.includes("flatbuffer") ||
    value.startsWith("application/vnd.sds") ||
    value.startsWith("application/vnd.spacedatastandards")
  );
}

// "I decline to name the format" is the evasion the wildcard rule exists to
// stop, so a justification that claims a FOREIGN wire format must name a
// specific one. A catch-all media type says nothing a bare wildcard did not.
const OpaqueMediaTypes = new Set([
  "*/*",
  "application/*",
  "application/binary",
  "application/octet-stream",
  "application/x-binary",
  "application/unknown",
  "binary/octet-stream",
]);

function mediaTypeIsOpaque(mediaType) {
  const value = String(mediaType).split(";")[0].trim().toLowerCase();
  return OpaqueMediaTypes.has(value);
}

/**
 * TIER A predicate. True when the manifest mechanically proves that its ports
 * face a HOST capability op rather than an SDS identity.
 *
 * @param {unknown} manifest
 * @returns {boolean}
 */
export function manifestDeclaresHostBoundaryBlindness(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return false;
  }
  const interfaces = manifest.externalInterfaces;
  if (!Array.isArray(interfaces)) {
    return false;
  }
  // Capabilities are legal in BOTH forms — a bare id string, or a host
  // capability record — so compare against the normalized id, not the raw
  // entry. Comparing raw made a record-form manifest fail Tier A.
  const declaredCapabilities = (
    Array.isArray(manifest.capabilities) ? manifest.capabilities : []
  )
    .map((capability) =>
      isNonEmptyString(capability)
        ? capability
        : capability &&
            typeof capability === "object" &&
            !Array.isArray(capability) &&
            isNonEmptyString(capability.capability)
          ? capability.capability
          : null,
    )
    .filter((capability) => capability !== null);
  return interfaces.some(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      entry.kind === ExternalInterfaceKind.HOST_SERVICE &&
      isNonEmptyString(entry.capability) &&
      declaredCapabilities.includes(entry.capability),
  );
}

/**
 * TIER B. Validates `acceptedTypeSet.wildcardJustification` and enforces its
 * kind predicate.
 *
 * @returns {boolean} true when the justification permits the wildcard.
 */
function validateWildcardJustification(justification, issues, location, context) {
  const declare =
    'Declare acceptedTypeSet.wildcardJustification = { "kind": <one of ' +
    [...WildcardJustificationKindSet].map((kind) => `"${kind}"`).join(", ") +
    '>, "detail": "<why this payload has no SDS identity>" } (kinds ' +
    `"${WildcardJustificationKind.ForeignWireFormat}" and ` +
    `"${WildcardJustificationKind.IntraFlowControlFrame}" also require "mediaType").`;

  if (
    !justification ||
    typeof justification !== "object" ||
    Array.isArray(justification)
  ) {
    pushIssue(
      issues,
      "error",
      "invalid-wildcard-justification",
      `wildcardJustification must be an object, got ${
        Array.isArray(justification) ? "an array" : typeof justification
      }. ${declare}`,
      `${location}.wildcardJustification`,
    );
    return false;
  }

  let valid = true;
  const { kind, detail, mediaType } = justification;

  if (!WildcardJustificationKindSet.has(kind)) {
    pushIssue(
      issues,
      "error",
      "invalid-wildcard-justification",
      `wildcardJustification.kind ${JSON.stringify(kind)} is not recognised. ${declare}`,
      `${location}.wildcardJustification.kind`,
    );
    valid = false;
  }

  if (
    !isNonEmptyString(detail) ||
    detail.trim().length < WILDCARD_JUSTIFICATION_MIN_DETAIL_LENGTH
  ) {
    pushIssue(
      issues,
      "error",
      "invalid-wildcard-justification",
      "wildcardJustification.detail must be a substantive explanation of at least " +
        `${WILDCARD_JUSTIFICATION_MIN_DETAIL_LENGTH} characters naming the payload this port carries.`,
      `${location}.wildcardJustification.detail`,
    );
    valid = false;
  }

  if (WildcardJustificationKindsRequiringMediaType.has(kind)) {
    if (!isNonEmptyString(mediaType) || !MediaTypePattern.test(mediaType)) {
      pushIssue(
        issues,
        "error",
        "invalid-wildcard-justification",
        `wildcardJustification.kind "${kind}" requires mediaType as a "type/subtype" media type naming the non-SDS payload.`,
        `${location}.wildcardJustification.mediaType`,
      );
      valid = false;
    } else if (mediaTypeCarriesSdsFlatbuffer(mediaType)) {
      pushIssue(
        issues,
        "error",
        "unsupported-wildcard-justification",
        `wildcardJustification.mediaType "${mediaType}" is a FlatBuffer/SDS media type: a port carrying an SDS record must declare that record's concrete identity, not a wildcard.`,
        `${location}.wildcardJustification.mediaType`,
      );
      valid = false;
    } else if (mediaTypeIsOpaque(mediaType)) {
      pushIssue(
        issues,
        "error",
        "unsupported-wildcard-justification",
        `wildcardJustification.mediaType "${mediaType}" is a catch-all: naming the SPECIFIC non-SDS format the port carries is the entire point of this justification kind.`,
        `${location}.wildcardJustification.mediaType`,
      );
      valid = false;
    }
  } else if (mediaType !== undefined) {
    validateOptionalStringField(
      issues,
      mediaType,
      `${location}.wildcardJustification.mediaType`,
      "wildcardJustification mediaType",
    );
  }

  if (
    kind === WildcardJustificationKind.HostBoundaryOpaque &&
    context?.hostBoundaryBlind !== true
  ) {
    pushIssue(
      issues,
      "error",
      "unsupported-wildcard-justification",
      `wildcardJustification.kind "${WildcardJustificationKind.HostBoundaryOpaque}" requires the manifest to declare an externalInterfaces entry of kind "${ExternalInterfaceKind.HOST_SERVICE}" whose capability is also declared in manifest.capabilities.`,
      `${location}.wildcardJustification.kind`,
    );
    valid = false;
  }

  return valid;
}

function validateAllowedType(type, issues, location) {
  if (!type || typeof type !== "object" || Array.isArray(type)) {
    pushIssue(issues, "error", "invalid-type-record", "Allowed type entries must be objects.", location);
    return;
  }
  const wireFormat = normalizePayloadWireFormatName(type.wireFormat);
  if (wireFormat === null) {
    pushIssue(
      issues,
      "error",
      "invalid-wire-format",
      'Allowed type wireFormat must be "flatbuffer" or "aligned-binary".',
      `${location}.wireFormat`,
    );
    return;
  }
  if (!isPayloadSchemaHashValid(type.schemaHash)) {
    pushIssue(
      issues,
      "error",
      "invalid-schema-hash",
      "Allowed type schemaHash must be an even-length hexadecimal string or a byte sequence containing only integers from 0 through 255.",
      `${location}.schemaHash`,
    );
  }
  if (
    isNonEmptyString(type.fileIdentifier) &&
    !/^[\x20-\x7e]{4}$/.test(type.fileIdentifier)
  ) {
    pushIssue(
      issues,
      "error",
      "invalid-file-identifier",
      "Allowed type fileIdentifier must contain exactly four printable ASCII bytes.",
      `${location}.fileIdentifier`,
    );
  }
  if (wireFormat === "aligned-binary") {
    if (type.acceptsAnyFlatbuffer === true) {
      pushIssue(
        issues,
        "error",
        "accepts-any-flatbuffer-format-conflict",
        "acceptsAnyFlatbuffer can only be used with flatbuffer wireFormat.",
        `${location}.acceptsAnyFlatbuffer`,
      );
    }
    if (!isNonEmptyString(type.schemaName)) {
      pushIssue(
        issues,
        "error",
        "missing-aligned-schema-name",
        "Aligned-binary allowed types must declare schemaName.",
        `${location}.schemaName`,
      );
    }
    if (!isNonEmptyString(type.fileIdentifier)) {
      pushIssue(
        issues,
        "error",
        "missing-aligned-file-identifier",
        "Aligned-binary allowed types must declare fileIdentifier.",
        `${location}.fileIdentifier`,
      );
    }
    if (!isNonEmptyString(type.rootTypeName)) {
      pushIssue(
        issues,
        "error",
        "missing-aligned-root-type-name",
        "Aligned-binary allowed types must declare rootTypeName.",
        `${location}.rootTypeName`,
      );
    }
    validateOptionalStringField(
      issues,
      type.schemaVersion,
      `${location}.schemaVersion`,
      "Allowed type schemaVersion",
    );
    validateOptionalIntegerField(
      issues,
      type.fixedStringLength,
      `${location}.fixedStringLength`,
      "Allowed type fixedStringLength",
      { min: 0, max: 0xffff },
    );
    // byteLength DECLARES A FIXED RECORD STRIDE. It is optional, because
    // "aligned-binary" carries two distinct shapes and only one of them has a
    // stride:
    //
    //   fixed record  — byteLength = N: every frame is exactly N bytes, so the
    //                   shared arena can be indexed by stride and the frame size
    //                   is checked against it.
    //   aligned stream — byteLength absent: a variable-length run of bytes that
    //                   must START on requiredAlignment (a size-prefixed
    //                   FlatBuffer segment, a JSON control frame, an opaque byte
    //                   route). There is no stride to declare and inventing one
    //                   would be a false claim.
    //
    // Requiring it made the second shape inexpressible while 149 declarations
    // across the shipped module fleet used exactly that shape — every flow that
    // contained one failed `flow check` with "byteLength must be an integer".
    // requiredAlignment stays MANDATORY: it is the property that makes the
    // frame placeable in the arena at all.
    validateOptionalIntegerField(
      issues,
      type.byteLength,
      `${location}.byteLength`,
      "Aligned-binary allowed type byteLength",
      { min: 1, max: 0xffffffff },
    );
    const alignmentValid = validateIntegerField(
      issues,
      type.requiredAlignment,
      `${location}.requiredAlignment`,
      "Aligned-binary allowed type requiredAlignment",
      { min: 1, max: 0xffff },
    );
    if (
      alignmentValid &&
      !Number.isInteger(Math.log2(type.requiredAlignment))
    ) {
      pushIssue(
        issues,
        "error",
        "invalid-aligned-layout",
        "Aligned-binary requiredAlignment must be a power of two.",
        `${location}.requiredAlignment`,
      );
    }
    return;
  }
  if (type.acceptsAnyFlatbuffer === true) {
    return;
  }
  if (
    !isNonEmptyString(type.schemaName) &&
    !isNonEmptyString(type.fileIdentifier) &&
    !hasNonEmptyByteSequence(type.schemaHash)
  ) {
    pushIssue(
      issues,
      "error",
      "missing-type-identity",
      "Allowed type must declare at least one stable identity field: schemaName, fileIdentifier, or schemaHash.",
      location,
    );
  }
  if (!isNonEmptyString(type.schemaName)) {
    pushIssue(
      issues,
      "error",
      "missing-canonical-schema-name",
      "Canonical FlatBuffer allowed types must declare schemaName.",
      `${location}.schemaName`,
    );
  }
  if (!isNonEmptyString(type.fileIdentifier)) {
    pushIssue(
      issues,
      "error",
      "missing-canonical-file-identifier",
      "Canonical FlatBuffer allowed types must declare fileIdentifier.",
      `${location}.fileIdentifier`,
    );
  }
  if (!isNonEmptyString(type.rootTypeName)) {
    pushIssue(
      issues,
      "error",
      "missing-canonical-root-type-name",
      "Canonical FlatBuffer allowed types must declare rootTypeName.",
      `${location}.rootTypeName`,
    );
  }
  validateOptionalStringField(
    issues,
    type.schemaVersion,
    `${location}.schemaVersion`,
    "Allowed type schemaVersion",
  );
  validateOptionalIntegerField(
    issues,
    type.fixedStringLength,
    `${location}.fixedStringLength`,
    "Allowed type fixedStringLength",
    { min: 0, max: 0xffff },
  );
  validateOptionalIntegerField(
    issues,
    type.byteLength,
    `${location}.byteLength`,
    "Allowed type byteLength",
    { min: 0, max: 0xffffffff },
  );
  validateOptionalIntegerField(
    issues,
    type.requiredAlignment,
    `${location}.requiredAlignment`,
    "Allowed type requiredAlignment",
    { min: 0, max: 0xffff },
  );
}

function validateAcceptedTypeSet(typeSet, issues, location, context) {
  if (!typeSet || typeof typeSet !== "object" || Array.isArray(typeSet)) {
    pushIssue(issues, "error", "invalid-type-set", "Accepted type sets must be objects.", location);
    return;
  }
  validateStringField(issues, typeSet.setId, `${location}.setId`, "Accepted type set setId");
  if (!Array.isArray(typeSet.allowedTypes) || typeSet.allowedTypes.length === 0) {
    pushIssue(
      issues,
      "error",
      "missing-allowed-types",
      "Accepted type sets must declare one or more allowedTypes.",
      `${location}.allowedTypes`,
    );
    return;
  }
  typeSet.allowedTypes.forEach((allowedType, index) => {
    validateAllowedType(allowedType, issues, `${location}.allowedTypes[${index}]`);
  });

  const canonicalTypes = [];
  const alignedTypes = [];
  const wildcardTypes = [];

  typeSet.allowedTypes.forEach((allowedType, index) => {
    const wireFormat = normalizePayloadWireFormatName(allowedType?.wireFormat);
    if (wireFormat === "aligned-binary") {
      alignedTypes.push({ allowedType, index });
      return;
    }
    if (wireFormat === "flatbuffer" && allowedType?.acceptsAnyFlatbuffer === true) {
      wildcardTypes.push({ allowedType, index });
      return;
    }
    if (wireFormat === "flatbuffer") {
      canonicalTypes.push({ allowedType, index });
    }
  });

  const declaredWireFormats =
    typeSet.allowedWireFormats ??
    typeSet.allowed_wire_formats ??
    typeSet.ALLOWED_WIRE_FORMATS;
  if (declaredWireFormats !== undefined) {
    const normalized = Array.isArray(declaredWireFormats)
      ? declaredWireFormats.map(normalizePayloadWireFormatName)
      : [];
    const unique = new Set(normalized);
    if (
      !Array.isArray(declaredWireFormats) ||
      normalized.some((value) => value === null) ||
      normalized.length !== 2 ||
      unique.size !== 2 ||
      !unique.has("flatbuffer") ||
      !unique.has("aligned-binary")
    ) {
      pushIssue(
        issues,
        "error",
        "allowed-wire-formats-mismatch",
        "acceptedTypeSet.allowedWireFormats, when present, must declare exactly flatbuffer and aligned-binary to match the required type pair.",
        `${location}.allowedWireFormats`,
      );
    }
  }

  if (wildcardTypes.length > 0) {
    // See "WILDCARD PORT BOUNDARY" above: Tier A permitted, Tier B justified,
    // Tier C frozen legacy debt (warning), Tier D error.
    const hostBoundaryBlind = context?.hostBoundaryBlind === true;
    const hasJustification = typeSet.wildcardJustification !== undefined;
    let permitted = hostBoundaryBlind;

    if (hasJustification) {
      // A declared justification is ALWAYS validated, even when Tier A would
      // have permitted the wildcard anyway — a malformed one is an error, never
      // a silent pass.
      permitted =
        validateWildcardJustification(
          typeSet.wildcardJustification,
          issues,
          location,
          context,
        ) || permitted;
    }

    if (!permitted) {
      const legacy =
        context?.allowLegacyWildcards !== false &&
        isLegacyWildcardPort(
          context?.pluginId,
          context?.methodId,
          context?.direction,
          context?.portId,
        );
      wildcardTypes.forEach(({ index }) => {
        if (legacy) {
          pushIssue(
            issues,
            "warning",
            "legacy-wildcard-port-type",
            `Port "${context?.portId}" carries a wildcard (acceptsAnyFlatbuffer) that was frozen into a shipped artifact before the wildcard-port boundary landed. It is grandfathered, not permitted: declare the concrete SDS identity, or declare acceptedTypeSet.wildcardJustification, at the next rebuild.`,
            `${location}.allowedTypes[${index}]`,
          );
          return;
        }
        pushIssue(
          issues,
          "error",
          "wildcard-port-type",
          "PLG input and output ports must declare one concrete SDS identity with canonical and aligned-binary peers; acceptsAnyFlatbuffer is not permitted.",
          `${location}.allowedTypes[${index}]`,
        );
      });
    }
  }

  if (canonicalTypes.length === 0 && alignedTypes.length > 0) {
    alignedTypes.forEach(({ index }) => {
      pushIssue(
        issues,
        "error",
        "missing-flatbuffer-fallback",
        "Aligned-binary allowed types must be paired with a canonical FlatBuffer peer for the same SDS identity in the same acceptedTypeSet.",
        `${location}.allowedTypes[${index}]`,
      );
    });
  }

  // THE ALIGNED PEER IS AN OPTIMIZATION, NOT A CONFORMANCE OBLIGATION.
  //
  // An aligned-binary type asserts a FIXED layout, and `byteLength` is not
  // descriptive metadata about it — it is the exact frame size the compiled
  // router enforces (flow_runtime.cpp route_output rejects any frame where
  // `out.length != edge.aligned_byte_length`). Most SDS records are
  // variable-length: $OEM carries EPHEMERIS_DATA_BLOCK[], $OMM/$OCM/$OBD/$ACW
  // are likewise unbounded. There is no honest number to write for them.
  // Writing one anyway is a lie the runtime enforces; writing 0 produces an
  // edge that rejects every frame it is given.
  //
  // Requiring an aligned peer on EVERY canonical type therefore forced every
  // hand-written manifest to declare a layout it could not honour, and then
  // failed it for declaring it incompletely — which is why no shipped manifest
  // in space-data-network-modules passed. (The declarations were inert anyway:
  // the flow compiler only sets alignedEligible when BOTH ends supply a
  // complete layout, so every OD app edge already compiled alignedEligible
  // false.)
  //
  // Ruled: a canonical-only accepted type set is LEGAL. Declaring the aligned
  // peer is opt-in, and once declared it must be COMPLETE — byteLength and a
  // power-of-two requiredAlignment, both still errors above. The converse
  // stays an error too: an aligned type without a canonical fallback has no
  // way to cross a boundary that cannot take the shared arena.
  if (alignedTypes.length === 0 && canonicalTypes.length > 0) {
    canonicalTypes.forEach(({ index }) => {
      pushIssue(
        issues,
        "warning",
        "no-aligned-peer",
        "Canonical FlatBuffer allowed type declares no aligned-binary peer, so this port never takes the shared-arena zero-copy route. That is correct for a variable-length record; declare the peer (with its exact byteLength) only if the record has a FIXED aligned layout.",
        `${location}.allowedTypes[${index}]`,
      );
    });
  }

  if (canonicalTypes.length > 1 || alignedTypes.length > 1) {
    pushIssue(
      issues,
      "error",
      "invalid-representation-pair-count",
      "Each accepted type set must contain exactly one canonical FlatBuffer type and one aligned-binary peer.",
      `${location}.allowedTypes`,
    );
  }

  if (canonicalTypes.length === 1 && alignedTypes.length === 1) {
    const canonicalType = canonicalTypes[0].allowedType;
    const alignedType = alignedTypes[0].allowedType;
    if (!payloadSchemaIdentitiesEqual(canonicalType, alignedType)) {
      pushIssue(
        issues,
        "error",
        "paired-type-identity-mismatch",
        "Canonical FlatBuffer and aligned-binary peers must declare identical schemaName, fileIdentifier, rootTypeName, and schemaVersion/schemaHash when present.",
        location,
      );
    }
  }
}

function validatePort(port, issues, location, label, context) {
  if (!port || typeof port !== "object" || Array.isArray(port)) {
    pushIssue(issues, "error", "invalid-port", `${label} entries must be objects.`, location);
    return;
  }
  validateStringField(issues, port.portId, `${location}.portId`, `${label} portId`);
  if (!Array.isArray(port.acceptedTypeSets) || port.acceptedTypeSets.length === 0) {
    pushIssue(
      issues,
      "error",
      "missing-accepted-type-sets",
      `${label} must declare one or more acceptedTypeSets.`,
      `${location}.acceptedTypeSets`,
    );
  } else {
    if (port.acceptedTypeSets.length !== 1) {
      pushIssue(
        issues,
        "error",
        "invalid-accepted-type-set-count",
        `${label} must declare exactly one acceptedTypeSet containing its canonical and aligned-binary representation pair.`,
        `${location}.acceptedTypeSets`,
      );
    }
    port.acceptedTypeSets.forEach((typeSet, index) => {
      validateAcceptedTypeSet(
        typeSet,
        issues,
        `${location}.acceptedTypeSets[${index}]`,
        { ...context, portId: port.portId },
      );
    });
  }
  const minStreamsValid = validateIntegerField(
    issues,
    port.minStreams,
    `${location}.minStreams`,
    `${label} minStreams`,
    { min: 0 },
  );
  const maxStreamsValid = validateIntegerField(
    issues,
    port.maxStreams,
    `${location}.maxStreams`,
    `${label} maxStreams`,
    { min: 0 },
  );
  if (minStreamsValid && maxStreamsValid && port.maxStreams < port.minStreams) {
    pushIssue(
      issues,
      "error",
      "stream-range",
      `${label} maxStreams must be greater than or equal to minStreams.`,
      location,
    );
  }
  if (typeof port.required !== "boolean") {
    pushIssue(issues, "error", "invalid-required-flag", `${label} required must be a boolean.`, `${location}.required`);
  }
}

function validateExternalInterface(externalInterface, issues, location, declaredCapabilities) {
  if (!externalInterface || typeof externalInterface !== "object" || Array.isArray(externalInterface)) {
    pushIssue(
      issues,
      "error",
      "invalid-external-interface",
      "externalInterfaces entries must be objects.",
      location,
    );
    return;
  }
  validateStringField(
    issues,
    externalInterface.interfaceId,
    `${location}.interfaceId`,
    "External interface interfaceId",
  );
  if (!isNonEmptyString(externalInterface.kind)) {
    pushIssue(issues, "error", "missing-interface-kind", "External interface kind must be a non-empty string.", `${location}.kind`);
  } else if (!ExternalInterfaceKindSet.has(externalInterface.kind)) {
    pushIssue(
      issues,
      "warning",
      "unknown-interface-kind",
      `External interface kind "${externalInterface.kind}" is not in the canonical SDN interface kind set.`,
      `${location}.kind`,
    );
  }
  if (!isNonEmptyString(externalInterface.direction)) {
    pushIssue(
      issues,
      "error",
      "missing-interface-direction",
      "External interface direction must be a non-empty string.",
      `${location}.direction`,
    );
  } else if (!ExternalInterfaceDirectionSet.has(externalInterface.direction)) {
    pushIssue(
      issues,
      "error",
      "invalid-interface-direction",
      `External interface direction "${externalInterface.direction}" is invalid.`,
      `${location}.direction`,
    );
  }
  if (!isNonEmptyString(externalInterface.capability)) {
    pushIssue(
      issues,
      "warning",
      "missing-interface-capability",
      "External interface should declare the coarse capability it consumes.",
      `${location}.capability`,
    );
  } else if (Array.isArray(declaredCapabilities) && !declaredCapabilities.includes(externalInterface.capability)) {
    pushIssue(
      issues,
      "error",
      "undeclared-interface-capability",
      `External interface capability "${externalInterface.capability}" is not declared in manifest.capabilities.`,
      `${location}.capability`,
    );
  }
}

function validateTimer(timer, issues, location, methodLookup, declaredCapabilities) {
  if (!timer || typeof timer !== "object" || Array.isArray(timer)) {
    pushIssue(issues, "error", "invalid-timer", "Timer entries must be objects.", location);
    return;
  }
  const timerIdValid = validateStringField(
    issues,
    timer.timerId,
    `${location}.timerId`,
    "Timer timerId",
  );
  const methodIdValid = validateStringField(
    issues,
    timer.methodId,
    `${location}.methodId`,
    "Timer methodId",
  );
  let method = null;
  if (methodIdValid) {
    method = methodLookup.get(timer.methodId) ?? null;
    if (!method) {
      pushIssue(
        issues,
        "error",
        "unknown-timer-method",
        `Timer "${timer.timerId ?? "timer"}" references unknown method "${timer.methodId}".`,
        `${location}.methodId`,
      );
    }
  }
  if (timer.inputPortId !== undefined && timer.inputPortId !== null) {
    if (!isNonEmptyString(timer.inputPortId)) {
      pushIssue(
        issues,
        "error",
        "invalid-timer-input-port",
        "Timer inputPortId must be a non-empty string when present.",
        `${location}.inputPortId`,
      );
    } else if (
      method &&
      !method.inputPorts.some((port) => port?.portId === timer.inputPortId)
    ) {
      pushIssue(
        issues,
        "error",
        "unknown-timer-input-port",
        `Timer "${timer.timerId ?? "timer"}" references unknown input port "${timer.inputPortId}" on method "${timer.methodId}".`,
        `${location}.inputPortId`,
      );
    }
  }
  if (timer.defaultIntervalMs !== undefined) {
    validateIntegerField(
      issues,
      timer.defaultIntervalMs,
      `${location}.defaultIntervalMs`,
      "Timer defaultIntervalMs",
      { min: 0 },
    );
  }
  if (
    timerIdValid &&
    Array.isArray(declaredCapabilities) &&
    !declaredCapabilities.includes("timers")
  ) {
    pushIssue(
      issues,
      "error",
      "undeclared-timer-capability",
      `Timer "${timer.timerId}" requires the "timers" capability to be declared in manifest.capabilities.`,
      location,
    );
  }
}

function validateProtocol(protocol, issues, location, methodLookup, declaredCapabilities) {
  if (!protocol || typeof protocol !== "object" || Array.isArray(protocol)) {
    pushIssue(
      issues,
      "error",
      "invalid-protocol",
      "Protocol entries must be objects.",
      location,
    );
    return;
  }
  const protocolIdValid = validateStringField(
    issues,
    protocol.protocolId,
    `${location}.protocolId`,
    "Protocol protocolId",
  );
  const methodIdValid = validateStringField(
    issues,
    protocol.methodId,
    `${location}.methodId`,
    "Protocol methodId",
  );
  let method = null;
  if (methodIdValid) {
    method = methodLookup.get(protocol.methodId) ?? null;
    if (!method) {
      pushIssue(
        issues,
        "error",
        "unknown-protocol-method",
        `Protocol "${protocol.protocolId ?? "protocol"}" references unknown method "${protocol.methodId}".`,
        `${location}.methodId`,
      );
    }
  }
  if (protocol.inputPortId !== undefined && protocol.inputPortId !== null) {
    if (!isNonEmptyString(protocol.inputPortId)) {
      pushIssue(
        issues,
        "error",
        "invalid-protocol-input-port",
        "Protocol inputPortId must be a non-empty string when present.",
        `${location}.inputPortId`,
      );
    } else if (
      method &&
      !method.inputPorts.some((port) => port?.portId === protocol.inputPortId)
    ) {
      pushIssue(
        issues,
        "error",
        "unknown-protocol-input-port",
        `Protocol "${protocol.protocolId ?? "protocol"}" references unknown input port "${protocol.inputPortId}" on method "${protocol.methodId}".`,
        `${location}.inputPortId`,
      );
    }
  }
  if (protocol.outputPortId !== undefined && protocol.outputPortId !== null) {
    if (!isNonEmptyString(protocol.outputPortId)) {
      pushIssue(
        issues,
        "error",
        "invalid-protocol-output-port",
        "Protocol outputPortId must be a non-empty string when present.",
        `${location}.outputPortId`,
      );
    } else if (
      method &&
      !method.outputPorts.some((port) => port?.portId === protocol.outputPortId)
    ) {
      pushIssue(
        issues,
        "error",
        "unknown-protocol-output-port",
        `Protocol "${protocol.protocolId ?? "protocol"}" references unknown output port "${protocol.outputPortId}" on method "${protocol.methodId}".`,
        `${location}.outputPortId`,
      );
    }
  }
  const wireIdValid = validateStringField(
    issues,
    protocol.wireId,
    `${location}.wireId`,
    "Protocol wireId",
  );
  const normalizedTransportKind = normalizeProtocolTransportKind(
    protocol.transportKind,
  );
  if (!validateStringField(
    issues,
    protocol.transportKind,
    `${location}.transportKind`,
    "Protocol transportKind",
  )) {
    // already reported
  } else if (!ProtocolTransportKindSet.has(normalizedTransportKind)) {
    pushIssue(
      issues,
      "error",
      "unknown-protocol-transport-kind",
      `Protocol "${protocol.protocolId ?? "protocol"}" transportKind must be one of: ${Array.from(ProtocolTransportKindSet).join(", ")}.`,
      `${location}.transportKind`,
    );
  }
  const normalizedRole = normalizeProtocolRole(protocol.role);
  if (!validateStringField(
    issues,
    protocol.role,
    `${location}.role`,
    "Protocol role",
  )) {
    // already reported
  } else if (!ProtocolRoleSet.has(normalizedRole)) {
    pushIssue(
      issues,
      "error",
      "unknown-protocol-role",
      `Protocol "${protocol.protocolId ?? "protocol"}" role must be one of: ${Array.from(ProtocolRoleSet).join(", ")}.`,
      `${location}.role`,
    );
  }
  validateOptionalStringField(
    issues,
    protocol.specUri,
    `${location}.specUri`,
    "Protocol specUri",
  );
  validateOptionalStringField(
    issues,
    protocol.discoveryKey,
    `${location}.discoveryKey`,
    "Protocol discoveryKey",
  );
  validateOptionalBooleanField(
    issues,
    protocol.autoInstall,
    `${location}.autoInstall`,
    "Protocol autoInstall",
  );
  validateOptionalBooleanField(
    issues,
    protocol.advertise,
    `${location}.advertise`,
    "Protocol advertise",
  );
  validateOptionalBooleanField(
    issues,
    protocol.requireSecureTransport,
    `${location}.requireSecureTransport`,
    "Protocol requireSecureTransport",
  );
  validateOptionalIntegerField(
    issues,
    protocol.defaultPort,
    `${location}.defaultPort`,
    "Protocol defaultPort",
    { min: 0, max: 65535 },
  );
  if (
    protocolIdValid &&
    Array.isArray(declaredCapabilities) &&
    !declaredCapabilities.includes("protocol_handle") &&
    !declaredCapabilities.includes("protocol_dial")
  ) {
    pushIssue(
      issues,
      "error",
      "undeclared-protocol-capability",
      `Protocol "${protocol.protocolId}" requires "protocol_handle" or "protocol_dial" to be declared in manifest.capabilities.`,
      location,
    );
  }
  if (
    protocolIdValid &&
    normalizedRole &&
    (normalizedRole === ProtocolRole.HANDLE ||
      normalizedRole === ProtocolRole.BOTH) &&
    Array.isArray(declaredCapabilities) &&
    !declaredCapabilities.includes("protocol_handle")
  ) {
    pushIssue(
      issues,
      "error",
      "missing-handle-protocol-capability",
      `Protocol "${protocol.protocolId}" with role "${normalizedRole}" requires the "protocol_handle" capability.`,
      location,
    );
  }
  if (
    protocolIdValid &&
    normalizedRole &&
    (normalizedRole === ProtocolRole.DIAL ||
      normalizedRole === ProtocolRole.BOTH) &&
    Array.isArray(declaredCapabilities) &&
    !declaredCapabilities.includes("protocol_dial")
  ) {
    pushIssue(
      issues,
      "error",
      "missing-dial-protocol-capability",
      `Protocol "${protocol.protocolId}" with role "${normalizedRole}" requires the "protocol_dial" capability.`,
      location,
    );
  }
  if (
    protocol.advertise === true &&
    normalizedRole === ProtocolRole.DIAL
  ) {
    pushIssue(
      issues,
      "error",
      "protocol-advertise-role-conflict",
      `Protocol "${protocol.protocolId ?? "protocol"}" cannot advertise when role is "dial".`,
      `${location}.advertise`,
    );
  }
  if (
    normalizedTransportKind === ProtocolTransportKind.LIBP2P &&
    Array.isArray(declaredCapabilities) &&
    !declaredCapabilities.includes("ipfs")
  ) {
    pushIssue(
      issues,
      "error",
      "missing-ipfs-capability",
      `Protocol "${protocol.protocolId ?? "protocol"}" with transportKind "libp2p" requires the "ipfs" capability.`,
      location,
    );
  }
  if (
    wireIdValid &&
    normalizedTransportKind === ProtocolTransportKind.WS &&
    protocol.defaultPort === 443 &&
    protocol.requireSecureTransport !== true
  ) {
    pushIssue(
      issues,
      "warning",
      "insecure-secure-port-hint",
      `Protocol "${protocol.protocolId ?? "protocol"}" uses defaultPort 443 without requireSecureTransport=true.`,
      `${location}.defaultPort`,
    );
  }
}

function validateRuntimeTargets(runtimeTargets, declaredCapabilities, issues, sourceName) {
  if (runtimeTargets === undefined) {
    return;
  }
  if (!Array.isArray(runtimeTargets)) {
    pushIssue(
      issues,
      "error",
      "invalid-runtime-targets",
      "manifest.runtimeTargets must be an array of non-empty strings when present.",
      `${sourceName}.runtimeTargets`,
    );
    return;
  }
  const seenTargets = new Set();
  for (const target of runtimeTargets) {
    if (!isNonEmptyString(target)) {
      pushIssue(
        issues,
        "error",
        "invalid-runtime-target",
        "Runtime target entries must be non-empty strings.",
        `${sourceName}.runtimeTargets`,
      );
      continue;
    }
    if (seenTargets.has(target)) {
      pushIssue(
        issues,
        "warning",
        "duplicate-runtime-target",
        `Runtime target "${target}" is declared more than once.`,
        `${sourceName}.runtimeTargets`,
      );
      continue;
    }
    seenTargets.add(target);
    if (!RecommendedRuntimeTargetSet.has(target)) {
      pushIssue(
        issues,
        "warning",
        "noncanonical-runtime-target",
        `Runtime target "${target}" is not in the current canonical runtime target set.`,
        `${sourceName}.runtimeTargets`,
      );
    }
  }
  if (Array.isArray(declaredCapabilities)) {
    // Check EVERY declared leg that has a policy, not just the browser. An
    // engine-hosted capability (scene_access/entity_access/render_hooks) is
    // browser-ONLY, so the conflict it can raise is against `wasmedge`.
    for (const target of seenTargets) {
      const incompatible = LegIncompatibleCapabilitySets[target];
      if (!incompatible) {
        continue;
      }
      for (const capability of declaredCapabilities) {
        if (!incompatible.has(capability)) {
          continue;
        }
        pushIssue(
          issues,
          "error",
          "capability-runtime-conflict",
          `Capability "${capability}" is not available in the canonical ${target} runtime target.`,
          `${sourceName}.capabilities`,
        );
      }
    }
  }
}

function validateStandaloneWasiTarget(
  manifest,
  normalizedInvokeSurfaces,
  declaredCapabilities,
  issues,
  sourceName,
) {
  const runtimeTargets = Array.isArray(manifest?.runtimeTargets)
    ? manifest.runtimeTargets
    : [];
  if (!runtimeTargets.includes(RuntimeTarget.WASI)) {
    return;
  }

  if (!normalizedInvokeSurfaces.includes(InvokeSurface.COMMAND)) {
    pushIssue(
      issues,
      "error",
      "missing-wasi-command-surface",
      'Artifacts targeting the canonical "wasi" runtime must declare the "command" invoke surface so they can run as standalone WASI programs without host wrappers.',
      `${sourceName}.invokeSurfaces`,
    );
  }

  if (Array.isArray(declaredCapabilities)) {
    for (const capability of declaredCapabilities) {
      if (!StandaloneWasiCapabilitySet.has(capability)) {
        pushIssue(
          issues,
          "error",
          "capability-wasi-standalone-conflict",
          `Capability "${capability}" is not available to a standalone WASI artifact without host wrappers.`,
          `${sourceName}.capabilities`,
        );
      }
    }
  }

  if (!Array.isArray(manifest?.protocols)) {
    return;
  }
  manifest.protocols.forEach((protocol, index) => {
    const normalizedTransportKind = normalizeProtocolTransportKind(
      protocol?.transportKind,
    );
    if (
      normalizedTransportKind &&
      !StandaloneWasiProtocolTransportKindSet.has(normalizedTransportKind)
    ) {
      pushIssue(
        issues,
        "error",
        "protocol-wasi-standalone-conflict",
        `Protocol "${protocol?.protocolId ?? "protocol"}" uses transportKind "${protocol?.transportKind}", which requires a host wrapper rather than a standalone WASI runtime.`,
        `${sourceName}.protocols[${index}].transportKind`,
      );
    }
  });
}

function validateInvokeSurfaces(invokeSurfaces, issues, sourceName) {
  if (invokeSurfaces === undefined) {
    return [];
  }
  if (!Array.isArray(invokeSurfaces)) {
    pushIssue(
      issues,
      "error",
      "invalid-invoke-surfaces",
      "manifest.invokeSurfaces must be an array of non-empty strings when present.",
      `${sourceName}.invokeSurfaces`,
    );
    return [];
  }

  const seen = new Set();
  const normalized = [];
  for (const surface of invokeSurfaces) {
    if (!isNonEmptyString(surface)) {
      pushIssue(
        issues,
        "error",
        "invalid-invoke-surface",
        "Invoke surface entries must be non-empty strings.",
        `${sourceName}.invokeSurfaces`,
      );
      continue;
    }
    if (!InvokeSurfaceSet.has(surface)) {
      pushIssue(
        issues,
        "error",
        "unknown-invoke-surface",
        `Invoke surface "${surface}" is invalid.`,
        `${sourceName}.invokeSurfaces`,
      );
      continue;
    }
    if (seen.has(surface)) {
      pushIssue(
        issues,
        "warning",
        "duplicate-invoke-surface",
        `Invoke surface "${surface}" is declared more than once.`,
        `${sourceName}.invokeSurfaces`,
      );
      continue;
    }
    seen.add(surface);
    normalized.push(surface);
  }
  return normalized;
}

function validateFlowGraph(manifest, issues, sourceName) {
  const arrayFields = [
    ["flowNodes", "invalid-flow-nodes-array"],
    ["flowEdges", "invalid-flow-edges-array"],
    ["flowTriggers", "invalid-flow-triggers-array"],
    ["flowTriggerBindings", "invalid-flow-trigger-bindings-array"],
  ];
  for (const [field, code] of arrayFields) {
    if (manifest[field] !== undefined && !Array.isArray(manifest[field])) {
      pushIssue(
        issues,
        "error",
        code,
        `manifest.${field} must be an array when present.`,
        `${sourceName}.${field}`,
      );
    }
  }

  const nodeIds = new Set();
  for (const [index, node] of (Array.isArray(manifest.flowNodes)
    ? manifest.flowNodes
    : []).entries()) {
    const location = `${sourceName}.flowNodes[${index}]`;
    if (!node || typeof node !== "object" || Array.isArray(node)) {
      pushIssue(issues, "error", "invalid-flow-node", "Flow nodes must be objects.", location);
      continue;
    }
    if (!isNonEmptyString(node.nodeId) || !isNonEmptyString(node.pluginId)) {
      pushIssue(
        issues,
        "error",
        "invalid-flow-node",
        "Flow nodes must declare non-empty nodeId and pluginId fields.",
        location,
      );
      continue;
    }
    if (nodeIds.has(node.nodeId)) {
      pushIssue(
        issues,
        "error",
        "duplicate-flow-node-id",
        `Duplicate flow node id "${node.nodeId}".`,
        `${location}.nodeId`,
      );
    }
    nodeIds.add(node.nodeId);
  }

  for (const [index, edge] of (Array.isArray(manifest.flowEdges)
    ? manifest.flowEdges
    : []).entries()) {
    const location = `${sourceName}.flowEdges[${index}]`;
    if (
      !edge ||
      typeof edge !== "object" ||
      Array.isArray(edge) ||
      !isNonEmptyString(edge.fromNodeId) ||
      !isNonEmptyString(edge.fromPortId) ||
      !isNonEmptyString(edge.toNodeId) ||
      !isNonEmptyString(edge.toPortId)
    ) {
      pushIssue(
        issues,
        "error",
        "invalid-flow-edge",
        "Flow edges must declare non-empty fromNodeId, fromPortId, toNodeId, and toPortId fields.",
        location,
      );
    }
    for (const field of ["fromNodeId", "toNodeId"]) {
      if (isNonEmptyString(edge?.[field]) && !nodeIds.has(edge[field])) {
        pushIssue(
          issues,
          "error",
          "unknown-flow-node",
          `Flow edge references unknown node "${edge[field]}".`,
          `${location}.${field}`,
        );
      }
    }
  }

  const triggerIds = new Set();
  for (const [index, trigger] of (Array.isArray(manifest.flowTriggers)
    ? manifest.flowTriggers
    : []).entries()) {
    const location = `${sourceName}.flowTriggers[${index}]`;
    if (
      !trigger ||
      typeof trigger !== "object" ||
      Array.isArray(trigger) ||
      !isNonEmptyString(trigger.triggerId)
    ) {
      pushIssue(
        issues,
        "error",
        "invalid-flow-trigger",
        "Flow triggers must declare a non-empty triggerId.",
        location,
      );
      continue;
    }
    if (triggerIds.has(trigger.triggerId)) {
      pushIssue(
        issues,
        "error",
        "duplicate-flow-trigger-id",
        `Duplicate flow trigger id "${trigger.triggerId}".`,
        `${location}.triggerId`,
      );
    }
    triggerIds.add(trigger.triggerId);
  }

  for (const [index, binding] of (Array.isArray(manifest.flowTriggerBindings)
    ? manifest.flowTriggerBindings
    : []).entries()) {
    const location = `${sourceName}.flowTriggerBindings[${index}]`;
    if (
      !binding ||
      typeof binding !== "object" ||
      Array.isArray(binding) ||
      !isNonEmptyString(binding.triggerId) ||
      !isNonEmptyString(binding.targetNodeId) ||
      !isNonEmptyString(binding.targetPortId)
    ) {
      pushIssue(
        issues,
        "error",
        "invalid-flow-trigger-binding",
        "Flow trigger bindings must declare non-empty triggerId, targetNodeId, and targetPortId fields.",
        location,
      );
    }
    if (
      isNonEmptyString(binding?.triggerId) &&
      !triggerIds.has(binding.triggerId)
    ) {
      pushIssue(
        issues,
        "error",
        "unknown-flow-trigger",
        `Flow trigger binding references unknown trigger "${binding.triggerId}".`,
        `${location}.triggerId`,
      );
    }
    if (
      isNonEmptyString(binding?.targetNodeId) &&
      !nodeIds.has(binding.targetNodeId)
    ) {
      pushIssue(
        issues,
        "error",
        "unknown-flow-node",
        `Flow trigger binding references unknown node "${binding.targetNodeId}".`,
        `${location}.targetNodeId`,
      );
    }
  }
}

export function validatePluginManifest(manifest, options = {}) {
  const { sourceName = "manifest", allowLegacyWildcards = true } = options;
  const issues = [];

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    pushIssue(issues, "error", "invalid-manifest", "Manifest must be a JSON object.", sourceName);
    return buildComplianceReport({
      sourceName,
      manifest,
      issues,
      exportNames: [],
      checkedArtifact: false,
    });
  }

  // Wildcard-port boundary context: resolved once per manifest, carried down to
  // every acceptedTypeSet. See "WILDCARD PORT BOUNDARY" above.
  const wildcardContext = Object.freeze({
    pluginId: manifest.pluginId,
    hostBoundaryBlind: manifestDeclaresHostBoundaryBlindness(manifest),
    allowLegacyWildcards: allowLegacyWildcards !== false,
  });

  validateStringField(issues, manifest.pluginId, `${sourceName}.pluginId`, "pluginId");
  validateStringField(issues, manifest.name, `${sourceName}.name`, "name");
  validateStringField(issues, manifest.version, `${sourceName}.version`, "version");
  validatePluginFamilyField(issues, manifest.pluginFamily, `${sourceName}.pluginFamily`);

  const rawDeclaredCapabilities = manifest.capabilities;
  let declaredCapabilities = null;
  if (!Array.isArray(rawDeclaredCapabilities)) {
    pushIssue(
      issues,
      "warning",
      "missing-capabilities-array",
      "manifest.capabilities should be present as an explicit array, even when empty.",
      `${sourceName}.capabilities`,
    );
  } else {
    declaredCapabilities = [];
    const seenCapabilities = new Set();
    rawDeclaredCapabilities.forEach((capability, index) => {
      const normalizedCapability = validateCapabilityEntry(
        capability,
        issues,
        `${sourceName}.capabilities[${index}]`,
      );
      if (!normalizedCapability) {
        return;
      }
      declaredCapabilities.push(normalizedCapability);
      if (seenCapabilities.has(normalizedCapability)) {
        pushIssue(
          issues,
          "warning",
          "duplicate-capability",
          `Capability "${normalizedCapability}" is declared more than once.`,
          `${sourceName}.capabilities`,
        );
        return;
      }
      seenCapabilities.add(normalizedCapability);
      if (!RecommendedCapabilitySet.has(normalizedCapability)) {
        pushIssue(
          issues,
          "warning",
          "noncanonical-capability",
          `Capability "${normalizedCapability}" is not in the current canonical SDN coarse capability set.`,
          `${sourceName}.capabilities`,
        );
      }
    });
  }
  validateRuntimeTargets(
    manifest.runtimeTargets,
    declaredCapabilities,
    issues,
    sourceName,
  );
  const normalizedInvokeSurfaces = validateInvokeSurfaces(
    manifest.invokeSurfaces,
    issues,
    sourceName,
  );

  if (!Array.isArray(manifest.externalInterfaces)) {
    pushIssue(
      issues,
      "warning",
      "missing-external-interfaces-array",
      "manifest.externalInterfaces should be present as an explicit array, even when empty.",
      `${sourceName}.externalInterfaces`,
    );
  } else {
    manifest.externalInterfaces.forEach((externalInterface, index) => {
      validateExternalInterface(
        externalInterface,
        issues,
        `${sourceName}.externalInterfaces[${index}]`,
        declaredCapabilities,
      );
    });
  }

  if (!Array.isArray(manifest.methods) || manifest.methods.length === 0) {
    pushIssue(
      issues,
      "error",
      "missing-methods",
      "manifest.methods must declare at least one method.",
      `${sourceName}.methods`,
    );
  } else {
    const seenMethodIds = new Set();
    const methodLookup = new Map();
    manifest.methods.forEach((method, index) => {
      const location = `${sourceName}.methods[${index}]`;
      if (!method || typeof method !== "object" || Array.isArray(method)) {
        pushIssue(issues, "error", "invalid-method", "Method entries must be objects.", location);
        return;
      }
      const methodIdValid = validateStringField(issues, method.methodId, `${location}.methodId`, "methodId");
      if (methodIdValid) {
        if (seenMethodIds.has(method.methodId)) {
          pushIssue(
            issues,
            "error",
            "duplicate-method-id",
            `Method "${method.methodId}" is declared more than once.`,
            `${location}.methodId`,
          );
        }
        seenMethodIds.add(method.methodId);
        methodLookup.set(method.methodId, method);
      }
      if (!Array.isArray(method.inputPorts)) {
        pushIssue(
          issues,
          "error",
          "missing-input-ports",
          "Methods must declare inputPorts as an array.",
          `${location}.inputPorts`,
        );
      } else {
        method.inputPorts.forEach((port, portIndex) => {
          validatePort(
            port,
            issues,
            `${location}.inputPorts[${portIndex}]`,
            "Input port",
            { ...wildcardContext, methodId: method.methodId, direction: "in" },
          );
        });
      }
      if (!Array.isArray(method.outputPorts)) {
        pushIssue(
          issues,
          "error",
          "missing-output-ports",
          "Methods must declare outputPorts as an array.",
          `${location}.outputPorts`,
        );
      } else {
        method.outputPorts.forEach((port, portIndex) => {
          validatePort(
            port,
            issues,
            `${location}.outputPorts[${portIndex}]`,
            "Output port",
            { ...wildcardContext, methodId: method.methodId, direction: "out" },
          );
        });
      }
      validateIntegerField(issues, method.maxBatch, `${location}.maxBatch`, "maxBatch", {
        min: 1,
      });
      if (!isNonEmptyString(method.drainPolicy)) {
        pushIssue(
          issues,
          "error",
          "missing-drain-policy",
          "Methods must declare drainPolicy.",
          `${location}.drainPolicy`,
        );
      } else if (!DrainPolicySet.has(method.drainPolicy)) {
        pushIssue(
          issues,
          "error",
          "invalid-drain-policy",
          `Drain policy "${method.drainPolicy}" is invalid.`,
          `${location}.drainPolicy`,
        );
      }
    });

    if (manifest.timers !== undefined && !Array.isArray(manifest.timers)) {
      pushIssue(
        issues,
        "error",
        "invalid-timers-array",
        "manifest.timers must be an array when present.",
        `${sourceName}.timers`,
      );
    } else if (Array.isArray(manifest.timers)) {
      manifest.timers.forEach((timer, index) => {
        validateTimer(
          timer,
          issues,
          `${sourceName}.timers[${index}]`,
          methodLookup,
          declaredCapabilities,
        );
      });
    }

    if (manifest.protocols !== undefined && !Array.isArray(manifest.protocols)) {
      pushIssue(
        issues,
        "error",
        "invalid-protocols-array",
        "manifest.protocols must be an array when present.",
        `${sourceName}.protocols`,
      );
    } else if (Array.isArray(manifest.protocols)) {
      manifest.protocols.forEach((protocol, index) => {
        validateProtocol(
          protocol,
          issues,
          `${sourceName}.protocols[${index}]`,
          methodLookup,
          declaredCapabilities,
        );
      });
    }
  }

  validateStandaloneWasiTarget(
    manifest,
    normalizedInvokeSurfaces,
    declaredCapabilities,
    issues,
    sourceName,
  );
  validateFlowGraph(manifest, issues, sourceName);
  if (isDataProxyManifest(manifest)) {
    validateDataProxyManifest(manifest, issues, sourceName);
  }

  if (manifest.schemasUsed !== undefined && !Array.isArray(manifest.schemasUsed)) {
    pushIssue(
      issues,
      "error",
      "invalid-schemas-used-array",
      "manifest.schemasUsed must be an array when present.",
      `${sourceName}.schemasUsed`,
    );
  } else if (Array.isArray(manifest.schemasUsed)) {
    manifest.schemasUsed.forEach((typeRef, index) => {
      validateAllowedType(
        typeRef,
        issues,
        `${sourceName}.schemasUsed[${index}]`,
      );
    });
  }

  return buildComplianceReport({
    sourceName,
    manifest,
    issues,
    exportNames: [],
    checkedArtifact: false,
  });
}

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

export async function loadManifestFromFile(manifestPath) {
  const contents = await readFile(manifestPath, "utf8");
  if (contents.length > MAX_MANIFEST_BYTES) {
    throw new Error(
      `Manifest at ${manifestPath} exceeds ${MAX_MANIFEST_BYTES} byte limit.`,
    );
  }
  return JSON.parse(contents);
}

export function getWasmExportNames(wasmBytes) {
  // Tolerate signed/published artifacts: strip any appended publication
  // record collection (signature/PNM/REC trailers) before compiling.
  const module = new WebAssembly.Module(stripPublicationRecordCollection(wasmBytes));
  return WebAssembly.Module.exports(module).map((entry) => entry.name).sort();
}

export async function getWasmExportNamesFromFile(wasmPath) {
  const wasmBytes = await readFile(wasmPath);
  return getWasmExportNames(wasmBytes);
}

const PLG_IDENTIFIER_BYTES = Uint8Array.from(
  Array.from(PLG_FILE_IDENTIFIER, (ch) => ch.charCodeAt(0)),
);
const LEGACY_PMAN_IDENTIFIER_BYTES = Uint8Array.from([0x50, 0x4d, 0x41, 0x4e]);

function indexOfBytes(haystack, needle, startIndex = 0) {
  if (!haystack || needle.length === 0 || haystack.length < needle.length) {
    return -1;
  }
  for (let i = startIndex; i <= haystack.length - needle.length; i += 1) {
    let matched = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return i;
    }
  }
  return -1;
}

function isPlausibleEmbeddedManifestString(value, maxLength = 512) {
  return (
    isNonEmptyString(value) &&
    value.length <= maxLength &&
    /^[\x20-\x7e]+$/.test(value)
  );
}

function readI32ConstExpression(bytes, offset, end) {
  let cursor = offset;
  const opcode = bytes[cursor++];
  if (opcode !== 0x41) {
    return null;
  }
  const valueInfo = decodeUnsignedLeb128(bytes, cursor);
  cursor = valueInfo.nextOffset;
  if (cursor >= end || bytes[cursor] !== 0x0b) {
    return null;
  }
  return { value: valueInfo.value, nextOffset: cursor + 1 };
}

function extractWasmDataSegments(wasmBytes) {
  let parsed;
  try {
    parsed = parseWasmModuleSections(wasmBytes);
  } catch {
    return [];
  }
  const segments = [];
  for (const section of parsed.sections) {
    if (section.id !== 11) {
      continue;
    }
    const payload = parsed.bytes.subarray(section.payloadStart, section.payloadEnd);
    let cursor = 0;
    let countInfo;
    try {
      countInfo = decodeUnsignedLeb128(payload, cursor);
    } catch {
      continue;
    }
    cursor = countInfo.nextOffset;
    for (let index = 0; index < countInfo.value && cursor < payload.length; index += 1) {
      const flagsInfo = decodeUnsignedLeb128(payload, cursor);
      const flags = flagsInfo.value;
      cursor = flagsInfo.nextOffset;
      let memoryOffset = null;
      if (flags === 0) {
        const expression = readI32ConstExpression(payload, cursor, payload.length);
        if (!expression) {
          break;
        }
        memoryOffset = expression.value;
        cursor = expression.nextOffset;
      } else if (flags === 2) {
        const memoryIndexInfo = decodeUnsignedLeb128(payload, cursor);
        cursor = memoryIndexInfo.nextOffset;
        const expression = readI32ConstExpression(payload, cursor, payload.length);
        if (!expression) {
          break;
        }
        memoryOffset = expression.value;
        cursor = expression.nextOffset;
      }
      const sizeInfo = decodeUnsignedLeb128(payload, cursor);
      cursor = sizeInfo.nextOffset;
      const dataStart = cursor;
      const dataEnd = dataStart + sizeInfo.value;
      if (dataEnd > payload.length) {
        break;
      }
      segments.push({
        memoryOffset,
        bytes: payload.subarray(dataStart, dataEnd),
      });
      cursor = dataEnd;
    }
  }
  return segments;
}

function concatenateWasmDataSegmentPayloads(wasmBytes) {
  const segments = extractWasmDataSegments(wasmBytes);
  if (segments.length === 0) {
    return null;
  }
  const totalLength = segments.reduce(
    (total, segment) => total + segment.bytes.length,
    0,
  );
  if (totalLength <= 0) {
    return null;
  }
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const segment of segments) {
    out.set(segment.bytes, offset);
    offset += segment.bytes.length;
  }
  return out;
}

function reconstructWasmDataMemoryImage(wasmBytes) {
  const segments = extractWasmDataSegments(wasmBytes).filter(
    (segment) => segment.memoryOffset !== null,
  );
  if (segments.length === 0) {
    return null;
  }
  const maxEnd = segments.reduce(
    (max, segment) => Math.max(max, segment.memoryOffset + segment.bytes.length),
    0,
  );
  if (!Number.isSafeInteger(maxEnd) || maxEnd <= 0) {
    return null;
  }
  const memory = new Uint8Array(maxEnd);
  for (const segment of segments) {
    memory.set(segment.bytes, segment.memoryOffset);
  }
  return memory;
}

function scanForEmbeddedPlgManifest(bytes, options = {}) {
  const expectedPluginId =
    typeof options.expectedPluginId === "string" && options.expectedPluginId.length > 0
      ? options.expectedPluginId
      : null;
  const expectedVersion =
    typeof options.expectedVersion === "string" && options.expectedVersion.length > 0
      ? options.expectedVersion
      : null;
  let fallback = null;
  let searchStart = 0;
  while (searchStart < bytes.length) {
    const identifierOffset = indexOfBytes(
      bytes,
      PLG_IDENTIFIER_BYTES,
      searchStart,
    );
    if (identifierOffset === -1) {
      break;
    }
    searchStart = identifierOffset + PLG_IDENTIFIER_BYTES.length;
    if (identifierOffset < 4) {
      continue;
    }
    const start = identifierOffset - 4;
    // Upper bound on the manifest size — grab up to 64KB and let the caller
    // decide how much to trim. FlatBuffer decoders only read what they need.
    const end = Math.min(bytes.length, start + 65536);
    const candidate = bytes.slice(start, end);
    if (!isPlgManifestBuffer(candidate)) {
      continue;
    }
    let decoded = null;
    try {
      decoded = decodePlgManifest(candidate);
    } catch {
      continue;
    }
    if (
      !isPlausibleEmbeddedManifestString(decoded?.pluginId) ||
      !isPlausibleEmbeddedManifestString(decoded?.name) ||
      !isPlausibleEmbeddedManifestString(decoded?.version, 128)
    ) {
      continue;
    }
    const located = { start, identifierOffset, bytes: candidate, decoded };
    if (
      (!expectedPluginId || decoded.pluginId === expectedPluginId) &&
      (!expectedVersion || decoded.version === expectedVersion)
    ) {
      return located;
    }
    fallback ??= located;
  }
  return fallback;
}

function decodeManifestCandidate(candidate, options = {}) {
  const bytes = candidate instanceof Uint8Array ? candidate.slice() : new Uint8Array(candidate);
  if (!isPlgManifestBuffer(bytes)) {
    return null;
  }
  let decoded = null;
  try {
    decoded = decodePlgManifest(bytes);
  } catch {
    return null;
  }
  if (
    !isPlausibleEmbeddedManifestString(decoded?.pluginId) ||
    !isPlausibleEmbeddedManifestString(decoded?.name) ||
    !isPlausibleEmbeddedManifestString(decoded?.version, 128)
  ) {
    return null;
  }
  const expectedPluginId =
    typeof options.expectedPluginId === "string" && options.expectedPluginId.length > 0
      ? options.expectedPluginId
      : null;
  const expectedVersion =
    typeof options.expectedVersion === "string" && options.expectedVersion.length > 0
      ? options.expectedVersion
      : null;
  if (
    (expectedPluginId && decoded.pluginId !== expectedPluginId) ||
    (expectedVersion && decoded.version !== expectedVersion)
  ) {
    return null;
  }
  return { start: 0, identifierOffset: 4, bytes, decoded };
}

function containsBytes(haystack, needle) {
  if (!haystack || needle.length === 0 || haystack.length < needle.length) {
    return false;
  }
  return Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength)
    .indexOf(Buffer.from(needle.buffer, needle.byteOffset, needle.byteLength)) !== -1;
}

// The manifest found in the code itself (the bytes before any trailer): an
// `sds.manifest` custom section, the data segments, the memory image they
// build, or a raw scan. These bytes are the ones a publication signature
// covers.
function locateCodePlgManifest(bytes, options) {
  for (const sectionBytes of getWasmCustomSections(bytes, SDS_MANIFEST_SECTION_NAME)) {
    const located = decodeManifestCandidate(sectionBytes, options);
    if (located) {
      return { ...located, source: "custom-section" };
    }
  }
  const dataPayloads = concatenateWasmDataSegmentPayloads(bytes);
  if (dataPayloads) {
    const located = scanForEmbeddedPlgManifest(dataPayloads, options);
    if (located) {
      return { ...located, source: "data-payloads" };
    }
  }
  const memoryImage = reconstructWasmDataMemoryImage(bytes);
  if (memoryImage) {
    const located = scanForEmbeddedPlgManifest(memoryImage, options);
    if (located) {
      return { ...located, source: "data-memory" };
    }
  }
  const located = scanForEmbeddedPlgManifest(bytes, options);
  return located ? { ...located, source: "raw-wasm" } : null;
}

/**
 * The artifact's embedded `$PLG` manifest, the copy inside the CODE first.
 *
 * The code (every byte before the publication trailer) is what a publication
 * signature covers; the trailer's MBL `manifest` entry is not covered. So:
 *
 *  - The code's copy is looked for first: an `sds.manifest` custom section,
 *    then the data segments (FlatBuffer headers are `<root_offset:u32><$PLG>`,
 *    so a scan walks back one word from the identifier and hands back a
 *    slice starting there), then their memory image, then a raw scan.
 *  - When the trailer also carries a manifest and its exact bytes appear in
 *    the code (an `sds.manifest` section, the data segments or their memory
 *    image), it is returned with `fromCode: true`.
 *  - When they do not and the code keeps an `sds.manifest` section of its
 *    own, the trailer copy was changed after signing: refused with an Error
 *    whose `code` is `trailer_manifest_mismatch`. A byte scan of the data is
 *    a heuristic (it can land on bytes that only look like a manifest), so a
 *    scan never refuses.
 *  - Otherwise the trailer's copy is returned with `fromCode: false`: this
 *    function could not find it in the code by reading bytes. Most compiled
 *    modules keep their manifest where only running their
 *    `plugin_get_manifest_flatbuffer` export finds it. A caller that must
 *    trust the manifest calls `locateBoundPlgManifest`, which asks the code
 *    and refuses a trailer copy that differs.
 *
 * Every result says `fromCode`: true when the bytes were found in the code.
 */
export function locateEmbeddedPlgManifest(wasmBytes, options = {}) {
  const inputBytes = wasmBytes instanceof Uint8Array
    ? wasmBytes
    : new Uint8Array(wasmBytes);
  const protectedArtifact = extractPublicationRecordCollection(inputBytes);
  const bytes = protectedArtifact?.payloadBytes ?? inputBytes;
  let trailer = null;
  for (const entry of protectedArtifact?.mbl?.entries ?? []) {
    if (
      entry?.entryId !== "manifest" &&
      entry?.sectionName !== SDS_MANIFEST_SECTION_NAME
    ) {
      continue;
    }
    const located = decodeManifestCandidate(
      new Uint8Array(entry.payload ?? []),
      options,
    );
    if (located) {
      trailer = { ...located, source: "bundle-manifest" };
      break;
    }
  }

  if (trailer) {
    const sections = getWasmCustomSections(bytes, SDS_MANIFEST_SECTION_NAME);
    const inCode =
      sections.some((section) =>
        section.length === trailer.bytes.length && containsBytes(section, trailer.bytes)) ||
      containsBytes(concatenateWasmDataSegmentPayloads(bytes), trailer.bytes) ||
      containsBytes(reconstructWasmDataMemoryImage(bytes), trailer.bytes);
    if (inCode) {
      return { ...trailer, fromCode: true };
    }
    // Refused only against a copy the code certainly carries: its own
    // `sds.manifest` section. A byte scan of the data is a heuristic (it can
    // land on bytes that only look like a manifest), so it never refuses.
    const section = sections
      .map((sectionBytes) => decodeManifestCandidate(sectionBytes, {}))
      .find(Boolean);
    if (section) {
      throw trailerManifestMismatch(trailer, section.decoded, "its sds.manifest section");
    }
    return { ...trailer, fromCode: false };
  }

  const code = locateCodePlgManifest(bytes, options);
  return code ? { ...code, fromCode: true } : null;
}

function trailerManifestMismatch(trailer, codeDecoded, where) {
  const error = new Error(
    `the artifact's trailer manifest (${trailer.bytes.length} bytes, pluginId "${trailer.decoded?.pluginId}") is not the manifest its signed code carries in ${where} (pluginId "${codeDecoded?.pluginId}"); the trailer is not covered by the signature and was changed after signing`,
  );
  error.code = "trailer_manifest_mismatch";
  return error;
}

/**
 * The manifest the SIGNED code carries, asked of the code itself
 * (`readBoundManifestBytes`: an `sds.manifest` section left in the bytes
 * before the trailer, else what the code's `plugin_get_manifest_flatbuffer`
 * export returns, answered from the bytes alone by `readStaticManifestBytes`).
 * The code is never run here: no signature was verified, so a manifest export
 * whose body is not a constant, with a trailer copy, is reported
 * `trailer_manifest_unbound` with `codeNotRun` true. A trailer copy that is
 * not byte for byte the code's is refused by name
 * (`trailer_manifest_mismatch`), and a trailer copy with no manifest in the
 * code to bind it to is refused (`trailer_manifest_unbound`), each as a
 * ModuleSignatureError. Returns
 * `{ bytes, decoded, source: "signed-code", fromCode: true }`, or null when
 * neither the code nor the trailer carries a manifest that decodes, or when
 * the decoded manifest is not the expected plugin id or version.
 */
export async function locateBoundPlgManifest(wasmBytes, options = {}) {
  const bound = await readBoundManifestBytes(
    wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes),
  );
  if (!bound) {
    return null;
  }
  const located = decodeManifestCandidate(bound, options);
  return located ? { ...located, source: "signed-code", fromCode: true } : null;
}

export function hasLegacyPmanManifest(wasmBytes) {
  const bytes = wasmBytes instanceof Uint8Array
    ? wasmBytes
    : new Uint8Array(wasmBytes);
  return indexOfBytes(bytes, LEGACY_PMAN_IDENTIFIER_BYTES) !== -1;
}

async function validateEmbeddedManifestBytes({
  wasmBytes,
  manifest,
  issues,
  sourceLabel,
}) {
  if (hasLegacyPmanManifest(wasmBytes)) {
    pushIssue(
      issues,
      "error",
      "legacy-pman-manifest-embedded",
      "Plugin artifact embeds legacy PMAN manifest bytes — rebuild with the PLG codec.",
      sourceLabel,
    );
  }

  const sourcePluginId = manifest?.pluginId ?? manifest?.plugin_id ?? null;
  const sourceVersion = manifest?.version ?? null;
  // The manifest the signed code carries, asked of the code; the trailer's
  // copy, which no signature covers, is checked against it.
  let located = null;
  try {
    located = await locateBoundPlgManifest(wasmBytes);
    located ??= locateEmbeddedPlgManifest(wasmBytes, {
      expectedPluginId: sourcePluginId,
      expectedVersion: sourceVersion,
    });
  } catch (error) {
    if (
      error?.code !== "trailer_manifest_mismatch" &&
      error?.code !== "trailer_manifest_unbound"
    ) {
      throw error;
    }
    pushIssue(issues, "error", error.code.replaceAll("_", "-"), error.message, sourceLabel);
    return;
  }
  if (!located) {
    pushIssue(
      issues,
      "error",
      "missing-plg-manifest-bytes",
      `Plugin artifact does not embed a canonical \"${PLG_FILE_IDENTIFIER}\" manifest buffer.`,
      sourceLabel,
    );
    return;
  }

  let decoded = located.decoded;
  try {
    decoded ??= decodePlgManifest(located.bytes);
  } catch (error) {
    pushIssue(
      issues,
      "error",
      "plg-manifest-decode-failed",
      `Failed to decode embedded PLG manifest: ${error?.message ?? error}`,
      sourceLabel,
    );
    return;
  }

  if (
    isNonEmptyString(sourcePluginId) &&
    isNonEmptyString(decoded?.pluginId) &&
    sourcePluginId !== decoded.pluginId
  ) {
    pushIssue(
      issues,
      "error",
      "plg-manifest-plugin-id-mismatch",
      `Embedded PLG manifest pluginId \"${decoded.pluginId}\" does not match source manifest pluginId \"${sourcePluginId}\".`,
      sourceLabel,
    );
  }

  if (
    isNonEmptyString(sourceVersion) &&
    isNonEmptyString(decoded?.version) &&
    sourceVersion !== decoded.version
  ) {
    pushIssue(
      issues,
      "warning",
      "plg-manifest-version-mismatch",
      `Embedded PLG manifest version \"${decoded.version}\" does not match source manifest version \"${sourceVersion}\".`,
      sourceLabel,
    );
  }
}

export async function validatePluginArtifact(options) {
  const {
    manifest,
    manifestPath = null,
    wasmPath = null,
    wasmBytes: inputWasmBytes = null,
    exportNames = null,
    sourceName = manifestPath ?? "manifest",
  } = options;
  const report = validatePluginManifest(manifest, { sourceName });
  const issues = [...report.issues];
  let resolvedExportNames = [];
  let checkedArtifact = false;
  let loadedWasmBytes = null;
  const declaredInvokeSurfaces = Array.isArray(manifest?.invokeSurfaces)
    ? manifest.invokeSurfaces.filter((surface) => InvokeSurfaceSet.has(surface))
    : [];

  if (inputWasmBytes) {
    loadedWasmBytes =
      inputWasmBytes instanceof Uint8Array
        ? inputWasmBytes
        : new Uint8Array(inputWasmBytes);
    resolvedExportNames = Array.isArray(exportNames)
      ? [...exportNames]
      : getWasmExportNames(loadedWasmBytes);
    checkedArtifact = true;
  } else if (Array.isArray(exportNames)) {
    resolvedExportNames = [...exportNames];
    checkedArtifact = true;
  } else if (isNonEmptyString(wasmPath)) {
    loadedWasmBytes = new Uint8Array(await readFile(wasmPath));
    resolvedExportNames = getWasmExportNames(loadedWasmBytes);
    checkedArtifact = true;
  }

  if (checkedArtifact) {
    for (const symbol of [
      DefaultManifestExports.pluginBytesSymbol,
      DefaultManifestExports.pluginSizeSymbol,
    ]) {
      if (!resolvedExportNames.includes(symbol)) {
        pushIssue(
          issues,
          "error",
          "missing-plugin-manifest-export",
          `Plugin artifact is missing required export "${symbol}".`,
          wasmPath ?? sourceName,
        );
      }
    }
    if (declaredInvokeSurfaces.includes(InvokeSurface.DIRECT)) {
      for (const symbol of [
        DefaultInvokeExports.invokeSymbol,
        DefaultInvokeExports.allocSymbol,
        DefaultInvokeExports.freeSymbol,
      ]) {
        if (!resolvedExportNames.includes(symbol)) {
          pushIssue(
            issues,
            "error",
            "missing-plugin-invoke-export",
            `Plugin artifact is missing required direct invoke export "${symbol}".`,
            wasmPath ?? sourceName,
          );
        }
      }
    }
    if (
      declaredInvokeSurfaces.includes(InvokeSurface.COMMAND) &&
      !resolvedExportNames.includes(DefaultInvokeExports.commandSymbol)
    ) {
      pushIssue(
        issues,
        "error",
        "missing-plugin-command-export",
        `Plugin artifact is missing required command export "${DefaultInvokeExports.commandSymbol}".`,
        wasmPath ?? sourceName,
      );
    }
    if (loadedWasmBytes) {
      await validateEmbeddedManifestBytes({
        wasmBytes: loadedWasmBytes,
        manifest,
        issues,
        sourceLabel: wasmPath ?? sourceName,
      });
    }
  } else {
    pushIssue(
      issues,
      "warning",
      "artifact-abi-not-checked",
      "No WASM artifact or export list was provided, so ABI export checks were skipped.",
      sourceName,
    );
  }

  return buildComplianceReport({
    sourceName,
    manifest,
    issues,
    exportNames: resolvedExportNames,
    checkedArtifact,
  });
}

function buildComplianceReport({
  sourceName,
  manifest,
  issues,
  exportNames,
  checkedArtifact,
}) {
  const errors = issues.filter((issue) => issue.severity === "error");
  const warnings = issues.filter((issue) => issue.severity === "warning");
  return {
    ok: errors.length === 0,
    sourceName,
    manifest,
    issues,
    errors,
    warnings,
    checkedArtifact,
    exportNames,
  };
}

export async function findManifestFiles(rootDirectory) {
  const manifestPaths = [];
  await walkDirectory(rootDirectory, manifestPaths);
  manifestPaths.sort();
  return manifestPaths;
}

export async function loadComplianceConfig(rootDirectory) {
  for (const candidate of [
    path.join(rootDirectory, "sdn-plugin-compliance.json"),
    path.join(rootDirectory, ".claude", "sdn-plugin-compliance.json"),
  ]) {
    try {
      await access(candidate);
      return {
        path: candidate,
        config: JSON.parse(await readFile(candidate, "utf8")),
      };
    } catch (error) {
      if (error && error.code !== "ENOENT") {
        throw error;
      }
    }
  }
  return null;
}

export async function resolveManifestFiles(rootDirectory) {
  const loadedConfig = await loadComplianceConfig(rootDirectory);
  if (!loadedConfig) {
    return findManifestFiles(rootDirectory);
  }

  const { config } = loadedConfig;
  const resolvedPaths = new Set();
  if (Array.isArray(config.manifestPaths)) {
    for (const relativePath of config.manifestPaths) {
      resolvedPaths.add(path.resolve(rootDirectory, relativePath));
    }
  }
  if (Array.isArray(config.scanDirectories)) {
    for (const relativeDirectory of config.scanDirectories) {
      const scanRoot = path.resolve(rootDirectory, relativeDirectory);
      const discoveredPaths = await findManifestFiles(scanRoot);
      for (const discoveredPath of discoveredPaths) {
        resolvedPaths.add(discoveredPath);
      }
    }
  }
  return [...resolvedPaths].sort();
}

async function walkDirectory(currentDirectory, manifestPaths) {
  const entries = await readdir(currentDirectory, { withFileTypes: true });
  for (const entry of entries) {
    const resolvedPath = path.join(currentDirectory, entry.name);
    if (entry.isDirectory()) {
      if (!IgnoredDirectoryNames.has(entry.name)) {
        await walkDirectory(resolvedPath, manifestPaths);
      }
      continue;
    }
    if (entry.isFile() && entry.name === "manifest.json") {
      manifestPaths.push(resolvedPath);
    }
  }
}
