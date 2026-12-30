import { readGuestLinkLibraries, collectFlowLibraryObjects, withLibraryContext } from "../compiler/guestLinkLibraries.js";
/**
 * SDN flow compiler (loop C.3c) — `space-data-module flow check|compile`.
 *
 * Compiles a *.flow.json FlowProgram document (the hosted-runtime fixture
 * shape: programId/nodes/edges/triggers/triggerBindings/requiredPlugins)
 * into a LINKED-DIRECT flow artifact:
 *
 *   flow.json + dependency manifests
 *     -> validation (plugin/method existence, edge port type compatibility,
 *        trigger bindings, capability union)
 *     -> flow_generated.inc (descriptor tables + required-port readiness
 *        tables + prefixed guest-link entry dispatch)
 *     -> a thread-model-matched monolithic link of the SDK flow runtime template
 *        (src/flow/runtime-src/flow_runtime.cpp, the
 *        space_data_module_runtime_* ABI) with each dependency's PREFIXED
 *        guest-link wasm object (dist/guest-link/module-link.o, emitted by
 *        compileModuleFromSource) — ONE artifact, ONE linear memory
 *     -> a legal SDK module: plugin_get_manifest_flatbuffer/_size expose the
 *        flow's own $PLG manifest (capability union stamped), the
 *        flow_get_manifest_flatbuffer/_size pair exposes the encoded "FLOW"
 *        FlowProgram buffer, and the sds.manifest custom section carries the
 *        manifest bytes so `space-data-module check` passes.
 *
 * The emitted dist/ is loadable by BOTH flow hosts (sdn-server
 * internal/flowrt and src/flow/flowRuntimeHost.js) and follows the
 * FlowStore install triple (runtime.wasm + flow.json + artifact.json) plus
 * the module layout (isomorphic/module.wasm + plugin-manifest.json).
 *
 * Single-thread guest sets use Emception (the same runWithEmceptionLock
 * pipeline the module compiler uses). All-wasi-threads guest sets use the
 * SDK's canonical wasm32-wasip1-threads toolchain and artifact guard. Mixing
 * those object models is rejected before linking.
 */

import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";

import { generateEmbeddedManifestSource } from "../embeddedManifest.js";
import { resolveStackSize } from "../compiler/compileModule.js";
import { generateInvokeSupportHeader } from "../compiler/invokeGlue.js";
import { getEmceptionCompileIdentity, runWithEmceptionLock } from "../compiler/emceptionNode.js";
import {
  COMPILE_CACHE_FORMAT,
  digestFiles,
  digestOf,
  getNativeClangIdentity,
  getSdkCompileIdentity,
  openCompileCache,
  sha256Hex,
} from "../compiler/compileCache.js";
import {
  assertPthreadArtifact,
  assertPthreadFlagsPresent,
  assertSequentialArtifact,
  assertSequentialFlagsAbsent,
  PTHREAD_FINAL_LINK_FLAGS,
} from "../compiler/pthreadArtifactGuard.js";
import { resolveWasiThreadsToolchain } from "../compiler/wasiThreadsToolchain.js";
import {
  LegIncompatibleCapabilityIds,
  validateArtifactWithStandards,
  validatePluginManifest,
} from "../compliance/index.js";
import {
  alignedPayloadLayoutsCompatible,
  encodePluginManifest,
  getPayloadTypeWireFormat,
  payloadSchemaIdentitiesEqual,
} from "../manifest/index.js";
import {
  appendWasmCustomSection,
  stripNonEssentialWasmSections,
} from "../bundle/wasm.js";
import { runtimeTargetSatisfies } from "../host/runtimeTargetGate.js";
import { SDS_MANIFEST_SECTION_NAME } from "../bundle/constants.js";
import {
  SDK_TEST_SIGNER_KEY_ID,
  isSdkTestSigner,
  verifyModuleArtifact,
} from "../bundle/signing.js";
import { DOMAIN_MODULE_PUBLICATION_V1 } from "../bundle/sigdomain.js";
import { sha256Bytes } from "../utils/crypto.js";
import { bytesToHex } from "../utils/encoding.js";
import { encodeFlowProgram } from "./flowCodec.js";
import { FLATSQL_LINK_SHIM_WASM } from "./flatsqlLinkShim.js";
import { normalizeManifestForSdnFlow } from "./normalize.js";
import {
  BackpressurePolicy,
  FlowEdgeT,
  FlowNodeT,
  FlowProgramT,
  FlowTriggerT,
  NodeKind,
  TriggerBindingT,
  TriggerKind,
} from "../generated/orbpro/flow.js";
import { DrainPolicy, PluginFamily } from "../generated/orbpro/manifest.js";
import { dataProxyFlowIssues } from "../compliance/dataProxyFamily.js";

const RUNTIME_TEMPLATE_PATH = fileURLToPath(
  new URL("./runtime-src/flow_runtime.cpp", import.meta.url),
);
const execFileAsync = promisify(execFile);

const FLOW_THREAD_MODEL = Object.freeze({
  SINGLE_THREAD: "single-thread",
  WASI_THREADS: "wasi-threads",
  WASI_SEQUENTIAL: "wasi-sequential",
});
const HISTORICAL_PTHREAD_THREAD_MODEL = "emscripten-pthreads";
// Sequential and threaded WASI objects can link together. Preserve the
// distinction until composition: an all-sequential flow must own its memory and not claim thread spawning.
const WASI_SEQUENTIAL_THREAD_MODEL = "wasi-sequential";

const RUNTIME_ABI_EXPORTS = [
  "get_descriptor_abi_generation",
  "get_node_descriptor_count",
  "get_edge_descriptor_count",
  "get_edge_descriptors",
  "get_route_edge_descriptor_count",
  "get_routing_state",
  "get_current_invocation_generation",
  "get_trigger_descriptor_count",
  "get_dependency_descriptor_count",
  "reset_state",
  "get_ready_node_index",
  "begin_node_invocation",
  "get_current_invocation_descriptor",
  "apply_node_invocation_result",
  "complete_node_invocation",
  "enqueue_trigger_frames",
  "enqueue_trigger_frame",
  "get_node_dispatch_descriptors",
  "get_dependency_descriptors",
  "get_node_states",
  "get_ingress_states",
  "dispatch_current_invocation_direct",
  "drain_linked",
].map((name) => `space_data_module_runtime_${name}`);

const FLOW_ARTIFACT_EXPORTS = [
  ...RUNTIME_ABI_EXPORTS,
  "malloc",
  "free",
  "plugin_get_manifest_flatbuffer",
  "plugin_get_manifest_flatbuffer_size",
  "flow_get_manifest_flatbuffer",
  "flow_get_manifest_flatbuffer_size",
];

// Additional exports of LINKED-mode artifacts (flow.engineLinkage ==
// "flatsql"): the host wires the store's live engine db handle in and reads
// the engine body-reference table out (loop C.7 direct linkage).
const FLOW_LINKED_EXPORTS = [
  "sdn_flatsql_link_init",
  "sdn_flatsql_link_ref_table",
  "sdn_flatsql_link_ref_slots",
];

// Capability stamped onto linked-mode flow manifests. Hosts treat it as the
// first-party gate: linking grants FULL store-memory access, so a host must
// refuse to mount a linked artifact unless it can (and is willing to) share
// its live engine instance. Untrusted modules never get this capability —
// they stay on the storage.flatsql_* hostcall bridge permanently.
export const ENGINE_LINK_CAPABILITY = "storage_engine_link";

export function flowEngineLinkage(flow) {
  const linkage = String(flow?.engineLinkage ?? "").trim().toLowerCase();
  if (linkage === "" || linkage === "none" || linkage === "bridge") return null;
  throw new Error(
    `flow.engineLinkage "${flow.engineLinkage}" is retired: FlatSQL must be an independently signed and instantiated isomorphic WASM node.`,
  );
}

// The runtimes a COMPOSED flow artifact can possibly reach. The flow runtime
// template is baked once, as the isomorphic browser/WasmEdge artifact — it is
// never a standalone `wasi` command, a `node` package, a `desktop` bundle, or
// an `edge` worker, so those targets are not in the universe a composition can
// claim. A node's own declaration can only ever SUBTRACT from this set.
const COMPOSED_FLOW_RUNTIME_TARGET_UNIVERSE = Object.freeze([
  "browser",
  "wasmedge",
]);

const GUEST_LINK_OBJECT_FILENAME = "module-link.o";
const GUEST_LINK_METADATA_FILENAME = "metadata.json";
const GUEST_LINK_LINKED_DIRNAME = "guest-link-linked";
const SKIPPED_SCAN_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "deps",
  "third_party",
  ".emcache",
]);

function cIdent(value) {
  return String(value ?? "").replace(/[^A-Za-z0-9_]/g, "_");
}

function cString(value) {
  return JSON.stringify(String(value ?? ""));
}

function cNullableString(value) {
  return value === undefined || value === null ? "nullptr" : cString(value);
}

function schemaHashBytes(value) {
  if (value === undefined || value === null) return [];
  if (typeof value === "string") {
    const hex = value.startsWith("0x") ? value.slice(2) : value;
    if (hex.length === 0) return [];
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new TypeError("Validated edge contract contains an invalid schemaHash.");
    }
    const bytes = [];
    for (let index = 0; index < hex.length; index += 2) {
      bytes.push(Number.parseInt(hex.slice(index, index + 2), 16));
    }
    return bytes;
  }
  if (Array.isArray(value) || value instanceof Uint8Array) {
    return Array.from(value);
  }
  throw new TypeError("Validated edge contract contains an invalid schemaHash.");
}

function edgeLayoutScalar(value, label) {
  if (value === undefined || value === null) {
    return { present: false, value: 0 };
  }
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 0xffffffff) {
    throw new TypeError(`Validated edge contract contains an invalid ${label}.`);
  }
  return { present: true, value: numeric };
}

function pushIssue(issues, severity, code, message, location) {
  issues.push({ severity, code, message, location });
}

async function verifyIsomorphicNodeArtifacts({
  flow,
  check,
  dependencies,
  flowSourcePath,
  allowTestSigner = false,
}) {
  const nodesById = new Map(
    (flow?.nodes ?? []).map((node) => [node.nodeId, node]),
  );
  const verifiedByPluginId = new Map();
  for (const checkedNode of check.nodes) {
    if (checkedNode.dispatchModel !== "isomorphic") continue;
    const node = nodesById.get(checkedNode.nodeId);
    const dependency = dependencies.get(checkedNode.pluginId);
    if (!node || !dependency) {
      throw new Error(
        `Cannot verify isomorphic node "${checkedNode.nodeId}" without its resolved dependency.`,
      );
    }
    const prior = verifiedByPluginId.get(checkedNode.pluginId);
    if (prior) {
      if (prior.sha256 !== node.artifact.sha256) {
        throw new Error(
          `Isomorphic plugin "${checkedNode.pluginId}" is bound to conflicting artifact hashes.`,
        );
      }
      continue;
    }

    const flowBase = flowSourcePath
      ? path.dirname(path.resolve(flowSourcePath))
      : dependency.dir ?? process.cwd();
    const artifactPath = path.isAbsolute(node.artifact.path)
      ? node.artifact.path
      : path.resolve(flowBase, node.artifact.path);
    const artifactBytes = dependency.artifactBytes
      ? new Uint8Array(dependency.artifactBytes)
      : new Uint8Array(await readFile(artifactPath));
    const exactSha256 = bytesToHex(await sha256Bytes(artifactBytes));
    if (exactSha256 !== node.artifact.sha256) {
      throw new Error(
        `Isomorphic node "${checkedNode.nodeId}" artifact hash mismatch: expected ${node.artifact.sha256}, received ${exactSha256}.`,
      );
    }

    const publisherPath = path.isAbsolute(node.artifact.publisher)
      ? node.artifact.publisher
      : path.resolve(flowBase, node.artifact.publisher);
    const publisher = dependency.publisherRecord
      ? dependency.publisherRecord
      : JSON.parse(await readFile(publisherPath, "utf8"));
    // A publisher whose own record says developmentOnly is refused, always,
    // as through 0.10.4: allowTestSigner does not admit it.
    if (publisher?.developmentOnly === true) {
      throw new Error(
        `Isomorphic node "${checkedNode.nodeId}" is signed only by a development publisher.`,
      );
    }
    // A publisher file says what it likes about itself; the SDK's public test
    // key is a development signer whatever its record claims, and is admitted
    // only when the caller says so (allowTestSigner). Only the test KEY is
    // gated by that option.
    if (isSdkTestSigner(publisher?.publicKeyHex) && allowTestSigner !== true) {
      throw new Error(
        `Isomorphic node "${checkedNode.nodeId}" is signed by the SDK's public test key (keyId ${SDK_TEST_SIGNER_KEY_ID}), a development signer; pass allowTestSigner: true to compile it.`,
      );
    }
    // A post-quantum verification key, hex: ML-DSA-65 (3904 characters),
    // ML-DSA-87 (5184) or SLH-DSA-SHA2-256s (128). A 32-byte Ed25519 key is
    // classical and refused by verifyModuleArtifact by name.
    if (!/^[0-9a-f]+$/.test(publisher?.publicKeyHex ?? "") || ![3904, 5184, 128].includes(publisher.publicKeyHex.length)) {
      throw new Error(
        `Isomorphic node "${checkedNode.nodeId}" publisher has no valid post-quantum (ML-DSA-65) public key.`,
      );
    }
    let verification;
    try {
      verification = await verifyModuleArtifact(artifactBytes, {
        trustedPublicKeys: [publisher.publicKeyHex],
        requireSignature: true,
      });
    } catch (error) {
      if (error?.code === "legacy_module_signature" || error?.code === "legacy_bundle_signature") {
        error.message = `Isomorphic node "${checkedNode.nodeId}": ${error.message}`;
      }
      throw error;
    }
    // WHAT THE FLOW LANE REQUIRES OF A SIGNATURE: the one form, the
    // `SDN-MODULE-PUBLICATION-V1 || 0x00 || sha256(portable)` statement, which
    // covers the ENTIRE trailer-stripped payload (the code, every data segment,
    // every section left in it). It does not bind the trailer around it; the
    // flow document's own artifact.sha256 check above pins the exact file
    // bytes, so nothing the compiler consumes is left unbound. The two forms
    // without a statement domain were removed in 0.11.0 and verifyModuleArtifact
    // refuses them by name before this line.
    if (
      !verification.verified ||
      verification.statementDomain !== DOMAIN_MODULE_PUBLICATION_V1
    ) {
      throw new Error(
        `Isomorphic node "${checkedNode.nodeId}" artifact signature is not a verified ` +
          `signature under the ${DOMAIN_MODULE_PUBLICATION_V1} statement domain.`,
      );
    }
    verifiedByPluginId.set(checkedNode.pluginId, {
      artifactBytes,
      artifactPath,
      publisher,
      publisherPath,
      sha256: exactSha256,
      verification,
    });
  }
  return verifiedByPluginId;
}

// ---------------------------------------------------------------------------
// Flow document + dependency loading
// ---------------------------------------------------------------------------

export async function loadFlowDocument(flowPath) {
  const raw = await readFile(flowPath, "utf8");
  const flow = JSON.parse(raw);
  if (!flow || typeof flow !== "object" || Array.isArray(flow)) {
    throw new Error(`Flow document ${flowPath} must be a JSON object.`);
  }
  return flow;
}

async function loadDependencyFromDirectory(dir) {
  const manifestPath = path.join(dir, "plugin-manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (!manifest?.pluginId) {
    return null;
  }
  const entry = {
    pluginId: manifest.pluginId,
    dir,
    manifestPath,
    manifest,
    normalized: normalizeManifestForSdnFlow(manifest),
    wasmPath: path.join(dir, "dist", "isomorphic", "module.wasm"),
    guestLink: null,
  };
  const readGuestLink = async (dirname) => {
    const guestLinkDir = path.join(dir, "dist", dirname);
    const [objectBytes, metadata] = await Promise.all([
      readFile(path.join(guestLinkDir, GUEST_LINK_OBJECT_FILENAME)),
      readFile(path.join(guestLinkDir, GUEST_LINK_METADATA_FILENAME), "utf8").then(JSON.parse),
    ]);
    return { objectBytes: new Uint8Array(objectBytes), metadata, guestLinkDir };
  };
  try {
    entry.guestLink = await readGuestLink("guest-link");
  } catch {
    entry.guestLink = null;
  }
  // Optional engine-linked object variant (compiled -DSDN_FLATSQL_LINKED):
  // used instead of guestLink when the flow compiles in linked mode.
  try {
    entry.guestLinkLinked = await readGuestLink(GUEST_LINK_LINKED_DIRNAME);
  } catch {
    entry.guestLinkLinked = null;
  }
  // Shared library objects the guest-link metadata lists (metadata.version 2):
  // outside the try above, so a listed library that is missing or does not
  // hash to its recorded sha256 fails the flow rather than dropping the module.
  for (const guestLink of [entry.guestLink, entry.guestLinkLinked]) {
    if (guestLink) guestLink.libraries = await readGuestLinkLibraries(guestLink, manifest.pluginId);
  }
  return entry;
}


async function scanForDependencyDirs(root, found) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  if (entries.some((entry) => entry.isFile() && entry.name === "plugin-manifest.json")) {
    found.push(root);
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIPPED_SCAN_DIRECTORIES.has(entry.name)) {
      continue;
    }
    await scanForDependencyDirs(path.join(root, entry.name), found);
  }
}

/**
 * Resolve dependency module packages for a flow. `depsPath` is either a JSON
 * file mapping pluginId -> package directory, or a directory root that is
 * scanned recursively for `plugin-manifest.json` packages (dist/ trees are
 * skipped; each package's dist/guest-link is picked up when present).
 * Returns Map<pluginId, dependencyEntry>.
 */
export async function resolveFlowDependencies({ depsPath, cwd = process.cwd() } = {}) {
  const dependencies = new Map();
  if (!depsPath) {
    return dependencies;
  }
  const resolved = path.resolve(cwd, depsPath);
  const candidateDirs = [];
  if (resolved.endsWith(".json")) {
    const map = JSON.parse(await readFile(resolved, "utf8"));
    for (const dir of Object.values(map)) {
      candidateDirs.push(path.resolve(path.dirname(resolved), dir));
    }
  } else {
    await scanForDependencyDirs(resolved, candidateDirs);
  }
  for (const dir of candidateDirs) {
    const entry = await loadDependencyFromDirectory(dir);
    if (entry && !dependencies.has(entry.pluginId)) {
      dependencies.set(entry.pluginId, entry);
    }
  }
  return dependencies;
}

// ---------------------------------------------------------------------------
// Validation — flow check
// ---------------------------------------------------------------------------

function findMethod(normalizedManifest, methodId) {
  return (normalizedManifest?.methods ?? []).find(
    (method) => method.methodId === methodId,
  ) ?? null;
}

function portAcceptedTypes(port) {
  const types = [];
  for (const typeSet of port?.acceptedTypeSets ?? []) {
    for (const type of typeSet?.allowedTypes ?? []) {
      types.push(type);
    }
  }
  return types;
}

function concreteTypesByWireFormat(types, wireFormat) {
  return types.filter(
    (typeRef) =>
      typeRef?.acceptsAnyFlatbuffer !== true &&
      getPayloadTypeWireFormat(typeRef) === wireFormat,
  );
}

function resolveEdgeTypeContract(fromTypes, toTypes) {
  const fromCanonical = concreteTypesByWireFormat(fromTypes, "flatbuffer");
  const toCanonical = concreteTypesByWireFormat(toTypes, "flatbuffer");
  const fromAligned = concreteTypesByWireFormat(fromTypes, "aligned-binary");
  const toAligned = concreteTypesByWireFormat(toTypes, "aligned-binary");

  // WILDCARD PARTICIPATION — application-blind ports.
  //
  // A port declaring `acceptsAnyFlatbuffer` is generic ON PURPOSE.
  // `hostcap/http-request`, `storage-ingest`, `clock`, `random`, `file` and the
  // flow compiler's OWN synthesized egress ports (see wildcardPortDefinition,
  // "for graph endpoints whose backing manifest port cannot be resolved")
  // cannot name one concrete SDS identity, because they are generic by
  // construction. 65 shipped manifests across every module family declare one.
  //
  // concreteTypesByWireFormat() deliberately filters wildcards out, so such a
  // port has a NON-EMPTY `types` array but ZERO concrete entries. Without the
  // cases below it falls past BOTH the `length === 0` host-boundary checks (its
  // array is not empty) AND the concrete-vs-concrete loop (it has no concrete
  // entries), landing on the null return that reads as the self-contradictory
  // "* does not satisfy *" — a wildcard failing to satisfy a wildcard. That
  // made the shipped, live-deployed celestrak ingest family (gp/satcat/spw +
  // the publish-trigger variants) unbuildable: 36 errors on `flow check`.
  //
  // Resolved HERE, before the concrete paths, and ONLY when a side has no
  // concrete alternative — a port declaring both a wildcard and a concrete
  // identity still takes the strict path below, so nothing is widened for
  // typed edges.
  const isWildcardOnly = (types, canonical, aligned) =>
    canonical.length === 0 &&
    aligned.length === 0 &&
    types.some((type) => type?.acceptsAnyFlatbuffer === true);

  const fromWildcardOnly = isWildcardOnly(fromTypes, fromCanonical, fromAligned);
  const toWildcardOnly = isWildcardOnly(toTypes, toCanonical, toAligned);

  // A generic port meeting a genuinely UNTYPED host boundary (the flow egress
  // sink declares no types at all, so it is neither concrete nor wildcard).
  // Both sides are application-blind, so this is the same untyped byte edge as
  // wildcard -> wildcard.
  if (
    (fromWildcardOnly && toTypes.length === 0) ||
    (toWildcardOnly && fromTypes.length === 0)
  ) {
    return {
      schemaName: null,
      fileIdentifier: null,
      schemaVersion: null,
      schemaHash: null,
      rootTypeName: null,
      compatibleWireFormats: ["flatbuffer"],
      canonical: { producer: null, consumer: null },
      aligned: null,
      wildcard: true,
    };
  }

  if (fromWildcardOnly && toWildcardOnly) {
    // Generic -> generic: a legitimate untyped byte edge (http-request ->
    // flow egress). No canonical identity exists to record here, and inventing
    // one would be a claim the runtime cannot honour.
    return {
      schemaName: null,
      fileIdentifier: null,
      schemaVersion: null,
      schemaHash: null,
      rootTypeName: null,
      compatibleWireFormats: ["flatbuffer"],
      canonical: { producer: null, consumer: null },
      aligned: null,
      wildcard: true,
    };
  }
  if (fromWildcardOnly && toCanonical.length === 1) {
    // Generic producer into a typed consumer: the edge carries the CONSUMER's
    // identity — exactly what the host-boundary case below does for an
    // untyped side.
    const canonical = toCanonical[0];
    return {
      schemaName: canonical.schemaName ?? null,
      fileIdentifier: canonical.fileIdentifier ?? null,
      schemaVersion: canonical.schemaVersion ?? null,
      schemaHash: canonical.schemaHash ?? null,
      rootTypeName: canonical.rootTypeName ?? null,
      compatibleWireFormats: ["flatbuffer"],
      canonical: { producer: null, consumer: canonical },
      aligned: null,
      wildcard: true,
    };
  }
  if (toWildcardOnly && fromCanonical.length === 1) {
    // Typed producer into a generic consumer: the edge carries the PRODUCER's.
    const canonical = fromCanonical[0];
    return {
      schemaName: canonical.schemaName ?? null,
      fileIdentifier: canonical.fileIdentifier ?? null,
      schemaVersion: canonical.schemaVersion ?? null,
      schemaHash: canonical.schemaHash ?? null,
      rootTypeName: canonical.rootTypeName ?? null,
      compatibleWireFormats: ["flatbuffer"],
      canonical: { producer: canonical, consumer: null },
      aligned: null,
      wildcard: true,
    };
  }

  // Host-model graph boundaries are not PLG ports. They remain
  // application-blind byte ingress/egress and therefore support only the
  // concrete canonical identity declared by the module-facing side.
  if (fromTypes.length === 0 && toCanonical.length === 1) {
    const canonical = toCanonical[0];
    return {
      schemaName: canonical.schemaName ?? null,
      fileIdentifier: canonical.fileIdentifier ?? null,
      schemaVersion: canonical.schemaVersion ?? null,
      schemaHash: canonical.schemaHash ?? null,
      rootTypeName: canonical.rootTypeName ?? null,
      compatibleWireFormats: ["flatbuffer"],
      canonical: { producer: null, consumer: canonical },
      aligned: null,
    };
  }
  if (toTypes.length === 0 && fromCanonical.length === 1) {
    const canonical = fromCanonical[0];
    return {
      schemaName: canonical.schemaName ?? null,
      fileIdentifier: canonical.fileIdentifier ?? null,
      schemaVersion: canonical.schemaVersion ?? null,
      schemaHash: canonical.schemaHash ?? null,
      rootTypeName: canonical.rootTypeName ?? null,
      compatibleWireFormats: ["flatbuffer"],
      canonical: { producer: canonical, consumer: null },
      aligned: null,
    };
  }

  for (const producerCanonical of fromCanonical) {
    const consumerCanonical = toCanonical.find((candidate) =>
      payloadSchemaIdentitiesEqual(producerCanonical, candidate),
    );
    if (!consumerCanonical) continue;

    const producerAligned = fromAligned.find((candidate) =>
      payloadSchemaIdentitiesEqual(producerCanonical, candidate),
    );
    const consumerAligned = toAligned.find((candidate) =>
      payloadSchemaIdentitiesEqual(consumerCanonical, candidate),
    );
    // THE ALIGNED PEER IS AN OPTIMISATION, NOT A PRECONDITION.
    //
    // This used to hard-error (`edge-missing-representation-pair`) whenever
    // either port lacked an aligned-binary peer for the shared canonical
    // identity — which made a plain canonical FlatBuffer edge ILLEGAL. It
    // contradicted the compliance layer, which emits `no-aligned-peer` as a
    // WARNING and says in as many words that having no peer "is correct for a
    // variable-length record" and that the peer should be declared "only if the
    // record has a FIXED aligned layout". A variable-length $CAQ query frame has
    // no fixed layout and can never declare one, so under the old rule
    // data-retrieval could not be compiled at all.
    //
    // The aligned representation only exists to offer the shared-arena zero-copy
    // route. When BOTH ports declare it, the edge advertises it (and the layouts
    // must then agree — that check is still fatal). When either side does not,
    // the mutually available representation is the canonical FlatBuffer, which
    // is exactly the "canonical fallback" the sibling diagnostics name.
    const alignedPair = Boolean(producerAligned && consumerAligned);
    if (
      alignedPair &&
      !alignedPayloadLayoutsCompatible(producerAligned, consumerAligned)
    ) {
      return {
        errorCode: "edge-aligned-layout-mismatch",
        errorMessage:
          `Aligned-binary peers for ${producerCanonical.schemaName ?? "the SDS type"} ` +
          "declare incompatible byteLength, fixedStringLength, or requiredAlignment metadata.",
      };
    }

    return {
      schemaName: producerCanonical.schemaName ?? null,
      fileIdentifier: producerCanonical.fileIdentifier ?? null,
      schemaVersion: producerCanonical.schemaVersion ?? null,
      schemaHash: producerCanonical.schemaHash ?? null,
      rootTypeName: producerCanonical.rootTypeName ?? null,
      compatibleWireFormats: alignedPair
        ? ["flatbuffer", "aligned-binary"]
        : ["flatbuffer"],
      canonical: {
        producer: producerCanonical,
        consumer: consumerCanonical,
      },
      aligned: alignedPair
        ? { producer: producerAligned, consumer: consumerAligned }
        : null,
    };
  }
  return null;
}

function describeTypes(types) {
  if (types.length === 0) return "(untyped)";
  return types
    .map((type) =>
      type.acceptsAnyFlatbuffer
        ? "*"
        : `${type.schemaName ?? "?"}${type.fileIdentifier ? `/${type.fileIdentifier}` : ""}`,
    )
    .join("|");
}

function inspectPortWireContract(port) {
  if (!port) {
    return {
      untyped: true,
      wildcardOnly: false,
      canonical: null,
      canonicalCount: 0,
      aligned: null,
      alignedCount: 0,
      types: [],
    };
  }
  const types = portAcceptedTypes(port);
  const canonicalTypes = concreteTypesByWireFormat(types, "flatbuffer");
  const alignedTypes = concreteTypesByWireFormat(types, "aligned-binary");
  const wildcardOnly =
    canonicalTypes.length === 0 &&
    alignedTypes.length === 0 &&
    types.some((type) => type?.acceptsAnyFlatbuffer === true);
  return {
    untyped: types.length === 0,
    wildcardOnly,
    canonical: canonicalTypes.length === 1 ? canonicalTypes[0] : null,
    canonicalCount: canonicalTypes.length,
    aligned: alignedTypes.length === 1 ? alignedTypes[0] : null,
    alignedCount: alignedTypes.length,
    types,
  };
}

function comparePortWireContracts(left, right) {
  if (left.untyped || right.untyped) {
    if (left.untyped !== right.untyped) {
      return {
        kind: "identity",
        reason: `${describeTypes(left.types)} vs ${describeTypes(right.types)}`,
      };
    }
    return null;
  }
  if (left.wildcardOnly !== right.wildcardOnly) {
    return {
      kind: "identity",
      reason: `${describeTypes(left.types)} vs ${describeTypes(right.types)} (wildcard/opaque vs concrete SDS type)`,
    };
  }
  if (left.wildcardOnly && right.wildcardOnly) {
    return null;
  }
  if (left.canonical && right.canonical) {
    if (!payloadSchemaIdentitiesEqual(left.canonical, right.canonical)) {
      return {
        kind: "identity",
        reason: `${describeTypes(left.types)} vs ${describeTypes(right.types)}`,
      };
    }
    if (
      left.aligned &&
      right.aligned &&
      !alignedPayloadLayoutsCompatible(left.aligned, right.aligned)
    ) {
      return {
        kind: "aligned-layout",
        reason:
          `incompatible aligned-binary layouts for ${left.canonical.schemaName ?? "the SDS type"}`,
      };
    }
  }
  return null;
}

function compareSharedPortContracts(
  leftPort,
  leftContract,
  rightPort,
  rightContract,
  { checkStreamBounds = false } = {},
) {
  const wireMismatch = comparePortWireContracts(leftContract, rightContract);
  if (wireMismatch) return wireMismatch;
  if (Boolean(leftContract.aligned) !== Boolean(rightContract.aligned)) {
    return {
      kind: "aligned-presence",
      reason:
        "one port declares an aligned-binary peer while the other is canonical-only",
    };
  }
  if (checkStreamBounds && leftPort && rightPort) {
    const leftMin = Number(leftPort.minStreams ?? 1);
    const leftMax = Number(leftPort.maxStreams ?? 1);
    const rightMin = Number(rightPort.minStreams ?? 1);
    const rightMax = Number(rightPort.maxStreams ?? 1);
    if (
      Number.isInteger(leftMin) &&
      Number.isInteger(leftMax) &&
      Number.isInteger(rightMin) &&
      Number.isInteger(rightMax) &&
      Math.max(leftMin, rightMin) > Math.min(leftMax, rightMax)
    ) {
      return {
        kind: "stream-bounds",
        reason: `disjoint stream bounds [${leftMin}..${leftMax}] vs [${rightMin}..${rightMax}]`,
      };
    }
  }
  return null;
}

function mergeCompatiblePortDefinition(existingPort, nextPort) {
  if (!existingPort || !nextPort) return existingPort;
  if (typeof existingPort.required === "boolean" && typeof nextPort.required === "boolean") {
    existingPort.required = existingPort.required || nextPort.required;
  }
  if (Number.isInteger(existingPort.minStreams) && Number.isInteger(nextPort.minStreams)) {
    existingPort.minStreams = Math.max(existingPort.minStreams, nextPort.minStreams);
  }
  if (Number.isInteger(existingPort.maxStreams) && Number.isInteger(nextPort.maxStreams)) {
    existingPort.maxStreams = Math.min(existingPort.maxStreams, nextPort.maxStreams);
  }
  return existingPort;
}

// Each egress port becomes an output port of the compiled flow, and a module output port carries exactly one
// record type (one acceptedTypeSet: one canonical type and its optional aligned peer; pluginCompliance
// invalid-accepted-type-set-count). Producers of different types cannot share one.
const EGRESS_ONE_TYPE =
  "A flow output port carries one record type: give each type its own egress port " +
  "(for example egress.notice for FlowNotice frames and egress.result for IngestResult frames).";

function isHostModelNode(node) {
  const kind = String(node?.kind ?? "").toLowerCase();
  return node?.dispatchModel === "host" || kind === "sink" || kind === "source";
}

function requestedNodeDispatchModel(node) {
  const requested = String(node?.dispatchModel ?? "").trim().toLowerCase();
  return requested || null;
}

function validateIsomorphicArtifactLock(node, issues, location) {
  const artifact = node?.artifact;
  const valid =
    artifact &&
    typeof artifact === "object" &&
    !Array.isArray(artifact) &&
    typeof artifact.path === "string" &&
    artifact.path.trim().length > 0 &&
    typeof artifact.publisher === "string" &&
    artifact.publisher.trim().length > 0 &&
    typeof artifact.sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(artifact.sha256);
  if (valid) return;
  pushIssue(
    issues,
    "error",
    "missing-isomorphic-artifact-lock",
    `Isomorphic node "${node?.nodeId ?? "?"}" must bind artifact.path, artifact.publisher, and an exact lowercase SHA-256 digest.`,
    `${location}.artifact`,
  );
}

function capabilityId(capability) {
  if (typeof capability === "string") return capability;
  return capability?.capability ?? null;
}

function normalizedCapabilityIds(capabilities) {
  const ids = [];
  const seen = new Set();
  for (const capability of Array.isArray(capabilities) ? capabilities : []) {
    const id = String(capabilityId(capability) ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function selectedGuestLink(dependency, engineLinked) {
  if (!dependency) return null;
  return engineLinked
    ? (dependency.guestLinkLinked ?? dependency.guestLink ?? null)
    : (dependency.guestLink ?? null);
}

function normalizeGuestThreadModel(value) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return FLOW_THREAD_MODEL.SINGLE_THREAD;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === FLOW_THREAD_MODEL.SINGLE_THREAD) {
    return FLOW_THREAD_MODEL.SINGLE_THREAD;
  }
  if (normalized === WASI_SEQUENTIAL_THREAD_MODEL) {
    return FLOW_THREAD_MODEL.WASI_SEQUENTIAL;
  }
  if (
    normalized === FLOW_THREAD_MODEL.WASI_THREADS ||
    normalized === HISTORICAL_PTHREAD_THREAD_MODEL
  ) {
    return FLOW_THREAD_MODEL.WASI_THREADS;
  }
  return null;
}

function resolveNodeCapabilitySlice(entry, guestLink) {
  if (Array.isArray(entry.node?.capabilities)) {
    return {
      capabilities: normalizedCapabilityIds(entry.node.capabilities),
      source: "node",
    };
  }
  const guestCapabilities = guestLink?.metadata?.capabilities ?? guestLink?.capabilities;
  if (Array.isArray(guestCapabilities)) {
    return {
      capabilities: normalizedCapabilityIds(guestCapabilities),
      source: "guest-link",
    };
  }
  return {
    capabilities: normalizedCapabilityIds(entry.dependency?.manifest?.capabilities),
    source: "manifest",
  };
}

// A module manifest's own DEPENDENCIES entries (PLG PluginDependency:
// PLUGIN_ID / MIN_VERSION / MAX_VERSION) — component dependencies (linked
// libraries such as the flatsql engine module), NOT graph nodes.
function normalizeManifestDependency(entry) {
  if (typeof entry === "string") {
    return entry.trim() ? { pluginId: entry.trim(), minVersion: null, maxVersion: null } : null;
  }
  const pluginId =
    entry?.pluginId ?? entry?.PLUGIN_ID ?? entry?.plugin_id ?? null;
  if (!pluginId || typeof pluginId !== "string") {
    return null;
  }
  return {
    pluginId,
    minVersion:
      entry?.minVersion ?? entry?.MIN_VERSION ?? entry?.min_version ?? entry?.version ?? null,
    maxVersion: entry?.maxVersion ?? entry?.MAX_VERSION ?? entry?.max_version ?? null,
  };
}

function manifestDependencies(manifest) {
  const raw = manifest?.dependencies ?? manifest?.DEPENDENCIES ?? [];
  return (Array.isArray(raw) ? raw : [])
    .map(normalizeManifestDependency)
    .filter(Boolean);
}

/**
 * Walk node modules' manifest DEPENDENCIES transitively and collect the
 * flow's COMPONENT dependency set (deduped, version-bound). Resolvable
 * components contribute their declared capabilities to the union; components
 * that cannot be resolved from the dependency set are reported as warnings
 * but still propagated into the emitted bundle's DEPENDENCIES.
 */
function collectComponentDependencies({ nodePluginIds, dependencies, issues, capabilities }) {
  const components = new Map();
  const visited = new Set(nodePluginIds);
  const queue = [];
  for (const pluginId of nodePluginIds) {
    const dependency = dependencies.get(pluginId);
    for (const declared of manifestDependencies(dependency?.manifest)) {
      queue.push({ declared, declaredBy: pluginId });
    }
  }
  while (queue.length > 0) {
    const { declared, declaredBy } = queue.shift();
    const existing = components.get(declared.pluginId);
    if (existing) {
      if (
        declared.minVersion &&
        existing.minVersion &&
        declared.minVersion !== existing.minVersion
      ) {
        pushIssue(
          issues,
          "warning",
          "component-version-conflict",
          `Component dependency "${declared.pluginId}" is declared with conflicting version bindings ` +
            `("${existing.minVersion}" by ${existing.declaredBy.join(", ")} vs "${declared.minVersion}" by ${declaredBy}); ` +
            `keeping "${existing.minVersion}".`,
          "flow.dependencies",
        );
      }
      if (!existing.declaredBy.includes(declaredBy)) {
        existing.declaredBy.push(declaredBy);
      }
      continue;
    }
    const resolved = dependencies.get(declared.pluginId) ?? null;
    const record = {
      pluginId: declared.pluginId,
      minVersion: declared.minVersion ?? resolved?.manifest?.version ?? null,
      maxVersion: declared.maxVersion ?? null,
      resolved: Boolean(resolved),
      declaredBy: [declaredBy],
    };
    components.set(declared.pluginId, record);
    if (resolved) {
      for (const capability of resolved.manifest?.capabilities ?? []) {
        const id = capabilityId(capability);
        if (id) capabilities.add(id);
      }
      if (!visited.has(declared.pluginId)) {
        visited.add(declared.pluginId);
        for (const transitive of manifestDependencies(resolved.manifest)) {
          queue.push({ declared: transitive, declaredBy: declared.pluginId });
        }
      }
    } else {
      pushIssue(
        issues,
        "warning",
        "unresolved-component-dependency",
        `Component dependency "${declared.pluginId}" (declared by "${declaredBy}") is not resolvable from the ` +
          "dependency set; it is propagated into the bundle DEPENDENCIES but neither its capabilities nor its " +
          "runtimeTargets can be verified — so it constrains neither the flow's capability union nor its " +
          "derived runtime targets, and the composed artifact may claim a runtime this component cannot reach.",
        "flow.dependencies",
      );
    }
  }
  return [...components.values()].sort((a, b) => a.pluginId.localeCompare(b.pluginId));
}

// Per-leg incompatibility, read from the ONE table in capabilities.js rather
// than a browser-only constant. An engine-hosted capability
// (scene_access/entity_access/render_hooks) is browser-ONLY, so the leg it
// narrows away is `wasmedge`; the old browser-only form could only ever
// subtract `browser`, which is how a flow that needs the engine ended up
// unable to target the runtime the engine lives in.
const LegIncompatibleCapabilitySets = Object.freeze(
  Object.fromEntries(
    Object.entries(LegIncompatibleCapabilityIds).map(([leg, ids]) => [
      leg,
      new Set(ids),
    ]),
  ),
);

function declaredRuntimeTargets(manifest) {
  const declared = Array.isArray(manifest?.runtimeTargets)
    ? manifest.runtimeTargets
        .map((target) => String(target ?? "").trim().toLowerCase())
        .filter(Boolean)
    : [];
  return declared.length > 0 ? declared : null;
}

/**
 * collectFlowRuntimeTargets derives the COMPOSED artifact's runtimeTargets from
 * its constituents instead of asserting a fixed pair.
 *
 * A flow runs only where ALL of its parts run, so the composition's target set
 * is the INTERSECTION of the declared target sets of every node plugin and
 * every resolved component dependency, taken inside the universe a composed
 * artifact can reach at all (browser + WasmEdge). A part that declares no
 * targets is unconstraining — it says nothing, so it subtracts nothing. The
 * admission test is `runtimeTargetSatisfies`, THE SAME ONE every loader uses,
 * so a declaration cannot mean one thing to the compiler and another at the
 * door.
 *
 * The CAPABILITY UNION subtracts too. A declared target set is not the only
 * way a part can be non-browser: a plugin that carries `wallet_sign` and
 * simply omits `runtimeTargets` says nothing about where it runs, yet the
 * composition provably cannot run in a browser, because compliance forbids
 * exactly that capability against a browser target. Deriving only from the
 * declarations left the commonest manifest shape re-creating the original
 * defect — the compiler stamping a target its own compliance pass then
 * rejects. So a leg is also dropped whenever the flow's capability union meets
 * that leg's entry in `LegIncompatibleCapabilityIds`, and the diagnostic names
 * the capability that cost it. That table is per-leg, not browser-only: the
 * engine-hosted capabilities (scene_access/entity_access/render_hooks) narrow
 * away `wasmedge`, in the other direction.
 *
 * This is the difference between a truthful manifest and a wish. The hardcoded
 * ["browser","wasmedge"] made every composition claim the browser, which made
 * `capability-runtime-conflict` fire on any flow containing a node with a
 * browser-incompatible capability (wallet_sign, tcp, storage_write, …) — so a
 * WasmEdge-only flow was not merely mislabelled, it was IMPOSSIBLE TO BAKE.
 * Deriving the set keeps the real invariant intact (a browser-incompatible
 * capability and a browser target still cannot coexist) while letting the
 * legitimate WasmEdge-only composition exist.
 */
function collectFlowRuntimeTargets({
  resolvedNodes,
  componentDependencies,
  dependencies,
  capabilities,
  issues,
}) {
  let targets = new Set(COMPOSED_FLOW_RUNTIME_TARGET_UNIVERSE);
  // pluginId -> the declared set, for the diagnostic when nothing survives.
  const constraints = new Map();
  // target -> why it is gone. Losing a runtime is never silent.
  const droppedBecause = new Map();

  const narrow = (allowed, reasonFor) => {
    for (const target of [...targets]) {
      if (allowed(target)) continue;
      targets.delete(target);
      if (!droppedBecause.has(target)) {
        droppedBecause.set(target, reasonFor(target));
      }
    }
  };

  const consider = (pluginId, manifest) => {
    if (!pluginId || constraints.has(pluginId)) return;
    const declared = declaredRuntimeTargets(manifest);
    if (!declared) return;
    constraints.set(pluginId, [...declared].sort());
    // ONE RULE, shared with the loaders (`runtimeTargetSatisfies`). Two rules
    // for one field is how a manifest comes to mean different things to the
    // compiler and to the door: a `["wasi","wasmedge"]` part had the browser
    // leg stripped from every flow it joined while the browser harness happily
    // admitted that same declaration. `wasi` is the portability baseline, so
    // it admits both legs unless the part's own capabilities say otherwise;
    // proof-based narrowing is the capability-union pass below.
    narrow(
      (target) =>
        runtimeTargetSatisfies(declared, target, manifest?.capabilities),
      () =>
        `"${pluginId}" declares runtimeTargets [${[...declared].sort().join(", ")}]`,
    );
  };

  for (const entry of resolvedNodes) {
    if (!entry?.dependency) continue;
    consider(entry.node?.pluginId, entry.dependency.manifest);
  }
  for (const component of componentDependencies ?? []) {
    if (!component?.resolved) continue;
    consider(
      component.pluginId,
      dependencies.get(component.pluginId)?.manifest,
    );
  }

  const unionCapabilities = [...(capabilities ?? [])];
  for (const leg of COMPOSED_FLOW_RUNTIME_TARGET_UNIVERSE) {
    const incompatible = LegIncompatibleCapabilitySets[leg];
    if (!incompatible) continue;
    const offending = unionCapabilities
      .filter((capability) => incompatible.has(capability))
      .sort();
    if (offending.length === 0) continue;
    narrow(
      (target) => target !== leg,
      () =>
        `the flow's capability union contains ${offending
          .map((capability) => `"${capability}"`)
          .join(", ")}, which the canonical ${leg} runtime target cannot serve`,
    );
  }

  const ordered = COMPOSED_FLOW_RUNTIME_TARGET_UNIVERSE.filter((target) =>
    targets.has(target),
  );
  const reasons = [...droppedBecause.entries()]
    .map(([target, why]) => `${target} (${why})`)
    .join("; ");
  if (ordered.length === 0) {
    pushIssue(
      issues,
      "error",
      "empty-runtime-target-intersection",
      "No runtime runs every part of this flow: every candidate target was ruled " +
        `out — ${reasons}. A composed flow can only target the runtimes shared by ` +
        "all of its nodes and resolved component dependencies; split the flow, or " +
        "widen the constraining plugin's runtimeTargets.",
      "flow.nodes",
    );
  } else if (droppedBecause.size > 0) {
    pushIssue(
      issues,
      "warning",
      "narrowed-runtime-targets",
      `This flow composes to runtimeTargets [${ordered.join(", ")}] — narrower than ` +
        `the isomorphic pair. Dropped: ${reasons}. The artifact is still written to ` +
        "dist/isomorphic/module.wasm, but it is NOT loadable on the dropped runtime " +
        "and every harness for that leg will refuse it by name.",
      "flow.nodes",
    );
  }
  return ordered;
}

/**
 * Rebuild the derived target set from a check record produced by an older SDK
 * (one with no `runtimeTargets` field). Issues are discarded here on purpose —
 * the caller re-raises the only one that matters, an empty result, as a throw.
 */
function recomputeFlowRuntimeTargets(check, dependencies) {
  return collectFlowRuntimeTargets({
    resolvedNodes: (check?.nodes ?? [])
      .filter((node) => node.dispatchModel !== "host")
      .map((node) => ({
        node,
        dependency: dependencies.get(node.pluginId) ?? null,
      }))
      .filter((entry) => entry.dependency),
    componentDependencies: check?.componentDependencies,
    dependencies,
    capabilities: check?.capabilities ?? [],
    issues: [],
  });
}

/**
 * findFlowCycles returns every elementary cycle reachable in the node graph
 * as { nodeIds, edges } (iterative DFS with back-edge extraction; each cycle
 * reported once). Self-loops are cycles of length one.
 */
export function findFlowCycles(nodes, edges) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  const out = new Map();
  for (const node of nodes) {
    if (!node?.nodeId) continue;
    color.set(node.nodeId, WHITE);
    out.set(node.nodeId, []);
  }
  for (const edge of edges) {
    if (out.has(edge?.fromNodeId) && color.has(edge?.toNodeId)) {
      out.get(edge.fromNodeId).push(edge);
    }
  }

  const cycles = [];
  const seen = new Set();
  const stack = [];

  const visit = (start) => {
    const frames = [{ nodeId: start, edgeIdx: 0 }];
    color.set(start, GRAY);
    stack.push(start);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      const nodeEdges = out.get(frame.nodeId) ?? [];
      if (frame.edgeIdx >= nodeEdges.length) {
        color.set(frame.nodeId, BLACK);
        stack.pop();
        frames.pop();
        continue;
      }
      const edge = nodeEdges[frame.edgeIdx];
      frame.edgeIdx += 1;
      const next = edge.toNodeId;
      const state = color.get(next);
      if (state === GRAY) {
        // Back edge: extract the cycle from the stack.
        const at = stack.indexOf(next);
        const nodeIds = stack.slice(at);
        const key = [...nodeIds].sort().join("\0");
        if (!seen.has(key)) {
          seen.add(key);
          const cycleEdges = [];
          for (let i = 0; i < nodeIds.length; i += 1) {
            const from = nodeIds[i];
            const to = nodeIds[(i + 1) % nodeIds.length];
            const found = (out.get(from) ?? []).find((candidate) => candidate.toNodeId === to);
            if (found) cycleEdges.push(found);
          }
          cycles.push({ nodeIds, edges: cycleEdges });
        }
      } else if (state === WHITE) {
        color.set(next, GRAY);
        stack.push(next);
        frames.push({ nodeId: next, edgeIdx: 0 });
      }
    }
  };

  for (const nodeId of color.keys()) {
    if (color.get(nodeId) === WHITE) visit(nodeId);
  }
  return cycles;
}

// edgeIsBounded: a cycle edge is safe only with a finite queue bound and a
// policy that cannot grow the queue without limit.
function edgeIsBounded(edge) {
  const policy = String(edge?.backpressurePolicy ?? "queue").toLowerCase();
  const depth = Number(edge?.queueDepth ?? 1);
  const boundedPolicy = policy === "queue" || policy === "drop-oldest" || policy === "drop-newest";
  return boundedPolicy && Number.isFinite(depth) && depth > 0 && depth <= 65536;
}

// ---------------------------------------------------------------------------
// Flow-manifest `api` block validation (gateway loop G.1 extension, validated
// since G.2). The block is declarative OpenAPI metadata copied VERBATIM into
// the compiled bundle and parsed at mount time by the host's OpenAPI
// generator, so shape errors would otherwise surface only as a wrong or
// missing spec entry on a live node. Rules mirror the host-side reader
// (sdn-server internal/flowrt/apidoc.go + internal/api/docs.go).
// ---------------------------------------------------------------------------

const FLOW_API_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const FLOW_API_PARAM_LOCATIONS = new Set(["query", "path", "header", "cookie"]);
const FLOW_API_TEMPLATE_SEGMENT = /^\{[A-Za-z_][A-Za-z0-9_]*\}$/;

function flowAPIPathTemplateParams(path) {
  const params = [];
  for (const segment of String(path ?? "").split("/")) {
    if (FLOW_API_TEMPLATE_SEGMENT.test(segment)) params.push(segment.slice(1, -1));
  }
  return params;
}

function flowAPIPathSegmentValid(segment) {
  if (segment.includes("{") || segment.includes("}")) {
    return FLOW_API_TEMPLATE_SEGMENT.test(segment);
  }
  return true;
}

export function validateFlowAPIDeclaration(flow, issues) {
  const api = flow?.api;
  if (api === undefined || api === null) return;
  if (typeof api !== "object" || Array.isArray(api)) {
    pushIssue(issues, "error", "api-invalid", "flow.api must be an object when present.", "flow.api");
    return;
  }
  if (api.basePath !== undefined) {
    if (typeof api.basePath !== "string" || !api.basePath.startsWith("/")) {
      pushIssue(
        issues,
        "error",
        "api-invalid-base-path",
        'flow.api.basePath must be a string starting with "/" (documentation hint; the node config mount path wins).',
        "flow.api.basePath",
      );
    }
  }
  for (const key of ["tag", "tagDescription"]) {
    if (api[key] !== undefined && typeof api[key] !== "string") {
      pushIssue(issues, "error", "api-invalid-tag", `flow.api.${key} must be a string when present.`, `flow.api.${key}`);
    }
  }
  const routes = api.routes;
  if (!Array.isArray(routes) || routes.length === 0) {
    pushIssue(
      issues,
      "error",
      "api-missing-routes",
      "flow.api.routes must be a non-empty array of route declarations.",
      "flow.api.routes",
    );
    return;
  }
  const seenRoutes = new Set();
  routes.forEach((route, index) => {
    const location = `flow.api.routes[${index}]`;
    if (typeof route !== "object" || route === null || Array.isArray(route)) {
      pushIssue(issues, "error", "api-invalid-route", "Route declaration must be an object.", location);
      return;
    }
    if (typeof route.path !== "string") {
      pushIssue(issues, "error", "api-invalid-route-path", 'Route "path" must be a string (may be "" for the mount root).', location);
    } else {
      if (/\s/.test(route.path)) {
        pushIssue(issues, "error", "api-invalid-route-path", `Route path "${route.path}" must not contain whitespace.`, location);
      }
      for (const segment of route.path.split("/")) {
        if (!flowAPIPathSegmentValid(segment)) {
          pushIssue(
            issues,
            "error",
            "api-invalid-route-path",
            `Route path "${route.path}" has a malformed template segment "${segment}" (expected "{paramName}").`,
            location,
          );
        }
      }
    }
    let method = "GET";
    if (route.method !== undefined) {
      if (typeof route.method !== "string" || !FLOW_API_METHODS.has(route.method.trim().toUpperCase())) {
        pushIssue(
          issues,
          "error",
          "api-invalid-route-method",
          `Route method "${route.method}" is not a valid HTTP method (${[...FLOW_API_METHODS].join(", ")}).`,
          location,
        );
      } else {
        method = route.method.trim().toUpperCase();
      }
    }
    if (typeof route.path === "string") {
      const key = `${method} ${route.path}`;
      if (seenRoutes.has(key)) {
        pushIssue(issues, "error", "api-duplicate-route", `Route "${key}" is declared more than once.`, location);
      }
      seenRoutes.add(key);
    }
    for (const key of ["operationId", "summary", "description"]) {
      if (route[key] !== undefined && typeof route[key] !== "string") {
        pushIssue(issues, "error", "api-invalid-route-field", `Route "${key}" must be a string when present.`, location);
      }
    }
    for (const key of ["anonymous", "deprecated"]) {
      if (route[key] !== undefined && typeof route[key] !== "boolean") {
        pushIssue(issues, "error", "api-invalid-route-field", `Route "${key}" must be a boolean when present.`, location);
      }
    }
    const declaredPathParams = new Set();
    if (route.params !== undefined) {
      if (!Array.isArray(route.params)) {
        pushIssue(issues, "error", "api-invalid-params", 'Route "params" must be an array of OpenAPI parameter objects.', location);
      } else {
        route.params.forEach((param, paramIndex) => {
          const paramLocation = `${location}.params[${paramIndex}]`;
          if (typeof param !== "object" || param === null || Array.isArray(param)) {
            pushIssue(issues, "error", "api-invalid-params", "Parameter must be an OpenAPI parameter object.", paramLocation);
            return;
          }
          if (typeof param.name !== "string" || param.name.length === 0) {
            pushIssue(issues, "error", "api-invalid-params", 'Parameter "name" must be a non-empty string.', paramLocation);
          }
          if (typeof param.in !== "string" || !FLOW_API_PARAM_LOCATIONS.has(param.in)) {
            pushIssue(
              issues,
              "error",
              "api-invalid-params",
              `Parameter "in" must be one of ${[...FLOW_API_PARAM_LOCATIONS].join(", ")}.`,
              paramLocation,
            );
          } else if (param.in === "path" && typeof param.name === "string") {
            declaredPathParams.add(param.name);
          }
        });
      }
    }
    for (const templateParam of flowAPIPathTemplateParams(route.path)) {
      if (!declaredPathParams.has(templateParam)) {
        pushIssue(
          issues,
          "warning",
          "api-undeclared-path-param",
          `Route path template "{${templateParam}}" has no matching {"name":"${templateParam}","in":"path"} entry in params; ` +
            "the generated spec will carry an undocumented path parameter.",
          location,
        );
      }
    }
    if (route.requestBody !== undefined && (typeof route.requestBody !== "object" || route.requestBody === null || Array.isArray(route.requestBody))) {
      pushIssue(issues, "error", "api-invalid-request-body", 'Route "requestBody" must be an OpenAPI requestBody object.', location);
    }
    if (route.responses !== undefined) {
      if (typeof route.responses !== "object" || route.responses === null || Array.isArray(route.responses)) {
        pushIssue(issues, "error", "api-invalid-responses", 'Route "responses" must be an object keyed by status code.', location);
      } else {
        for (const [status, response] of Object.entries(route.responses)) {
          const responseLocation = `${location}.responses["${status}"]`;
          if (status !== "default" && !/^[1-5][0-9]{2}$/.test(status)) {
            pushIssue(
              issues,
              "error",
              "api-invalid-responses",
              `Response key "${status}" must be a 3-digit HTTP status code or "default".`,
              responseLocation,
            );
          }
          if (typeof response !== "object" || response === null || Array.isArray(response)) {
            pushIssue(issues, "error", "api-invalid-responses", "Response value must be an object.", responseLocation);
            continue;
          }
          if (response.recordStream !== undefined && typeof response.recordStream !== "boolean") {
            pushIssue(issues, "error", "api-invalid-responses", '"recordStream" must be a boolean when present.', responseLocation);
          }
          if (response.content !== undefined) {
            if (typeof response.content !== "object" || response.content === null || Array.isArray(response.content)) {
              pushIssue(issues, "error", "api-invalid-responses", '"content" must be an object keyed by media type.', responseLocation);
            } else {
              for (const [mediaType, mediaValue] of Object.entries(response.content)) {
                if (!mediaType.includes("/")) {
                  pushIssue(
                    issues,
                    "error",
                    "api-invalid-responses",
                    `Content key "${mediaType}" is not a media type (expected e.g. "application/json").`,
                    responseLocation,
                  );
                }
                if (typeof mediaValue !== "object" || mediaValue === null || Array.isArray(mediaValue)) {
                  pushIssue(issues, "error", "api-invalid-responses", `Content["${mediaType}"] must be an object.`, responseLocation);
                }
              }
            }
          }
          if (response.headers !== undefined && (typeof response.headers !== "object" || response.headers === null || Array.isArray(response.headers))) {
            pushIssue(issues, "error", "api-invalid-responses", '"headers" must be an object of OpenAPI header objects.', responseLocation);
          }
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Family/interface-typed node binding (PLUGGABLE-PROPAGATION LAW, ruling E).
//
// The exact-pluginId path above is the ONLY binding mode this compiler has
// ever had — every propagator reference in every flow.json was a design-time
// fixed ID, which is exactly the gap the law's own flow-side contract
// ("propagator input ports in composed flows") left unclosed. This adds an
// ADDITIVE alternative: a node may declare `pluginFamily` (e.g.
// "propagator") instead of `pluginId`, and is bound at CHECK TIME to the one
// dependency in that family whose manifest exposes `methodId` — "any
// pluginFamily:propagator satisfying method X". Resolution is a
// DECLARATION, never an inference: zero or more than one qualifying
// candidate is a compile error, never a guess (mirrors the wasi-sequential
// thread model's own rule, applied here).
//
// Ruling C (provider method vocabulary): providers in one family are NOT
// required to share a uniform method vocabulary beyond whatever the
// binding's own declared `methodId` demands — sgp4 exposes
// ingest_omm/upsert_cat/propagate_state/propagate_path/catalog_query, ffm
// exposes invoke/ingest_state/propagate_state/prepare_trajectory_segments/
// describe_trajectory_segments; a node that asks for "propagator satisfying
// propagate_state" resolves against either, a node that asks for
// "propagator satisfying catalog_query" resolves only against sgp4-shaped
// providers. No vocabulary unification is needed: findMethod() already
// enforces this per-candidate, the same check exact-ID binding uses.
//
// Ruling E (scope): this binds NODE -> PLUGIN only. Edge type contracts
// still resolve by concrete SDS type refs (unrelated mechanism), and
// requiredPlugins still enumerates concrete plugin ids — once a family
// binding resolves, `node.pluginId` is backfilled with the concrete winner
// BEFORE any other validation runs, so every downstream stage (edge typing,
// manifest capability union, generateFlowTables, buildFlowModuleManifest,
// the embedded FlowProgram record itself) sees an ordinary exact-ID node.
// This is authoring-time sugar, not a new wire concept: zero ABI/schema
// change, zero tri-runtime parity impact — the compiled artifact never
// carries the word "pluginFamily".
function normalizePluginFamilyName(value) {
  if (typeof value === "number") {
    return PluginFamily[value] ?? null;
  }
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase().replace(/[\s-]+/g, "_");
  return upper === "DATASOURCE" ? "DATA_SOURCE" : upper;
}

function resolveNodePluginFamilyBindings({ flow, dependencies, issues }) {
  const failed = new Set();
  const nodes = Array.isArray(flow?.nodes) ? flow.nodes : [];
  nodes.forEach((node, index) => {
    if (!node || !node.pluginFamily) return;
    const label = node.nodeId || `flow.nodes[${index}]`;
    const location = `flow.nodes[${index}].pluginFamily`;
    if (node.pluginId) {
      pushIssue(
        issues,
        "error",
        "ambiguous-plugin-binding",
        `Node "${label}" declares both pluginId and pluginFamily; a node binds by ` +
          `EXACTLY ONE (declaration, never inference).`,
        location,
      );
      failed.add(node);
      return;
    }
    const requestedFamily = normalizePluginFamilyName(node.pluginFamily);
    if (!requestedFamily) {
      pushIssue(
        issues,
        "error",
        "invalid-plugin-family",
        `Node "${label}" declares an empty or unreadable pluginFamily.`,
        location,
      );
      failed.add(node);
      return;
    }
    if (!node.methodId) {
      pushIssue(
        issues,
        "error",
        "missing-method-id",
        `Node "${label}" declares pluginFamily "${node.pluginFamily}" but no methodId to resolve ` +
          `against (family binding always resolves by "pluginFamily:<X> satisfying method <Y>").`,
        location,
      );
      failed.add(node);
      return;
    }
    const candidates = [...dependencies.values()].filter(
      (dependency) =>
        normalizePluginFamilyName(dependency.normalized?.pluginFamily) === requestedFamily &&
        findMethod(dependency.normalized, node.methodId),
    );
    if (candidates.length === 0) {
      pushIssue(
        issues,
        "error",
        "unresolvable-plugin-family",
        `Node "${label}" requests pluginFamily "${node.pluginFamily}" satisfying method ` +
          `"${node.methodId}", but no resolvable dependency in that family exposes it.`,
        location,
      );
      failed.add(node);
      return;
    }
    if (candidates.length > 1) {
      pushIssue(
        issues,
        "error",
        "ambiguous-plugin-family",
        `Node "${label}" requests pluginFamily "${node.pluginFamily}" satisfying method ` +
          `"${node.methodId}", but ${candidates.length} dependencies qualify (` +
          `${candidates.map((c) => c.pluginId).sort().join(", ")}); disambiguate with an exact pluginId.`,
        location,
      );
      failed.add(node);
      return;
    }
    node.pluginId = candidates[0].pluginId;
    node.resolvedFromPluginFamily = requestedFamily;
  });
  return failed;
}

/**
 * Validate a flow document against its dependency manifests. Returns
 * { ok, issues, capabilities, nodes } where `capabilities` is the computed
 * capability union of all linked nodes and `nodes` carries the resolved
 * per-node dispatch classification (linked-direct vs host).
 */
export function checkFlowProgram({ flow, dependencies = new Map() } = {}) {
  const issues = [];
  const familyResolutionFailed = resolveNodePluginFamilyBindings({
    flow,
    dependencies,
    issues,
  });
  const nodes = Array.isArray(flow?.nodes) ? flow.nodes : [];
  const edges = Array.isArray(flow?.edges) ? flow.edges : [];
  const triggers = Array.isArray(flow?.triggers) ? flow.triggers : [];
  const triggerBindings = Array.isArray(flow?.triggerBindings) ? flow.triggerBindings : [];
  const requiredPlugins = Array.isArray(flow?.requiredPlugins) ? flow.requiredPlugins : [];

  if (!flow?.programId || typeof flow.programId !== "string") {
    pushIssue(issues, "error", "missing-program-id", "flow.programId must be a non-empty string.", "flow.programId");
  }
  if (nodes.length === 0) {
    pushIssue(issues, "error", "missing-nodes", "flow.nodes must declare at least one node.", "flow.nodes");
  }

  const nodeIndex = new Map();
  const resolvedNodes = [];
  const validatedDependencyIds = new Set();
  nodes.forEach((node, index) => {
    const location = `flow.nodes[${index}]`;
    if (!node?.nodeId) {
      pushIssue(issues, "error", "missing-node-id", "Node is missing nodeId.", location);
      return;
    }
    if (nodeIndex.has(node.nodeId)) {
      pushIssue(issues, "error", "duplicate-node-id", `Node id "${node.nodeId}" is declared more than once.`, location);
      return;
    }
    nodeIndex.set(node.nodeId, index);

    const dependency = dependencies.get(node.pluginId) ?? null;
    const requestedDispatchModel = requestedNodeDispatchModel(node);
    let method = null;
    let dispatchModel = "host";
    if (dependency) {
      if (
        requestedDispatchModel &&
        requestedDispatchModel !== "linked-direct" &&
        requestedDispatchModel !== "isomorphic"
      ) {
        pushIssue(
          issues,
          "error",
          "invalid-dispatch-model",
          `Resolved node "${node.nodeId}" requests unsupported dispatch model "${node.dispatchModel}".`,
          `${location}.dispatchModel`,
        );
      }
      dispatchModel =
        requestedDispatchModel === "isomorphic"
          ? "isomorphic"
          : "linked-direct";
      if (dispatchModel === "isomorphic") {
        validateIsomorphicArtifactLock(node, issues, location);
      }
      if (!validatedDependencyIds.has(node.pluginId)) {
        validatedDependencyIds.add(node.pluginId);
        const report = validatePluginManifest(dependency.manifest, {
          sourceName: `dependency[${JSON.stringify(node.pluginId)}]`,
        });
        for (const issue of report.issues) {
          pushIssue(
            issues,
            issue.severity,
            issue.code,
            `Plugin "${node.pluginId}": ${issue.message}`,
            issue.location,
          );
        }
      }
      method = findMethod(dependency.normalized, node.methodId);
      if (!method) {
        pushIssue(
          issues,
          "error",
          "unknown-method",
          `Node "${node.nodeId}" references method "${node.methodId}" which does not exist on plugin "${node.pluginId}".`,
          location,
        );
      }
    } else if (!isHostModelNode(node) && !familyResolutionFailed.has(node)) {
      // A node in familyResolutionFailed already has its own precise error
      // (ambiguous/unresolvable/invalid pluginFamily) from
      // resolveNodePluginFamilyBindings above; "references plugin undefined"
      // here would just be a confusing echo of that same failure.
      pushIssue(
        issues,
        "error",
        "unknown-plugin",
        `Node "${node.nodeId}" references plugin "${node.pluginId}" which is not resolvable from the dependency set.`,
        location,
      );
    }
    resolvedNodes.push({ node, index, dependency, method, dispatchModel });
  });

  const resolvedByNodeId = new Map(resolvedNodes.map((entry) => [entry.node.nodeId, entry]));
  const edgeTypeContracts = Array(edges.length).fill(null);
  // A flow that runs a data_proxy holds no ingest lane (src/compliance/dataProxyFamily.js).
  issues.push(...dataProxyFlowIssues(flow, resolvedNodes));

  for (const entry of resolvedNodes) {
    if (entry.dispatchModel !== "host" || !isHostModelNode(entry.node)) continue;
    const incomingEdges = edges.filter(
      (edge) => edge?.toNodeId === entry.node.nodeId,
    );
    const outgoingEdges = edges.filter(
      (edge) => edge?.fromNodeId === entry.node.nodeId,
    );
    const location = `flow.nodes[${entry.index}]`;
    if (incomingEdges.length > 0 && outgoingEdges.length > 0) {
      pushIssue(
        issues,
        "error",
        "host-node-schema-bridge",
        `Unresolved host node "${entry.node.nodeId}" cannot sit between graph nodes or bridge typed schemas; host-model nodes are canonical ingress or egress boundaries only.`,
        location,
      );
    }
    const kind = String(entry.node?.kind ?? "").toLowerCase();
    if (kind === "source" && incomingEdges.length > 0) {
      pushIssue(
        issues,
        "error",
        "host-source-has-input",
        `Host source boundary "${entry.node.nodeId}" cannot have incoming graph edges.`,
        location,
      );
    }
    if (kind === "sink" && outgoingEdges.length > 0) {
      pushIssue(
        issues,
        "error",
        "host-sink-has-output",
        `Host sink boundary "${entry.node.nodeId}" cannot have outgoing graph edges.`,
        location,
      );
    }
  }

  // An edge id names one edge, as a node id names one node: the compiled program carries it into each
  // FlowEdge, and a repeat leaves two edges answering to one name.
  const edgeIdIndex = new Map();
  edges.forEach((edge, index) => {
    if (edge?.edgeId === undefined) return;
    if (edgeIdIndex.has(edge.edgeId)) {
      pushIssue(
        issues,
        "error",
        "duplicate-edge-id",
        `Edge id "${edge.edgeId}" is declared more than once (flow.edges[${edgeIdIndex.get(edge.edgeId)}] and flow.edges[${index}]).`,
        `flow.edges[${index}]`,
      );
      return;
    }
    edgeIdIndex.set(edge.edgeId, index);
  });

  edges.forEach((edge, index) => {
    const location = `flow.edges[${index}]`;
    const from = resolvedByNodeId.get(edge?.fromNodeId);
    const to = resolvedByNodeId.get(edge?.toNodeId);
    if (!from) {
      pushIssue(issues, "error", "unknown-edge-node", `Edge references unknown fromNodeId "${edge?.fromNodeId}".`, location);
    }
    if (!to) {
      pushIssue(issues, "error", "unknown-edge-node", `Edge references unknown toNodeId "${edge?.toNodeId}".`, location);
    }
    if (!from || !to) return;

    let fromTypes = [];
    if (from.method) {
      const fromPort = (from.method.outputPorts ?? []).find((port) => port.portId === edge.fromPortId);
      if (!fromPort) {
        pushIssue(
          issues,
          "error",
          "unknown-output-port",
          `Edge fromPortId "${edge.fromPortId}" is not an output port of ${from.node.pluginId}:${from.node.methodId}.`,
          location,
        );
        return;
      }
      fromTypes = portAcceptedTypes(fromPort);
    }

    let toTypes = [];
    if (to.method) {
      const toPort = (to.method.inputPorts ?? []).find((port) => port.portId === edge.toPortId);
      if (!toPort) {
        pushIssue(
          issues,
          "error",
          "unknown-input-port",
          `Edge toPortId "${edge.toPortId}" is not an input port of ${to.node.pluginId}:${to.node.methodId}.`,
          location,
        );
        return;
      }
      toTypes = portAcceptedTypes(toPort);
    }

    const edgeTypeContract = resolveEdgeTypeContract(fromTypes, toTypes);
    if (edgeTypeContract?.errorCode) {
      pushIssue(
        issues,
        "error",
        edgeTypeContract.errorCode,
        `Edge ${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId}: ${edgeTypeContract.errorMessage}`,
        location,
      );
    } else if (!edgeTypeContract) {
      pushIssue(
        issues,
        "error",
        "edge-type-mismatch",
        `Edge ${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId} is not type-compatible: ` +
          `${describeTypes(fromTypes)} does not satisfy ${describeTypes(toTypes)}.`,
        location,
      );
      pushIssue(
        issues,
        "error",
        "edge-missing-canonical-fallback",
        `Edge ${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId} has no mutually available canonical SDS FlatBuffer representation.`,
        location,
      );
    } else {
      // OPAQUE (SDS $PLG 1.0.13 / v1.164.0). A contract MUST carry exactly one
      // of CANONICAL_TYPE or OPAQUE = true, and opacity is a DELIBERATE SIGNED
      // ASSERTION, never an absent field. The compiler resolves it from the
      // ports' declared types; an author may also assert it on the edge, and
      // then the two must agree — a marking that contradicts the resolved types
      // is a defect, not an override.
      const resolvedOpaque =
        edgeTypeContract.wildcard === true &&
        !(edgeTypeContract.canonical?.producer ?? edgeTypeContract.canonical?.consumer);
      if (edge?.opaque !== undefined) {
        if (typeof edge.opaque !== "boolean") {
          pushIssue(
            issues,
            "error",
            "invalid-edge-opacity",
            `Edge ${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId}: opaque must be a boolean when present.`,
            location,
          );
        } else if (edge.opaque !== resolvedOpaque) {
          pushIssue(
            issues,
            "error",
            "edge-opacity-mismatch",
            `Edge ${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId} is marked opaque=${edge.opaque}, ` +
              (resolvedOpaque
                ? "but its ports declare no SDS identity, so the edge IS opaque."
                : `but its ports resolve the concrete identity ${edgeTypeContract.fileIdentifier ?? edgeTypeContract.schemaName}, ` +
                  "which must be declared rather than signed away."),
            location,
          );
        }
      }
      edgeTypeContracts[index] = {
        edgeIndex: index,
        fromNodeId: edge.fromNodeId,
        fromPortId: edge.fromPortId,
        toNodeId: edge.toNodeId,
        toPortId: edge.toPortId,
        ...edgeTypeContract,
        opaque: resolvedOpaque,
      };
    }

    if (from.index > to.index) {
      pushIssue(
        issues,
        "warning",
        "non-topological-node-order",
        `Edge ${edge.fromNodeId} -> ${edge.toNodeId} flows backwards in node declaration order; ` +
          "the compiled scheduler scans nodes in declaration order, so declare producers before consumers.",
        location,
      );
    }
  });

  // Unending-loop detection: cycles in the node graph make the drain loop
  // spin forever on a single ingress frame. Cycles are a hard error unless
  // the flow explicitly opts in with `allowCycles: true` AND every edge on
  // every cycle is bounded (finite queueDepth with a queue/drop policy) —
  // sanctioned feedback must be unable to grow without bound. Applies to
  // `flow check`, `flow compile`, and any flow UI built on this validator.
  const cycles = findFlowCycles(nodes, edges);
  if (cycles.length > 0) {
    const allowCycles = flow?.allowCycles === true;
    for (const cycle of cycles) {
      const path = [...cycle.nodeIds, cycle.nodeIds[0]].join(" -> ");
      if (!allowCycles) {
        pushIssue(
          issues,
          "error",
          "flow-cycle",
          `Flow graph contains a cycle: ${path}. Cycles hang the scheduler; break the loop, ` +
            `or set flow.allowCycles = true AND give every edge in the cycle a bounded ` +
            `backpressure policy (finite queueDepth).`,
          "flow.edges",
        );
        continue;
      }
      const unbounded = cycle.edges.filter((edge) => !edgeIsBounded(edge));
      if (unbounded.length > 0) {
        const labels = unbounded.map((edge) => `${edge.fromNodeId} -> ${edge.toNodeId}`).join(", ");
        pushIssue(
          issues,
          "error",
          "unbounded-cycle",
          `Flow cycle ${path} is allowed by flow.allowCycles but has unbounded edges (${labels}); ` +
            `every cycle edge needs backpressurePolicy queue|drop-oldest|drop-newest with a finite queueDepth.`,
          "flow.edges",
        );
      } else {
        pushIssue(
          issues,
          "warning",
          "sanctioned-cycle",
          `Flow contains a sanctioned feedback cycle (${path}); all cycle edges are bounded.`,
          "flow.edges",
        );
      }
    }
  }

  const egressByPortId = new Map();
  edges.forEach((edge, index) => {
    const location = `flow.edges[${index}]`;
    const from = resolvedByNodeId.get(edge?.fromNodeId);
    const to = resolvedByNodeId.get(edge?.toNodeId);
    if (!from || !to || to.dispatchModel !== "host") return;
    let fromPort = null;
    if (from.method) {
      fromPort = (from.method.outputPorts ?? []).find(
        (port) => port.portId === edge.fromPortId,
      ) ?? null;
      if (!fromPort) return;
    }
    const contract = inspectPortWireContract(fromPort);
    const prior = egressByPortId.get(edge.toPortId);
    if (!prior) {
      egressByPortId.set(edge.toPortId, { edge, index, fromPort, contract });
      return;
    }
    const conflict = compareSharedPortContracts(
      prior.fromPort,
      prior.contract,
      fromPort,
      contract,
    );
    if (conflict) {
      pushIssue(
        issues,
        "error",
        "egress-port-conflict",
        `Egress edges ${prior.edge.fromNodeId}.${prior.edge.fromPortId} -> ${prior.edge.toNodeId}.${prior.edge.toPortId} ` +
          `and ${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId} share flow output portId ` +
          `"${edge.toPortId}" with conflicting port contracts (${conflict.reason}). ${EGRESS_ONE_TYPE}`,
        location,
      );
    }
  });

  const triggerIds = new Set();
  const triggerMethodIds = new Map();
  if (triggers.length === 0) {
    pushIssue(issues, "error", "missing-triggers", "flow.triggers must declare at least one trigger.", "flow.triggers");
  }
  triggers.forEach((trigger, index) => {
    const location = `flow.triggers[${index}]`;
    const triggerId = trigger?.triggerId;
    if (!triggerId || typeof triggerId !== "string") {
      pushIssue(
        issues,
        "error",
        "missing-trigger-id",
        "Trigger is missing a non-empty triggerId.",
        location,
      );
      return;
    }
    triggerIds.add(triggerId);
    const methodId = cIdent(triggerId);
    const priorTriggerId = triggerMethodIds.get(methodId);
    if (priorTriggerId !== undefined) {
      pushIssue(
        issues,
        "error",
        "duplicate-trigger-method-id",
        priorTriggerId === triggerId
          ? `Trigger "${triggerId}" is declared more than once (both emit manifest methodId "${methodId}").`
          : `Triggers "${priorTriggerId}" and "${triggerId}" both sanitize to manifest methodId "${methodId}"; rename one triggerId so their cIdent methodIds are distinct.`,
        location,
      );
      return;
    }
    triggerMethodIds.set(methodId, triggerId);
  });

  const resolvedBindingsByTriggerId = new Map();
  triggerBindings.forEach((binding, index) => {
    const location = `flow.triggerBindings[${index}]`;
    const hasTrigger = triggerIds.has(binding?.triggerId);
    if (!hasTrigger) {
      pushIssue(issues, "error", "unknown-trigger", `Trigger binding references unknown triggerId "${binding?.triggerId}".`, location);
    }
    const target = resolvedByNodeId.get(binding?.targetNodeId);
    if (!target) {
      pushIssue(issues, "error", "unknown-binding-node", `Trigger binding references unknown targetNodeId "${binding?.targetNodeId}".`, location);
      return;
    }
    let port = null;
    if (target.method) {
      port = (target.method.inputPorts ?? []).find((candidate) => candidate.portId === binding.targetPortId) ?? null;
      if (!port) {
        pushIssue(
          issues,
          "error",
          "unknown-binding-port",
          `Trigger binding targetPortId "${binding.targetPortId}" is not an input port of ${target.node.pluginId}:${target.node.methodId}.`,
          location,
        );
        return;
      }
    }
    if (!hasTrigger) return;
    const list = resolvedBindingsByTriggerId.get(binding.triggerId) ?? [];
    list.push({
      binding,
      index,
      location,
      target,
      port,
      contract: inspectPortWireContract(port),
    });
    resolvedBindingsByTriggerId.set(binding.triggerId, list);
  });

  for (const [triggerId, bindings] of resolvedBindingsByTriggerId.entries()) {
    if (bindings.length <= 1) continue;
    const first = bindings[0];
    let firstAligned = first.contract.aligned ? first : null;
    const portStateByPortId = new Map();
    for (const current of bindings) {
      let wireErrored = false;
      if (current !== first) {
        const wireMismatch = comparePortWireContracts(first.contract, current.contract);
        if (wireMismatch?.kind === "identity") {
          wireErrored = true;
          pushIssue(
            issues,
            "error",
            "trigger-fanout-type-mismatch",
            `Trigger "${triggerId}" fans out to incompatible SDS wire types: ` +
              `${first.binding.targetNodeId}.${first.binding.targetPortId} and ` +
              `${current.binding.targetNodeId}.${current.binding.targetPortId} (${wireMismatch.reason}); ` +
              "flow_runtime rejects heterogeneous fan-out trigger frames (-54).",
            current.location,
          );
        } else if (wireMismatch?.kind === "aligned-layout") {
          wireErrored = true;
          pushIssue(
            issues,
            "error",
            "trigger-fanout-aligned-layout-mismatch",
            `Trigger "${triggerId}" fans out to incompatible aligned-binary layouts: ` +
              `${first.binding.targetNodeId}.${first.binding.targetPortId} and ` +
              `${current.binding.targetNodeId}.${current.binding.targetPortId} (${wireMismatch.reason}).`,
            current.location,
          );
        } else if (current.contract.aligned) {
          if (!firstAligned) {
            firstAligned = current;
          } else if (
            !alignedPayloadLayoutsCompatible(
              firstAligned.contract.aligned,
              current.contract.aligned,
            )
          ) {
            wireErrored = true;
            pushIssue(
              issues,
              "error",
              "trigger-fanout-aligned-layout-mismatch",
              `Trigger "${triggerId}" fans out to incompatible aligned-binary layouts: ` +
                `${firstAligned.binding.targetNodeId}.${firstAligned.binding.targetPortId} and ` +
                `${current.binding.targetNodeId}.${current.binding.targetPortId} ` +
                `(incompatible aligned-binary layouts for ${current.contract.canonical?.schemaName ?? "the SDS type"}).`,
              current.location,
            );
          }
        }
      }
      const priorForPort = portStateByPortId.get(current.binding.targetPortId);
      if (!priorForPort) {
        portStateByPortId.set(current.binding.targetPortId, {
          entry: current,
          mergedPort: current.port ? { ...current.port } : null,
        });
        continue;
      }
      if (!wireErrored) {
        const conflict = compareSharedPortContracts(
          priorForPort.mergedPort,
          priorForPort.entry.contract,
          current.port,
          current.contract,
          { checkStreamBounds: true },
        );
        if (conflict) {
          pushIssue(
            issues,
            "error",
            "trigger-fanout-port-conflict",
            `Trigger "${triggerId}" binds multiple targets to shared targetPortId "${current.binding.targetPortId}" ` +
              `(${priorForPort.entry.binding.targetNodeId} and ${current.binding.targetNodeId}) with conflicting port contracts ` +
              `(${conflict.reason}).`,
            current.location,
          );
        } else {
          mergeCompatiblePortDefinition(priorForPort.mergedPort, current.port);
        }
      }
    }
  }

  for (const pluginId of requiredPlugins) {
    if (!dependencies.has(pluginId)) {
      pushIssue(
        issues,
        "error",
        "unknown-plugin",
        `flow.requiredPlugins lists "${pluginId}" which is not resolvable from the dependency set.`,
        "flow.requiredPlugins",
      );
    }
  }
  for (const entry of resolvedNodes) {
    if (entry.dependency && !requiredPlugins.includes(entry.node.pluginId)) {
      pushIssue(
        issues,
        "warning",
        "missing-required-plugin",
        `Node "${entry.node.nodeId}" uses plugin "${entry.node.pluginId}" which is not listed in flow.requiredPlugins.`,
        "flow.requiredPlugins",
      );
    }
  }

  // Gateway `api` block (when present): shape-validate the declarative HTTP
  // surface so a bad block fails `flow check`/`flow compile` instead of
  // silently corrupting the host-generated OpenAPI spec.
  validateFlowAPIDeclaration(flow, issues);

  // Engine linkage mode (loop C.7): linked flows stamp the engine-link
  // capability so hosts can gate mounting (first-party only) and know to
  // register the live engine instance + link shim at instantiation.
  let engineLinkage = null;
  try {
    engineLinkage = flowEngineLinkage(flow);
  } catch (error) {
    pushIssue(issues, "error", "invalid-engine-linkage", error.message, "flow.engineLinkage");
  }

  // Capability union — explicit per-node capability slices take precedence,
  // including an explicit empty array. Otherwise use the selected guest-link
  // object's metadata, with the root manifest as the conservative fallback.
  // A slice may narrow a module's declared permissions but may never escalate
  // beyond them.
  const capabilities = new Set();
  const threadModels = new Set();
  for (const entry of resolvedNodes) {
    if (!entry.dependency) continue;
    const guestLink = selectedGuestLink(entry.dependency, Boolean(engineLinkage));
    const rootCapabilities = new Set(
      normalizedCapabilityIds(entry.dependency.manifest?.capabilities),
    );
    const slice = resolveNodeCapabilitySlice(entry, guestLink);
    for (const capability of slice.capabilities) {
      if (!rootCapabilities.has(capability)) {
        pushIssue(
          issues,
          "error",
          "capability-escalation",
          `Node "${entry.node.nodeId}" requests capability "${capability}" from its ${slice.source} ` +
            `slice, but plugin "${entry.node.pluginId}" does not declare it in the root manifest.`,
          `flow.nodes[${entry.index}].capabilities`,
        );
        continue;
      }
      capabilities.add(capability);
    }

    if (entry.dispatchModel === "linked-direct") {
      const declaredThreadModel =
        guestLink?.metadata?.threadModel ?? guestLink?.threadModel;
      const threadModel = normalizeGuestThreadModel(declaredThreadModel);
      if (!threadModel) {
        pushIssue(
          issues,
          "error",
          "invalid-guest-thread-model",
          `Plugin "${entry.node.pluginId}" declares unsupported guest-link thread model ` +
            `"${declaredThreadModel}".`,
          `flow.nodes[${entry.index}]`,
        );
      } else {
        threadModels.add(threadModel);
      }
    }
  }

  if (threadModels.has(FLOW_THREAD_MODEL.WASI_THREADS)) {
    threadModels.delete(FLOW_THREAD_MODEL.WASI_SEQUENTIAL);
  }
  let threadModel =
    threadModels.size === 1
      ? [...threadModels][0]
      : FLOW_THREAD_MODEL.SINGLE_THREAD;
  if (threadModels.size > 1) {
    threadModel = null;
    pushIssue(
      issues,
      "error",
      "mixed-guest-thread-models",
      "A flow cannot link single-thread (Emscripten) and wasi (clang) guest objects " +
        "into one artifact. Note that wasi-threads and wasi-sequential guests DO mix " +
        "freely — they are the same object format — so only a single-thread/Emscripten " +
        "node conflicts here.",
      "flow.nodes",
    );
  }

  if (engineLinkage) {
    capabilities.add(ENGINE_LINK_CAPABILITY);
  }
  const componentDependencies = collectComponentDependencies({
    nodePluginIds: [
      ...new Set(resolvedNodes.filter((entry) => entry.dependency).map((entry) => entry.node.pluginId)),
    ],
    dependencies,
    issues,
    capabilities,
  });

  const runtimeTargets = collectFlowRuntimeTargets({
    resolvedNodes,
    componentDependencies,
    dependencies,
    capabilities,
    issues,
  });

  const errors = issues.filter((issue) => issue.severity === "error");
  return {
    ok: errors.length === 0,
    issues,
    errors,
    warnings: issues.filter((issue) => issue.severity === "warning"),
    capabilities: [...capabilities].sort(),
    runtimeTargets,
    engineLinkage,
    threadModel,
    componentDependencies,
    edgeTypeContracts,
    nodes: resolvedNodes.map((entry) => ({
      nodeId: entry.node.nodeId,
      pluginId: entry.node.pluginId,
      methodId: entry.node.methodId,
      dispatchModel: entry.dispatchModel,
      // Present only for nodes bound via the additive pluginFamily path;
      // absent (undefined) for ordinary exact-pluginId nodes.
      resolvedFromPluginFamily: entry.node.resolvedFromPluginFamily ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Flow module manifest — the flow bundle is itself a legal SDK module.
// ---------------------------------------------------------------------------

function clonePortDefinition(port, portId) {
  return {
    ...JSON.parse(JSON.stringify(port ?? {})),
    portId,
  };
}

// Fully-shaped wildcard port for graph endpoints whose backing manifest port
// cannot be resolved (e.g. host-model egress sinks) — the compliance rules
// require acceptedTypeSets/minStreams/maxStreams/required on every port.
function wildcardPortDefinition(portId, { required }) {
  return {
    portId,
    displayName: portId,
    acceptedTypeSets: [
      {
        setId: `${cIdent(portId)}-any`,
        allowedTypes: [{ acceptsAnyFlatbuffer: true }],
        description: "Accepts any frame (flow-compiler wildcard).",
      },
    ],
    minStreams: required ? 1 : 0,
    maxStreams: 1,
    required,
    description: "Flow-compiler synthesized port.",
  };
}

function rawMethod(dependency, methodId) {
  return (dependency?.manifest?.methods ?? []).find(
    (method) => method?.methodId === methodId,
  ) ?? null;
}

/**
 * THE SIGNING COMPILER'S REFUSAL (SDS $PLG 1.0.13 / v1.164.0).
 *
 * `PLGFlowEdge.CONTRACT` and `PLGFlowEdgeContract.CANONICAL_TYPE` are both
 * OPTIONAL in the schema — marking them `required` would have broken every
 * pre-1.0.13 buffer — so presence is enforced HERE instead: this compiler
 * refuses to sign a contract-less edge, and a contract must carry EXACTLY ONE
 * of `CANONICAL_TYPE` or `OPAQUE = true`. Opacity is a deliberate signed
 * assertion, never an absent field, which is what keeps "this edge carries
 * bytes by design" distinguishable from "somebody forgot the type".
 */
function signedFlowEdgeContract(contract, fromDispatchModel, toDispatchModel) {
  if (!contract) {
    throw new Error(
      "Refusing to sign a flow edge with no type contract: PLGFlowEdge.CONTRACT is schema-optional " +
        "only for pre-1.0.13 compatibility, and this compiler will not emit an edge without one.",
    );
  }
  const canonicalType = contract.canonical?.producer ?? contract.canonical?.consumer;
  // Opacity is derived here as well as annotated upstream: the signer must not
  // depend on a caller's bookkeeping for a fact it can establish itself, or a
  // dropped annotation would silently become "somebody forgot the type".
  const opaque =
    contract.opaque === true || (contract.wildcard === true && !canonicalType);
  if (!canonicalType && !opaque) {
    throw new Error(
      "Validated flow edge is missing CANONICAL_TYPE and is not marked OPAQUE. " +
        "An edge that genuinely carries bytes with no SDS identity must assert OPAQUE = true; " +
        "otherwise declare the concrete SDS identity on its ports.",
    );
  }
  if (canonicalType && opaque) {
    throw new Error(
      "Validated flow edge declares BOTH a CANONICAL_TYPE and OPAQUE = true. " +
        "A contract must carry exactly one: a known identity is never signed away as opaque.",
    );
  }
  const alignedType = contract.aligned?.producer ?? contract.aligned?.consumer ?? null;
  const sharedArena =
    fromDispatchModel === "linked-direct" &&
    toDispatchModel === "linked-direct";
  // An opaque edge is ineligible for the aligned route: there is no layout to
  // prove bounds, alignment, ownership or lifetime against.
  const alignedEligible =
    !opaque &&
    sharedArena &&
    contract.compatibleWireFormats?.includes("aligned-binary") === true &&
    Boolean(contract.aligned?.producer && contract.aligned?.consumer);
  return {
    canonicalType: canonicalType
      ? { ...canonicalType, wireFormat: "flatbuffer" }
      : null,
    alignedType:
      !opaque && alignedType
        ? { ...alignedType, wireFormat: "aligned-binary" }
        : null,
    canonicalFallbackAvailable: true,
    alignedEligible,
    opaque,
    routePolicy: alignedEligible
      ? "aligned-shared-arena-or-canonical"
      : "canonical-only",
  };
}

export function buildFlowModuleManifest({ flow, check, dependencies }) {
  const nodes = Array.isArray(flow?.nodes) ? flow.nodes : [];
  const edges = Array.isArray(flow?.edges) ? flow.edges : [];
  const triggers = Array.isArray(flow?.triggers) ? flow.triggers : [];
  const triggerBindings = Array.isArray(flow?.triggerBindings) ? flow.triggerBindings : [];
  const nodeById = new Map(nodes.map((node) => [node.nodeId, node]));
  const checkedNodeById = new Map(
    check.nodes.map((node) => [node.nodeId, node]),
  );
  // `check.runtimeTargets` is the derived intersection. It is absent only when
  // a caller hands in a check record built by an older SDK; recompute rather
  // than silently re-asserting the historical pair — and THROW on the empty
  // intersection instead of swallowing it. A check record has an issue sink;
  // this path does not, and an artifact that declares no runtime at all is
  // read as unconstrained by every loader downstream, which is the most
  // permissive possible answer to the least certain question.
  const runtimeTargets = Array.isArray(check.runtimeTargets)
    ? [...check.runtimeTargets]
    : recomputeFlowRuntimeTargets(check, dependencies);
  if (runtimeTargets.length === 0) {
    throw new Error(
      `Flow "${flow?.programId ?? "(unknown)"}" has no runtime target: no runtime runs ` +
        "every one of its parts. Refusing to build a manifest that declares nothing — " +
        "run checkFlowProgram and read the empty-runtime-target-intersection error.",
    );
  }

  const hostModelNodeIds = new Set(
    check.nodes.filter((node) => node.dispatchModel === "host").map((node) => node.nodeId),
  );

  // One method per trigger: the flow's ingress surface. Input ports mirror the
  // trigger bindings' target ports; output ports mirror the frames delivered
  // to host-model (egress) nodes.
  const egressPorts = [];
  const egressByPortId = new Map();
  for (const edge of edges) {
    if (!hostModelNodeIds.has(edge.toNodeId)) continue;
    const fromNode = nodeById.get(edge.fromNodeId);
    const fromDependency = fromNode ? dependencies.get(fromNode.pluginId) : null;
    const fromMethod = fromDependency ? rawMethod(fromDependency, fromNode.methodId) : null;
    const fromPort = (fromMethod?.outputPorts ?? []).find(
      (port) => port?.portId === edge.fromPortId,
    ) ?? null;
    const contract = inspectPortWireContract(fromPort);
    const prior = egressByPortId.get(edge.toPortId);
    if (prior) {
      const conflict = compareSharedPortContracts(
        prior.fromPort,
        prior.contract,
        fromPort,
        contract,
      );
      if (conflict) {
        throw new Error(
          `Egress edges ${prior.edge.fromNodeId}.${prior.edge.fromPortId} -> ${prior.edge.toNodeId}.${prior.edge.toPortId} ` +
            `and ${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId} share output portId ` +
            `"${edge.toPortId}" with conflicting port contracts (${conflict.reason}). ${EGRESS_ONE_TYPE}`,
        );
      }
      continue;
    }
    egressByPortId.set(edge.toPortId, { edge, fromPort, contract });
    egressPorts.push(
      fromPort
        ? clonePortDefinition(fromPort, edge.toPortId)
        : wildcardPortDefinition(edge.toPortId, { required: false }),
    );
  }

  const seenTriggerMethodIds = new Map();
  const methods = triggers.map((trigger) => {
    const methodId = cIdent(trigger.triggerId);
    const priorTriggerId = seenTriggerMethodIds.get(methodId);
    if (priorTriggerId !== undefined) {
      throw new Error(
        `duplicate-trigger-method-id: triggers "${priorTriggerId}" and "${trigger.triggerId}" both sanitize to methodId "${methodId}".`,
      );
    }
    seenTriggerMethodIds.set(methodId, trigger.triggerId);

    const inputPorts = [];
    const inputPortByPortId = new Map();
    let firstTriggerBinding = null;
    let firstAlignedTriggerBinding = null;
    for (const binding of triggerBindings) {
      if (binding.triggerId !== trigger.triggerId) continue;
      const targetNode = nodeById.get(binding.targetNodeId);
      const targetDependency = targetNode ? dependencies.get(targetNode.pluginId) : null;
      const targetMethod = targetDependency ? rawMethod(targetDependency, targetNode.methodId) : null;
      const targetPort = (targetMethod?.inputPorts ?? []).find(
        (port) => port?.portId === binding.targetPortId,
      ) ?? null;
      const contract = inspectPortWireContract(targetPort);
      if (firstTriggerBinding) {
        const wireMismatch = comparePortWireContracts(
          firstTriggerBinding.contract,
          contract,
        );
        if (wireMismatch) {
          throw new Error(
            `Trigger "${trigger.triggerId}" fans out to incompatible SDS wire types ` +
              `(${firstTriggerBinding.binding.targetNodeId}.${firstTriggerBinding.binding.targetPortId} vs ` +
              `${binding.targetNodeId}.${binding.targetPortId}: ${wireMismatch.reason}).`,
          );
        }
        if (contract.aligned) {
          if (!firstAlignedTriggerBinding) {
            firstAlignedTriggerBinding = { binding, targetPort, contract };
          } else if (
            !alignedPayloadLayoutsCompatible(
              firstAlignedTriggerBinding.contract.aligned,
              contract.aligned,
            )
          ) {
            throw new Error(
              `Trigger "${trigger.triggerId}" fans out to incompatible aligned-binary layouts ` +
                `(${firstAlignedTriggerBinding.binding.targetNodeId}.${firstAlignedTriggerBinding.binding.targetPortId} vs ` +
                `${binding.targetNodeId}.${binding.targetPortId}).`,
            );
          }
        }
      } else {
        firstTriggerBinding = { binding, targetPort, contract };
        if (contract.aligned) {
          firstAlignedTriggerBinding = firstTriggerBinding;
        }
      }
      const nextPortDef = targetPort
        ? clonePortDefinition(targetPort, binding.targetPortId)
        : wildcardPortDefinition(binding.targetPortId, { required: true });
      const priorForPort = inputPortByPortId.get(binding.targetPortId);
      if (priorForPort) {
        const conflict = compareSharedPortContracts(
          priorForPort.portDef,
          priorForPort.contract,
          targetPort,
          contract,
          { checkStreamBounds: true },
        );
        if (conflict) {
          throw new Error(
            `Trigger "${trigger.triggerId}" binds conflicting port contracts to shared targetPortId ` +
              `"${binding.targetPortId}" (${priorForPort.binding.targetNodeId} vs ${binding.targetNodeId}: ${conflict.reason}).`,
          );
        }
        mergeCompatiblePortDefinition(priorForPort.portDef, nextPortDef);
        continue;
      }
      inputPortByPortId.set(binding.targetPortId, {
        binding,
        targetPort,
        contract,
        portDef: nextPortDef,
      });
      inputPorts.push(nextPortDef);
    }
    return {
      methodId,
      displayName: `Flow trigger ${trigger.triggerId}`,
      description: `Compiled-flow ingress for trigger "${trigger.triggerId}" (${trigger.kind ?? "manual"}).`,
      inputPorts,
      outputPorts: egressPorts,
      maxBatch: 1,
      drainPolicy: "single-shot",
    };
  });

  const externalInterfaces = [];
  const seenInterfaceIds = new Set();
  const schemasUsed = [];
  const seenSchemas = new Set();
  for (const node of nodes) {
    const dependency = dependencies.get(node.pluginId);
    for (const externalInterface of dependency?.manifest?.externalInterfaces ?? []) {
      if (!externalInterface?.interfaceId || seenInterfaceIds.has(externalInterface.interfaceId)) {
        continue;
      }
      seenInterfaceIds.add(externalInterface.interfaceId);
      externalInterfaces.push(JSON.parse(JSON.stringify(externalInterface)));
    }
    for (const schema of dependency?.manifest?.schemasUsed ?? []) {
      const key = `${schema?.schemaName ?? ""}:${schema?.fileIdentifier ?? ""}`;
      if (seenSchemas.has(key)) continue;
      seenSchemas.add(key);
      schemasUsed.push(JSON.parse(JSON.stringify(schema)));
    }
  }

  // Bundle DEPENDENCIES (PLG PluginDependency entries): NODE dependencies
  // (the modules linked into the artifact as graph nodes, version-bound to
  // the exact resolved version) merged with the transitively collected
  // COMPONENT dependencies (modules declared in node manifests' own
  // DEPENDENCIES). The PLG PluginDependency table has no "kind" field, so
  // both kinds share the manifest vector; the node/component split is
  // preserved in artifact.json's dependency records.
  const seenDependencyIds = new Set();
  const bundleDependencies = [];
  for (const node of nodes) {
    const dependency = dependencies.get(node.pluginId);
    if (!dependency || seenDependencyIds.has(node.pluginId)) continue;
    seenDependencyIds.add(node.pluginId);
    bundleDependencies.push({
      pluginId: node.pluginId,
      minVersion: dependency.manifest?.version ?? null,
      maxVersion: dependency.manifest?.version ?? null,
    });
  }
  for (const component of check.componentDependencies ?? []) {
    if (seenDependencyIds.has(component.pluginId)) continue;
    seenDependencyIds.add(component.pluginId);
    bundleDependencies.push({
      pluginId: component.pluginId,
      minVersion: component.minVersion,
      maxVersion: component.maxVersion,
    });
  }

  return {
    pluginId: flow.programId,
    name: flow.name ?? flow.programId,
    version: flow.version ?? "0.0.0",
    pluginFamily: "flow",
    ...(check.threadModel === FLOW_THREAD_MODEL.WASI_SEQUENTIAL
      ? { sequentialJustification: {
          kind: "caller-level-parallelism",
          detail: "Every linked guest is wasi-sequential; the flow dispatches them serially and delegates external concurrency to its host.",
        } }
      : {}),
    description:
      flow.description ??
      `Compiled SDN flow "${flow.programId}" (linked-direct monolithic artifact).`,
    // The flow's permission set is the union of its nodes' declared
    // capabilities plus resolved component-dependency capabilities, computed
    // and stamped by `flow check`.
    capabilities: check.capabilities,
    dependencies: bundleDependencies,
    externalInterfaces,
    methods,
    schemasUsed,
    // DERIVED, never asserted: the runtimes shared by every node plugin and
    // resolved component dependency (see collectFlowRuntimeTargets). A flow of
    // fully isomorphic nodes keeps both targets; a flow containing one
    // WasmEdge-only node is a WasmEdge-only flow and says so.
    runtimeTargets,
    buildArtifacts: [
      {
        artifactId: `${cIdent(flow.programId)}-flow-runtime`,
        kind: "wasm",
        path: "dist/isomorphic/module.wasm",
        target: runtimeTargets.join(","),
      },
    ],
    flowNodes: nodes.map((node) => {
      const checkedNode = checkedNodeById.get(node.nodeId);
      const config =
        node.config instanceof Uint8Array
          ? new Uint8Array(node.config)
          : Array.isArray(node.config)
            ? [...node.config]
            : undefined;
      return {
        nodeId: node.nodeId,
        pluginId: node.pluginId,
        methodId: node.methodId ?? null,
        kind: node.kind ?? null,
        dispatchModel:
          checkedNode?.dispatchModel === "host"
            ? "host-capability"
            : checkedNode?.dispatchModel === "isomorphic"
              ? "isomorphic"
              : null,
        ...(config ? { config } : {}),
        uiX: Number(node.uiX ?? 0),
        uiY: Number(node.uiY ?? 0),
      };
    }),
    flowEdges: edges.map((edge, index) => ({
      edgeId: edge.edgeId ?? `edge-${index}`,
      fromNodeId: edge.fromNodeId,
      fromPortId: edge.fromPortId,
      toNodeId: edge.toNodeId,
      toPortId: edge.toPortId,
      contract: signedFlowEdgeContract(
        check.edgeTypeContracts?.[index],
        checkedNodeById.get(edge.fromNodeId)?.dispatchModel,
        checkedNodeById.get(edge.toNodeId)?.dispatchModel,
      ),
    })),
    flowTriggers: triggers.map((trigger) => ({
      triggerId: trigger.triggerId,
      kind: trigger.kind ?? null,
      source: trigger.source ?? null,
      defaultIntervalMs: Number(trigger.defaultIntervalMs ?? 0),
      httpPath: trigger.httpPath ?? null,
    })),
    flowTriggerBindings: triggerBindings.map((binding) => ({
      triggerId: binding.triggerId,
      targetNodeId: binding.targetNodeId,
      targetPortId: binding.targetPortId,
    })),
    abiVersion: 1,
  };
}

// ---------------------------------------------------------------------------
// FlowProgram flatbuffer encoding (plain JSON document -> FlowProgramT)
// ---------------------------------------------------------------------------

const nodeKindByName = {
  trigger: NodeKind.TRIGGER,
  transform: NodeKind.TRANSFORM,
  analyzer: NodeKind.ANALYZER,
  publisher: NodeKind.PUBLISHER,
  responder: NodeKind.RESPONDER,
  renderer: NodeKind.RENDERER,
  sink: NodeKind.SINK,
};

const triggerKindByName = {
  manual: TriggerKind.MANUAL,
  timer: TriggerKind.TIMER,
  "pubsub-subscription": TriggerKind.PUBSUB_SUBSCRIPTION,
  "protocol-request": TriggerKind.PROTOCOL_REQUEST,
  "http-request": TriggerKind.HTTP_REQUEST,
  "orbpro-event": TriggerKind.ORBPRO_EVENT,
  "scene-event": TriggerKind.SCENE_EVENT,
  "system-event": TriggerKind.SYSTEM_EVENT,
};

const drainPolicyByName = {
  "single-shot": DrainPolicy.SINGLE_SHOT,
  "drain-until-yield": DrainPolicy.DRAIN_UNTIL_YIELD,
  "drain-to-empty": DrainPolicy.DRAIN_TO_EMPTY,
};

const backpressureByName = {
  queue: BackpressurePolicy.QUEUE,
  "drop-oldest": BackpressurePolicy.DROP_OLDEST,
  "drop-newest": BackpressurePolicy.DROP_NEWEST,
};

function lookupEnum(map, value, fallback) {
  const key = String(value ?? "").trim().toLowerCase();
  return map[key] ?? fallback;
}

export function encodeFlowDocumentProgram(flow) {
  const program = Object.assign(new FlowProgramT(), {
    programId: flow.programId ?? "",
    // FlowProgram.name is a required field in the FLOW schema.
    name: flow.name ?? flow.programId ?? "",
    version: flow.version ?? null,
    description: flow.description ?? null,
    requiredPlugins: Array.isArray(flow.requiredPlugins) ? [...flow.requiredPlugins] : [],
    nodes: (flow.nodes ?? []).map((node) =>
      Object.assign(new FlowNodeT(), {
        nodeId: node.nodeId ?? "",
        pluginId: node.pluginId ?? "",
        methodId: node.methodId ?? "",
        kind: lookupEnum(nodeKindByName, node.kind, NodeKind.TRANSFORM),
        drainPolicy: lookupEnum(drainPolicyByName, node.drainPolicy, DrainPolicy.DRAIN_UNTIL_YIELD),
        timeSliceMicros: Number(node.timeSliceMicros ?? 0),
      }),
    ),
    edges: (flow.edges ?? []).map((edge, index) =>
      Object.assign(new FlowEdgeT(), {
        edgeId: edge.edgeId ?? `edge-${index}`,
        fromNodeId: edge.fromNodeId ?? "",
        fromPortId: edge.fromPortId ?? "",
        toNodeId: edge.toNodeId ?? "",
        toPortId: edge.toPortId ?? "",
        acceptedTypes: [],
        backpressurePolicy: lookupEnum(backpressureByName, edge.backpressurePolicy, BackpressurePolicy.QUEUE),
        queueDepth: Number(edge.queueDepth ?? 1),
      }),
    ),
    triggers: (flow.triggers ?? []).map((trigger) =>
      Object.assign(new FlowTriggerT(), {
        triggerId: trigger.triggerId ?? "",
        kind: lookupEnum(triggerKindByName, trigger.kind, TriggerKind.MANUAL),
        source: trigger.source ?? null,
        protocolId: trigger.protocolId ?? null,
        defaultIntervalMs: BigInt(trigger.defaultIntervalMs ?? 0),
        acceptedTypes: [],
        description: trigger.description ?? null,
      }),
    ),
    triggerBindings: (flow.triggerBindings ?? []).map((binding) =>
      Object.assign(new TriggerBindingT(), {
        triggerId: binding.triggerId ?? "",
        targetNodeId: binding.targetNodeId ?? "",
        targetPortId: binding.targetPortId ?? "",
        backpressurePolicy: lookupEnum(backpressureByName, binding.backpressurePolicy, BackpressurePolicy.QUEUE),
        queueDepth: Number(binding.queueDepth ?? 1),
      }),
    ),
  });
  return encodeFlowProgram(program);
}

// ---------------------------------------------------------------------------
// flow_generated.inc codegen
// ---------------------------------------------------------------------------

export function generateFlowTables({ flow, check, dependencies }) {
  const nodes = Array.isArray(flow?.nodes) ? flow.nodes : [];
  const edges = Array.isArray(flow?.edges) ? flow.edges : [];
  const triggers = Array.isArray(flow?.triggers) ? flow.triggers : [];
  const triggerBindings = Array.isArray(flow?.triggerBindings) ? flow.triggerBindings : [];
  const nodeIndex = new Map(nodes.map((node, index) => [node.nodeId, index]));
  const triggerIndex = new Map(triggers.map((trigger, index) => [trigger.triggerId, index]));
  const dispatchByNodeId = new Map(check.nodes.map((node) => [node.nodeId, node.dispatchModel]));

  // Linked dependencies (deduped by pluginId, in first-use order). In
  // engine-linked mode a dependency's `guest-link-linked` object variant
  // (compiled -DSDN_FLATSQL_LINKED, calling the runtime template's direct
  // engine helpers instead of storage.flatsql_* hostcalls) is preferred when
  // the package ships one; pure compute nodes fall back to their standard
  // object (both variants share the deterministic symbol prefix).
  const engineLinked = Boolean(check.engineLinkage);
  const linkedDependencies = [];
  const linkedDependencyIndexByPluginId = new Map();
  for (const node of nodes) {
    if (dispatchByNodeId.get(node.nodeId) !== "linked-direct") continue;
    if (linkedDependencyIndexByPluginId.has(node.pluginId)) continue;
    const dependency = dependencies.get(node.pluginId);
    const chosenGuestLink = selectedGuestLink(dependency, engineLinked);
    if (!chosenGuestLink) {
      throw new Error(
        `Plugin "${node.pluginId}" has no guest-link object (dist/guest-link/${GUEST_LINK_OBJECT_FILENAME}); ` +
          "rebuild the module with a build that persists compileModuleFromSource's guestLink output.",
      );
    }
    linkedDependencyIndexByPluginId.set(node.pluginId, linkedDependencies.length);
    linkedDependencies.push({ ...dependency, guestLink: chosenGuestLink });
  }

  // Runtime dependency descriptors cover both monolithically linked guests
  // and exact hash-bound isomorphic children. Isomorphic children deliberately
  // carry no guest-link object: both hosts instantiate their signed artifact
  // bytes separately and service the graph-selected invocation descriptor.
  const runtimeDependencies = [];
  const runtimeDependencyIndexByPluginId = new Map();
  for (const node of nodes) {
    const dispatchModel = dispatchByNodeId.get(node.nodeId) ?? "host";
    if (dispatchModel !== "linked-direct" && dispatchModel !== "isomorphic") {
      continue;
    }
    if (runtimeDependencyIndexByPluginId.has(node.pluginId)) continue;
    const dependency = dependencies.get(node.pluginId);
    const runtimeDependency =
      dispatchModel === "linked-direct"
        ? linkedDependencies[linkedDependencyIndexByPluginId.get(node.pluginId)]
        : { ...dependency, guestLink: null, artifactLock: { ...node.artifact } };
    runtimeDependencyIndexByPluginId.set(node.pluginId, runtimeDependencies.length);
    runtimeDependencies.push(runtimeDependency);
  }

  const nodeEntries = nodes.map((node) => {
    const dispatchModel = dispatchByNodeId.get(node.nodeId) ?? "host";
    if (dispatchModel === "isomorphic") {
      return {
        node,
        dispatchModel,
        entrySymbol: null,
        dependency:
          runtimeDependencies[runtimeDependencyIndexByPluginId.get(node.pluginId)],
      };
    }
    if (dispatchModel !== "linked-direct") {
      return { node, dispatchModel, entrySymbol: null, dependency: null };
    }
    const dependency = linkedDependencies[linkedDependencyIndexByPluginId.get(node.pluginId)];
    const entrySymbol = dependency.guestLink.metadata?.methodSymbols?.[node.methodId];
    if (!entrySymbol) {
      throw new Error(
        `Guest-link metadata for plugin "${node.pluginId}" carries no method symbol for "${node.methodId}".`,
      );
    }
    return { node, dispatchModel, entrySymbol, dependency };
  });

  // Required input ports per node — the compiled scheduler's readiness rule.
  const requiredPorts = [];
  for (const entry of nodeEntries) {
    if (!entry.dependency) continue;
    const method = findMethod(entry.dependency.normalized, entry.node.methodId);
    for (const port of method?.inputPorts ?? []) {
      if (port.required !== false && Number(port.minStreams ?? 1) > 0) {
        requiredPorts.push({ nodeIndex: nodeIndex.get(entry.node.nodeId), portId: port.portId });
      }
    }
  }

  const reservedTriggerFromPorts = new Set();
  for (const dependency of dependencies.values()) {
    for (const method of dependency?.normalized?.methods ?? []) {
      for (const outputPort of method?.outputPorts ?? []) {
        if (outputPort?.portId) reservedTriggerFromPorts.add(outputPort.portId);
      }
    }
  }

  const triggerBindingDescriptors = triggerBindings.map((binding, index) => {
    const targetNodeIndex = nodeIndex.get(binding.targetNodeId);
    const targetEntry = nodeEntries[targetNodeIndex];
    const targetMethod = targetEntry?.dependency
      ? findMethod(targetEntry.dependency.normalized, targetEntry.node.methodId)
      : null;
    const targetPort = (targetMethod?.inputPorts ?? []).find(
      (port) => port?.portId === binding.targetPortId,
    );
    const targetTypes = portAcceptedTypes(targetPort);
    const canonicalTypes = concreteTypesByWireFormat(targetTypes, "flatbuffer");
    const alignedTypes = concreteTypesByWireFormat(targetTypes, "aligned-binary");
    // WILDCARD TRIGGER TARGET — the same 4810b01 regression as the edge contract
    // above, one surface further in. `concreteTypesByWireFormat()` filters
    // wildcards out, so a trigger aimed at an application-blind port
    // (celestrak-request `gp.tick`, and every timer-driven hostcap node) yields
    // ZERO canonical and ZERO aligned types and threw here — `flow check` passed
    // while `flow compile` could not emit the family. An untyped trigger frame
    // carries no SDS identity and no aligned layout, exactly like the untyped
    // edges resolved in resolveEdgeTypeContract; it is emitted as such rather
    // than inventing one. A target with concrete types still takes the strict
    // paired path below.
    const wildcardTarget =
      canonicalTypes.length === 0 &&
      alignedTypes.length === 0 &&
      targetTypes.some((type) => type?.acceptsAnyFlatbuffer === true);
    // The aligned peer is OPTIONAL here for the same reason it is optional on
    // an edge (see resolveEdgeTypeContract): it offers the shared-arena
    // zero-copy route, it is not what makes the frame legal. Demanding one made
    // every HTTP-served flow uncompilable — the $HTQ HttpRequest envelope is a
    // variable-length record and declares no aligned peer, so `flow check`
    // passed and `flow compile` threw on node-status, node-activity,
    // public-query and data-retrieval alike. `alignedEligible` below already
    // carries "there is no aligned route on this binding" to the descriptor.
    if (!wildcardTarget && (canonicalTypes.length !== 1 || alignedTypes.length > 1)) {
      throw new Error(
        `Validated trigger binding ${index} (${binding.targetNodeId}.${binding.targetPortId}) ` +
          "must resolve to exactly one canonical SDS type, with at most one aligned-binary peer.",
      );
    }
    const canonical = wildcardTarget ? null : canonicalTypes[0];
    const aligned = wildcardTarget ? null : (alignedTypes[0] ?? null);
    const byteLength = edgeLayoutScalar(aligned?.byteLength, "trigger aligned byteLength");
    const fixedStringLength = edgeLayoutScalar(
      aligned?.fixedStringLength,
      "trigger aligned fixedStringLength",
    );
    const requiredAlignment = edgeLayoutScalar(
      aligned?.requiredAlignment,
      "trigger aligned requiredAlignment",
    );
    const sentinelBase = `@trigger:${binding.triggerId}:${index}`;
    let sentinelFromPort = sentinelBase;
    let collisionIndex = 0;
    while (reservedTriggerFromPorts.has(sentinelFromPort)) {
      collisionIndex += 1;
      sentinelFromPort = `${sentinelBase}:${collisionIndex}`;
    }
    reservedTriggerFromPorts.add(sentinelFromPort);
    return {
      binding,
      canonical,
      sentinelFromPort,
      // A wildcard trigger target resolves no SDS identity and no aligned
      // layout — the same fact an opaque edge asserts, recorded the same way.
      opaque: wildcardTarget,
      alignedEligible: aligned !== null,
      alignedLayoutFields:
        (byteLength.present ? 1 : 0) |
        (fixedStringLength.present ? 2 : 0) |
        (requiredAlignment.present ? 4 : 0),
      byteLength: byteLength.value,
      fixedStringLength: fixedStringLength.value,
      requiredAlignment: requiredAlignment.value,
      schemaHash: schemaHashBytes(canonical?.schemaHash),
    };
  });

  const edgeDescriptors = edges.map((edge, index) => {
    const contract = check.edgeTypeContracts?.[index];
    if (!contract) {
      throw new Error(
        `Validated flow is missing the compiled type contract for edge ${index} ` +
          `(${edge.fromNodeId}.${edge.fromPortId} -> ${edge.toNodeId}.${edge.toPortId}).`,
      );
    }
    const canonicalFallbackAvailable =
      contract.compatibleWireFormats?.includes("flatbuffer") === true &&
      Boolean(contract.canonical?.producer || contract.canonical?.consumer);
    const sharedArenaEligible =
      dispatchByNodeId.get(edge.fromNodeId) === "linked-direct" &&
      dispatchByNodeId.get(edge.toNodeId) === "linked-direct";
    const alignedEligible =
      sharedArenaEligible &&
      contract.compatibleWireFormats?.includes("aligned-binary") === true &&
      Boolean(contract.aligned?.producer && contract.aligned?.consumer);
    const alignedLayout = alignedEligible ? contract.aligned.producer : null;
    const byteLength = edgeLayoutScalar(
      alignedLayout?.byteLength,
      "aligned byteLength",
    );
    const fixedStringLength = edgeLayoutScalar(
      alignedLayout?.fixedStringLength,
      "aligned fixedStringLength",
    );
    const requiredAlignment = edgeLayoutScalar(
      alignedLayout?.requiredAlignment,
      "aligned requiredAlignment",
    );
    return {
      edge,
      contract,
      // OPAQUE (SDS $PLG 1.0.13 / v1.164.0) reaches the compiled routing table.
      // Without it an opaque edge has neither a canonical type nor an aligned
      // layout, so BOTH typed routes in flow_runtime.cpp reject every frame and
      // the flow is inert after its first node. Opacity is the third, explicit
      // route: bytes, no identity, no layout.
      opaque: contract.opaque === true,
      canonicalFallbackAvailable,
      alignedEligible,
      alignedLayoutFields:
        (byteLength.present ? 1 : 0) |
        (fixedStringLength.present ? 2 : 0) |
        (requiredAlignment.present ? 4 : 0),
      byteLength: byteLength.value,
      fixedStringLength: fixedStringLength.value,
      requiredAlignment: requiredAlignment.value,
      schemaHash: schemaHashBytes(contract.schemaHash),
    };
  });

  const lines = [];
  lines.push("// Generated from the flow document by space-data-module flow compile — do not edit.");
  lines.push(`#define FLOW_NODE_COUNT ${nodes.length}u`);
  lines.push(`#define FLOW_ROUTE_EDGE_COUNT ${edges.length}u`);
  lines.push(`#define FLOW_EDGE_COUNT ${edges.length + triggerBindingDescriptors.length}u`);
  lines.push(`#define FLOW_TRIGGER_COUNT ${triggers.length}u`);
  lines.push(`#define FLOW_DEP_COUNT ${runtimeDependencies.length}u`);
  lines.push(`#define FLOW_TRIGGER_BINDING_COUNT ${triggerBindings.length}u`);
  lines.push(`#define FLOW_REQUIRED_PORT_COUNT ${requiredPorts.length}u`);
  lines.push("");

  // Prefixed guest-link entry declarations.
  const declaredEntries = new Set();
  for (const entry of nodeEntries) {
    if (entry.entrySymbol && !declaredEntries.has(entry.entrySymbol)) {
      declaredEntries.add(entry.entrySymbol);
      lines.push(`extern "C" int ${entry.entrySymbol}(void);`);
    }
  }
  lines.push("");

  const strConsts = [];
  const strName = (tag, value) => {
    const name = `kStr_${tag}`;
    strConsts.push(`static const char ${name}[] = ${cString(value)};`);
    return name;
  };
  const nodeStrs = nodeEntries.map((entry, index) => ({
    id: strName(`node${index}_id`, entry.node.nodeId),
    dep: entry.dependency ? strName(`node${index}_dep`, entry.dependency.pluginId) : null,
    plugin: strName(`node${index}_plugin`, entry.node.pluginId),
    method: strName(`node${index}_method`, entry.node.methodId),
    model: strName(`node${index}_model`, entry.dispatchModel),
    entry: entry.entrySymbol ? strName(`node${index}_entry`, entry.entrySymbol) : null,
  }));
  const depStrs = runtimeDependencies.map((dependency, index) => ({
    id: strName(`dep${index}_id`, dependency.pluginId),
    plugin: strName(`dep${index}_plugin`, dependency.pluginId),
    version: strName(`dep${index}_version`, dependency.manifest?.version ?? ""),
    sha256: strName(`dep${index}_sha256`, dependency.artifactLock?.sha256 ?? ""),
    entry: dependency.guestLink
      ? strName(
          `dep${index}_entry`,
          Object.values(dependency.guestLink.metadata?.methodSymbols ?? {})[0] ?? "",
        )
      : null,
  }));
  const sym = {
    malloc: strName("sym_malloc", "malloc"),
    free: strName("sym_free", "free"),
  };
  lines.push(...strConsts, "");

  for (const [index, descriptor] of edgeDescriptors.entries()) {
    if (descriptor.schemaHash.length === 0) continue;
    lines.push(
      `static const uint8_t kEdge${index}SchemaHash[] = { ${descriptor.schemaHash
        .map((byte) => `0x${byte.toString(16).padStart(2, "0")}`)
        .join(", ")} };`,
    );
  }
  for (const [index, descriptor] of triggerBindingDescriptors.entries()) {
    if (descriptor.schemaHash.length === 0) continue;
    lines.push(
      `static const uint8_t kTriggerBinding${index}SchemaHash[] = { ${descriptor.schemaHash
        .map((byte) => `0x${byte.toString(16).padStart(2, "0")}`)
        .join(", ")} };`,
    );
  }
  if (
    edgeDescriptors.some((descriptor) => descriptor.schemaHash.length > 0) ||
    triggerBindingDescriptors.some((descriptor) => descriptor.schemaHash.length > 0)
  ) {
    lines.push("");
  }

  lines.push(
    `FlowEdge g_edges[FLOW_EDGE_COUNT${edges.length + triggerBindingDescriptors.length === 0 ? " + 1" : ""}] = {`,
  );
  for (const [index, descriptor] of edgeDescriptors.entries()) {
    const { edge, contract } = descriptor;
    lines.push(
      `  { ${nodeIndex.get(edge.fromNodeId)}u, ${cString(edge.fromPortId)}, ` +
        `${nodeIndex.get(edge.toNodeId)}u, ${cString(edge.toPortId)}, ` +
        `${cNullableString(contract.schemaName)}, ${cNullableString(contract.fileIdentifier)}, ` +
        `${cNullableString(contract.schemaVersion)}, ` +
        `${descriptor.schemaHash.length > 0 ? `kEdge${index}SchemaHash` : "nullptr"}, ` +
        `${descriptor.schemaHash.length}u, ${cNullableString(contract.rootTypeName)}, ` +
        `${descriptor.canonicalFallbackAvailable ? 1 : 0}u, ` +
        `${descriptor.alignedEligible ? 1 : 0}u, ${descriptor.alignedLayoutFields}u, ` +
        `${descriptor.byteLength}u, ${descriptor.fixedStringLength}u, ` +
        `${descriptor.requiredAlignment}u, ${descriptor.opaque ? 1 : 0}u },`,
    );
  }
  for (const [index, descriptor] of triggerBindingDescriptors.entries()) {
    const { binding, canonical } = descriptor;
    lines.push(
      `  { ${nodeIndex.get(binding.targetNodeId)}u, ` +
        `${cString(descriptor.sentinelFromPort)}, ` +
        `${nodeIndex.get(binding.targetNodeId)}u, ${cString(binding.targetPortId)}, ` +
        `${cNullableString(canonical?.schemaName)}, ${cNullableString(canonical?.fileIdentifier)}, ` +
        `${cNullableString(canonical?.schemaVersion)}, ` +
        `${descriptor.schemaHash.length > 0 ? `kTriggerBinding${index}SchemaHash` : "nullptr"}, ` +
        `${descriptor.schemaHash.length}u, ${cNullableString(canonical?.rootTypeName)}, ` +
        `1u, ${descriptor.alignedEligible ? 1 : 0}u, ${descriptor.alignedLayoutFields}u, ${descriptor.byteLength}u, ` +
        `${descriptor.fixedStringLength}u, ${descriptor.requiredAlignment}u, ` +
        `${descriptor.opaque ? 1 : 0}u },`,
    );
  }
  lines.push("};");
  lines.push(
    `FlowTriggerBinding g_trigger_bindings[FLOW_TRIGGER_BINDING_COUNT${triggerBindings.length === 0 ? " + 1" : ""}] = {`,
  );
  for (const [index, descriptor] of triggerBindingDescriptors.entries()) {
    const { binding } = descriptor;
    lines.push(
      `  { ${triggerIndex.get(binding.triggerId)}u, ${nodeIndex.get(binding.targetNodeId)}u, ` +
        `${cString(binding.targetPortId)}, ${edges.length + index}u },`,
    );
  }
  lines.push("};");
  lines.push(
    `FlowRequiredPort g_required_ports[FLOW_REQUIRED_PORT_COUNT${requiredPorts.length === 0 ? " + 1" : ""}] = {`,
  );
  for (const requirement of requiredPorts) {
    lines.push(`  { ${requirement.nodeIndex}u, ${cString(requirement.portId)} },`);
  }
  lines.push("};");
  lines.push("");
  lines.push("FlowNodeDispatchDescriptorC g_dispatch_descriptors[FLOW_NODE_COUNT];");
  lines.push(
    `SignedArtifactDependencyDescriptorC g_dependency_descriptors[FLOW_DEP_COUNT${linkedDependencies.length === 0 ? " + 1" : ""}];`,
  );
  lines.push("");
  lines.push("static void flow_init_descriptors() {");
  nodeEntries.forEach((entry, index) => {
    const strs = nodeStrs[index];
    const dependencyIdx = entry.dependency
      ? `${runtimeDependencyIndexByPluginId.get(entry.dependency.pluginId)}u`
      : "0xFFFFFFFFu";
    lines.push("  {");
    lines.push(`    FlowNodeDispatchDescriptorC &d = g_dispatch_descriptors[${index}];`);
    lines.push(`    d.node_id_ptr = reinterpret_cast<uint32_t>(${strs.id});`);
    lines.push(`    d.node_index = ${index}u;`);
    lines.push(`    d.dependency_id_ptr = ${strs.dep ? `reinterpret_cast<uint32_t>(${strs.dep})` : "0"};`);
    lines.push(`    d.dependency_index = ${dependencyIdx};`);
    lines.push(`    d.plugin_id_ptr = reinterpret_cast<uint32_t>(${strs.plugin});`);
    lines.push(`    d.method_id_ptr = reinterpret_cast<uint32_t>(${strs.method});`);
    lines.push(`    d.dispatch_model_ptr = reinterpret_cast<uint32_t>(${strs.model});`);
    lines.push(`    d.entrypoint_ptr = ${strs.entry ? `reinterpret_cast<uint32_t>(${strs.entry})` : "0"};`);
    lines.push(`    d.malloc_symbol_ptr = reinterpret_cast<uint32_t>(${sym.malloc});`);
    lines.push(`    d.free_symbol_ptr = reinterpret_cast<uint32_t>(${sym.free});`);
    lines.push(`    d.stream_invoke_symbol_ptr = ${strs.entry ? `reinterpret_cast<uint32_t>(${strs.entry})` : "0"};`);
    lines.push("  }");
  });
  runtimeDependencies.forEach((dependency, index) => {
    const strs = depStrs[index];
    lines.push("  {");
    lines.push(`    SignedArtifactDependencyDescriptorC &dd = g_dependency_descriptors[${index}];`);
    lines.push(`    dd.dependency_id_ptr = reinterpret_cast<uint32_t>(${strs.id});`);
    lines.push(`    dd.plugin_id_ptr = reinterpret_cast<uint32_t>(${strs.plugin});`);
    lines.push(`    dd.version_ptr = reinterpret_cast<uint32_t>(${strs.version});`);
    lines.push(`    dd.sha256_ptr = reinterpret_cast<uint32_t>(${strs.sha256});`);
    lines.push(`    dd.entrypoint_ptr = ${strs.entry ? `reinterpret_cast<uint32_t>(${strs.entry})` : "0"};`);
    lines.push(`    dd.malloc_symbol_ptr = reinterpret_cast<uint32_t>(${sym.malloc});`);
    lines.push(`    dd.free_symbol_ptr = reinterpret_cast<uint32_t>(${sym.free});`);
    lines.push(`    dd.stream_invoke_symbol_ptr = ${strs.entry ? `reinterpret_cast<uint32_t>(${strs.entry})` : "0"};`);
    lines.push("  }");
  });
  lines.push("}");
  lines.push(
    "static struct FlowDescriptorInit { FlowDescriptorInit() { flow_init_descriptors(); } } g_flow_descriptor_init;",
  );
  lines.push("");

  const linked = nodeEntries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.dispatchModel === "linked-direct");
  lines.push("static inline bool flow_node_is_linked(uint32_t node) {");
  lines.push(
    `  switch (node) { ${linked.map(({ index }) => `case ${index}u:`).join(" ")} return true; default: return false; }`,
  );
  lines.push("}");
  lines.push("static inline int32_t flow_call_entry(uint32_t node) {");
  lines.push("  switch (node) {");
  for (const { entry, index } of linked) {
    lines.push(`    case ${index}u: return ${entry.entrySymbol}();`);
  }
  lines.push("    default: return -1;");
  lines.push("  }");
  lines.push("}");
  return {
    source: lines.join("\n") + "\n",
    linkedDependencies,
    runtimeDependencies,
  };
}

// ---------------------------------------------------------------------------
// Compilation — flow compile (thread-model-matched monolithic link)
// ---------------------------------------------------------------------------

const DEFAULT_WASM_STACK_SIZE_BYTES = 64 * 1024;

function resolveFlowStackSize({ stackSize, linkedDependencies }) {
  let effective = resolveStackSize(stackSize);
  for (const dependency of linkedDependencies ?? []) {
    const raw =
      dependency.guestLink?.metadata?.stackSize ??
      dependency.guestLink?.stackSize ??
      null;
    if (raw === undefined || raw === null) continue;
    let depStack;
    try {
      depStack = resolveStackSize(raw);
    } catch (error) {
      throw new Error(
        `Invalid guestLink stackSize on dependency "${dependency.pluginId}": ${error.message}`,
        { cause: error },
      );
    }
    if (depStack !== null && (effective === null || depStack > effective)) {
      effective = depStack;
    }
  }
  return effective;
}

async function linkFlowArtifactWithEmception({ runtimeSource, invokeHeader, generatedInc, manifestSource, programSource, dependencyObjects, engineLinked = false, stackSize = null }) {
  return runWithEmceptionLock(async (emception) => {
    const workDir = "/working/space-data-module-flow-compile";
    const write = (name, content) => emception.writeFile(`${workDir}/${name}`, content);
    emception.FS.mkdirTree(workDir);
    try {
      write("space_data_module_invoke.h", invokeHeader);
      write("flow_runtime.cpp", runtimeSource);
      write("flow_generated.inc", generatedInc);
      write("flow-manifest-exports.cpp", manifestSource);
      write("flow-program-exports.cpp", programSource);
      const objectPaths = [];
      dependencyObjects.forEach((objectBytes, index) => {
        const objectPath = `${workDir}/dep${index}.o`;
        emception.writeFile(objectPath, objectBytes);
        objectPaths.push(objectPath);
      });

      // -mbulk-memory: frame moves in the flow runtime (edge queues, arena
      // copies) lower to native memory.copy/memory.fill instead of byte
      // loops — decisive for interpreted hosts (loop C.5 wirespeed gate).
      // -DSDN_FLATSQL_LINKED compiles the direct engine-linkage block into
      // the runtime template (loop C.7): engine-facing calls become wasm
      // imports from modules "flatsql"/"flatsql_link" instead of hostcalls.
      const linkedDefine = engineLinked ? " -DSDN_FLATSQL_LINKED=1" : "";
      const compileCommands = [
        `em++ -c ${workDir}/flow_runtime.cpp -I${workDir} -std=c++17 -O3 -mbulk-memory -DNDEBUG${linkedDefine} -o ${workDir}/flow_runtime.o`,
        `em++ -c ${workDir}/flow-manifest-exports.cpp -std=c++17 -O3 -mbulk-memory -o ${workDir}/flow-manifest-exports.o`,
        `em++ -c ${workDir}/flow-program-exports.cpp -std=c++17 -O3 -mbulk-memory -o ${workDir}/flow-program-exports.o`,
      ];
      const exportSymbols = engineLinked
        ? [...FLOW_ARTIFACT_EXPORTS, ...FLOW_LINKED_EXPORTS]
        : FLOW_ARTIFACT_EXPORTS;
      const exportArgs = exportSymbols.map((symbol) => `-Wl,--export=${symbol}`).join(" ");
      const stackArg =
        stackSize !== null && stackSize > DEFAULT_WASM_STACK_SIZE_BYTES
          ? ` -Wl,-z,stack-size=${stackSize}`
          : "";
      const linkCommand =
        `em++ ${workDir}/flow_runtime.o ${workDir}/flow-manifest-exports.o ${workDir}/flow-program-exports.o ` +
        `${objectPaths.join(" ")} -O3 -s STANDALONE_WASM=1 -s ALLOW_MEMORY_GROWTH=1 ` +
        `-s ERROR_ON_UNDEFINED_SYMBOLS=0 -Wl,--allow-undefined -Wl,--strip-debug --no-entry${stackArg} ${exportArgs} ` +
        `-o ${workDir}/flow.wasm`;

      for (const command of [...compileCommands, linkCommand]) {
        const result = emception.run(command);
        if (result.returncode !== 0) {
          throw new Error(
            `Flow compilation failed (emception): ${command}\n${result.stderr || result.stdout}`,
          );
        }
      }
      return new Uint8Array(emception.readFile(`${workDir}/flow.wasm`));
    } finally {
      try {
        const entries = emception.FS.readdir(workDir).filter((entry) => entry !== "." && entry !== "..");
        for (const entry of entries) {
          emception.FS.unlink(`${workDir}/${entry}`);
        }
        emception.FS.rmdir(workDir);
      } catch {
        // Best-effort cleanup only.
      }
    }
  });
}

async function runWasiThreadsCompiler(command, args, cwd) {
  try {
    await execFileAsync(command, args, {
      cwd,
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = typeof error?.stderr === "string" ? error.stderr.trim() : "";
    const stdout = typeof error?.stdout === "string" ? error.stdout.trim() : "";
    throw new Error(
      `Flow compilation failed (wasi-threads): ${command} ${args.join(" ")}` +
        `${stderr || stdout ? `\n${stderr || stdout}` : ""}`,
      { cause: error },
    );
  }
}

async function linkFlowArtifactWithWasiThreads({
  runtimeSource,
  invokeHeader,
  generatedInc,
  manifestSource,
  programSource,
  dependencyObjects,
  engineLinked = false,
  sequential = false,
  stackSize = null,
}) {
  const toolchain = resolveWasiThreadsToolchain();
  const workDir = await mkdtemp(
    path.join(os.tmpdir(), "space-data-module-flow-wasi-threads-"),
  );
  try {
    const runtimePath = path.join(workDir, "flow_runtime.cpp");
    const manifestPath = path.join(workDir, "flow-manifest-exports.cpp");
    const programPath = path.join(workDir, "flow-program-exports.cpp");
    const runtimeObjectPath = path.join(workDir, "flow_runtime.o");
    const manifestObjectPath = path.join(workDir, "flow-manifest-exports.o");
    const programObjectPath = path.join(workDir, "flow-program-exports.o");
    const outputPath = path.join(workDir, "flow.wasm");

    await Promise.all([
      writeFile(path.join(workDir, "space_data_module_invoke.h"), invokeHeader),
      writeFile(path.join(workDir, "flow_generated.inc"), generatedInc),
      writeFile(runtimePath, runtimeSource),
      writeFile(manifestPath, manifestSource),
      writeFile(programPath, programSource),
    ]);
    const dependencyObjectPaths = [];
    for (let index = 0; index < dependencyObjects.length; index += 1) {
      const objectPath = path.join(workDir, `dep${index}.o`);
      await writeFile(objectPath, dependencyObjects[index]);
      dependencyObjectPaths.push(objectPath);
    }

    const commonCompileArgs = [
      ...toolchain.toolchainArgs,
      "-c",
      "-std=c++17",
      `-I${workDir}`,
      "-O3",
      ...(sequential ? [] : ["-matomics", "-pthread"]),
      "-mbulk-memory",
      "-fno-exceptions",
      "-DNDEBUG",
    ];
    const compileUnits = [
      [runtimePath, runtimeObjectPath],
      [manifestPath, manifestObjectPath],
      [programPath, programObjectPath],
    ];
    for (const [sourcePath, objectPath] of compileUnits) {
      const args = [
        ...commonCompileArgs,
        ...(sourcePath === runtimePath && engineLinked
          ? ["-DSDN_FLATSQL_LINKED=1"]
          : []),
        sourcePath,
        "-o",
        objectPath,
      ];
      await runWasiThreadsCompiler(toolchain.clangxx, args, workDir);
    }

    const exportSymbols = engineLinked
      ? [...FLOW_ARTIFACT_EXPORTS, ...FLOW_LINKED_EXPORTS]
      : FLOW_ARTIFACT_EXPORTS;
    const linkArgs = [
      ...toolchain.toolchainArgs,
      runtimeObjectPath,
      manifestObjectPath,
      programObjectPath,
      ...dependencyObjectPaths,
      "-O3",
      "-mexec-model=reactor",
      ...(sequential
        ? ["-mbulk-memory", "-Wl,--initial-memory=16777216", "-Wl,--max-memory=2147483648"]
        : PTHREAD_FINAL_LINK_FLAGS),
      "-Wl,--strip-debug",
      ...(stackSize !== null && stackSize > DEFAULT_WASM_STACK_SIZE_BYTES
        ? [`-Wl,-z,stack-size=${stackSize}`]
        : []),
      "-Wl,--export-memory",
      "-Wl,--allow-undefined",
      ...exportSymbols.map((symbol) => `-Wl,--export=${symbol}`),
      "-o",
      outputPath,
    ];
    if (sequential) {
      assertSequentialFlagsAbsent(linkArgs, { threadModel: WASI_SEQUENTIAL_THREAD_MODEL });
    } else {
      assertPthreadFlagsPresent(linkArgs, { threadModel: HISTORICAL_PTHREAD_THREAD_MODEL });
    }
    await runWasiThreadsCompiler(toolchain.clangxx, linkArgs, workDir);
    return new Uint8Array(await readFile(outputPath));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

// The flow link through the compile cache (src/compiler/compileCache.js): keyed
// on every generated source, every dependency and library object, the link
// mode, the toolchain identity, the SDK compiler identity and this file's
// bytes (its compile and link flags). An unchanged flow is not relinked.
const FLOW_COMPILER_SOURCE = new URL(import.meta.url);
let flowCompilerDigestPromise = null;

async function linkFlowArtifactCached(link, threadModel, inputs) {
  const cache = openCompileCache();
  if (!cache) return link(inputs);
  flowCompilerDigestPromise ??= readFile(FLOW_COMPILER_SOURCE).then((bytes) => sha256Hex(bytes));
  let toolchain;
  if (threadModel === FLOW_THREAD_MODEL.SINGLE_THREAD) {
    toolchain = { kind: "emception", id: await getEmceptionCompileIdentity() };
  } else {
    const wasi = resolveWasiThreadsToolchain();
    toolchain = {
      kind: "wasi",
      id: await getNativeClangIdentity({
        drivers: [wasi.clangxx],
        toolchainArgs: wasi.toolchainArgs,
        roots: [wasi.sysroot, wasi.resourceDir],
      }),
    };
  }
  const key = digestOf({
    format: COMPILE_CACHE_FORMAT,
    step: "flow-link",
    sdk: await getSdkCompileIdentity(),
    flowCompiler: await flowCompilerDigestPromise,
    toolchain,
    threadModel,
    engineLinked: Boolean(inputs.engineLinked),
    sequential: Boolean(inputs.sequential),
    ...(inputs.stackSize !== null && inputs.stackSize > DEFAULT_WASM_STACK_SIZE_BYTES
      ? { stackSize: inputs.stackSize }
      : {}),
    sources: digestFiles({
      "flow_runtime.cpp": inputs.runtimeSource,
      "space_data_module_invoke.h": inputs.invokeHeader,
      "flow_generated.inc": inputs.generatedInc,
      "flow-manifest-exports.cpp": inputs.manifestSource,
      "flow-program-exports.cpp": inputs.programSource,
    }),
    objects: inputs.dependencyObjects.map((bytes) => sha256Hex(bytes)),
  });
  const entry = await cache.get(key);
  if (entry?.blobs?.wasm) return entry.blobs.wasm;
  const wasmBytes = await link(inputs);
  await cache.put(key, { wasm: wasmBytes }, { step: "flow-link" });
  return wasmBytes;
}

/**
 * Compile a validated flow document into the linked-direct flow bundle.
 * Returns { check, manifest, artifact, outputs, report }.
 */
export async function compileFlowProgram({
  flow,
  dependencies,
  outDir,
  flowSourcePath = null,
  catalog,
  standardsRoot,
  allowTestSigner = false,
  stackSize,
}) {
  const check = checkFlowProgram({ flow, dependencies });
  if (!check.ok) {
    const error = new Error(
      `Flow validation failed:\n${check.errors.map((issue) => `  ${issue.code}: ${issue.message}`).join("\n")}`,
    );
    error.check = check;
    throw error;
  }

  await verifyIsomorphicNodeArtifacts({
    flow,
    check,
    dependencies,
    flowSourcePath,
    allowTestSigner,
  });

  const standardsOptions = { catalog, standardsRoot };
  const dependencyPluginIds = [
    ...new Set(
      check.nodes
        .filter(
          (node) =>
            node.dispatchModel === "linked-direct" ||
            node.dispatchModel === "isomorphic",
        )
        .map((node) => node.pluginId),
    ),
  ];
  for (const pluginId of dependencyPluginIds) {
    const dependency = dependencies.get(pluginId);
    const report = await validateArtifactWithStandards({
      manifest: dependency.manifest,
      sourceName: `dependency[${JSON.stringify(pluginId)}]`,
      ...standardsOptions,
    });
    if (!report.ok) {
      const error = new Error(
        `Dependency manifest standards validation failed for plugin "${pluginId}".`,
      );
      error.report = report;
      error.dependencyPluginId = pluginId;
      throw error;
    }
  }

  const {
    source: generatedInc,
    linkedDependencies,
    runtimeDependencies,
  } = generateFlowTables({ flow, check, dependencies });
  const manifest = buildFlowModuleManifest({ flow, check, dependencies });
  const sourceName = outDir
    ? path.join(outDir, "isomorphic", "module.wasm")
    : `${flow.programId} (flow bundle)`;
  const manifestReport = await validateArtifactWithStandards({
    manifest,
    sourceName,
    ...standardsOptions,
  });
  if (!manifestReport.ok) {
    const error = new Error("Flow manifest compliance validation failed.");
    error.report = manifestReport;
    throw error;
  }
  const flowPlgBytes = encodePluginManifest(manifest);
  const programBytes = encodeFlowDocumentProgram(flow);

  const runtimeSource = await readFile(RUNTIME_TEMPLATE_PATH, "utf8");
  const manifestSource = generateEmbeddedManifestSource({
    manifest: flowPlgBytes,
  });
  const programSource = generateEmbeddedManifestSource({
    manifest: programBytes,
    bytesSymbol: "flow_get_manifest_flatbuffer",
    sizeSymbol: "flow_get_manifest_flatbuffer_size",
    bufferSymbol: "g_flow_program",
  });

  const linkFlowArtifact =
    check.threadModel !== FLOW_THREAD_MODEL.SINGLE_THREAD
      ? linkFlowArtifactWithWasiThreads
      : linkFlowArtifactWithEmception;
  const flowLibraries = await collectFlowLibraryObjects(linkedDependencies);
  const effectiveStackSize = resolveFlowStackSize({ stackSize, linkedDependencies });
  let wasmBytes;
  let report;
  try {
    wasmBytes = await linkFlowArtifactCached(linkFlowArtifact, check.threadModel, {
      runtimeSource,
      invokeHeader: generateInvokeSupportHeader(),
      generatedInc,
      manifestSource,
      programSource,
      dependencyObjects: [
        ...linkedDependencies.map((dependency) => dependency.guestLink.objectBytes),
        ...flowLibraries.map((library) => library.objectBytes),
      ],
      engineLinked: Boolean(check.engineLinkage),
      sequential: check.threadModel === FLOW_THREAD_MODEL.WASI_SEQUENTIAL,
      stackSize: effectiveStackSize,
    });
    wasmBytes = stripNonEssentialWasmSections(wasmBytes).wasmBytes;
    wasmBytes = appendWasmCustomSection(
      wasmBytes,
      SDS_MANIFEST_SECTION_NAME,
      flowPlgBytes,
    );
    if (check.threadModel === FLOW_THREAD_MODEL.WASI_THREADS) {
      assertPthreadArtifact(wasmBytes, { source: sourceName });
    } else if (check.threadModel === FLOW_THREAD_MODEL.WASI_SEQUENTIAL) {
      assertSequentialArtifact(wasmBytes, { source: sourceName });
    }

    report = await validateArtifactWithStandards({
      manifest,
      wasmBytes,
      sourceName,
      ...standardsOptions,
    });
    if (!report.ok) {
      const error = new Error("Flow artifact compliance validation failed.");
      error.report = report;
      throw error;
    }
  } catch (error) {
    throw withLibraryContext(error, flowLibraries);
  }

  const dependencyRecords = [];
  for (const dependency of runtimeDependencies) {
    let sha256 = dependency.artifactLock?.sha256 ?? null;
    if (!sha256) {
      try {
        sha256 = bytesToHex(
          await sha256Bytes(new Uint8Array(await readFile(dependency.wasmPath))),
        );
      } catch {
        sha256 = null;
      }
    }
    dependencyRecords.push({
      kind: "node",
      dependencyId: dependency.pluginId,
      pluginId: dependency.pluginId,
      version: dependency.manifest?.version ?? null,
      sha256,
      dispatchModel: dependency.artifactLock ? "isomorphic" : "linked-direct",
      artifactPath: dependency.artifactLock?.path ?? null,
      publisher: dependency.artifactLock?.publisher ?? null,
      symbolPrefix: dependency.guestLink?.metadata?.symbolPrefix ?? null,
      methodSymbols: dependency.guestLink?.metadata?.methodSymbols ?? {},
      ...(dependency.guestLink?.libraries?.length
        ? {
            libraries: dependency.guestLink.libraries.map(({ name, version, namespace, sha256: librarySha256 }) => ({
              name,
              version,
              namespace,
              sha256: librarySha256,
            })),
          }
        : {}),
    });
  }
  for (const component of check.componentDependencies ?? []) {
    dependencyRecords.push({
      kind: "component",
      dependencyId: component.pluginId,
      pluginId: component.pluginId,
      minVersion: component.minVersion,
      maxVersion: component.maxVersion,
      resolved: component.resolved,
      declaredBy: component.declaredBy,
    });
  }

  const artifact = {
    programId: flow.programId,
    name: flow.name ?? null,
    version: flow.version ?? null,
    compiler:
      check.threadModel !== FLOW_THREAD_MODEL.SINGLE_THREAD
        ? `space-data-module flow compile (isomorphic, ${check.threadModel})`
        : "space-data-module flow compile (isomorphic, emception)",
    threadModel: check.threadModel,
    ...(effectiveStackSize !== null && effectiveStackSize > DEFAULT_WASM_STACK_SIZE_BYTES
      ? { stackSize: effectiveStackSize }
      : {}),
    nodes: (flow.nodes ?? []).length,
    edges: (flow.edges ?? []).length,
    triggers: (flow.triggers ?? []).length,
    capabilities: check.capabilities,
    // "flatsql-direct": engine-facing query calls are direct wasm imports
    // from the live store engine instance (modules "flatsql"/"flatsql_link");
    // "bridge": queries travel the storage.flatsql_* capability hostcalls.
    engineLinkage: check.engineLinkage ? "flatsql-direct" : "bridge",
    dispatch: check.nodes,
    dependencies: dependencyRecords,
  };

  const outputs = {};
  if (outDir) {
    const moduleWasmPath = path.join(outDir, "isomorphic", "module.wasm");
    await mkdir(path.dirname(moduleWasmPath), { recursive: true });
    await writeFile(moduleWasmPath, wasmBytes);
    const runtimeWasmPath = path.join(outDir, "runtime.wasm");
    await writeFile(runtimeWasmPath, wasmBytes);
    const manifestPath = path.join(outDir, "plugin-manifest.json");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const flowPlgPath = path.join(outDir, "flow.plg");
    await writeFile(flowPlgPath, flowPlgBytes);
    const artifactPath = path.join(outDir, "artifact.json");
    await writeFile(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`);
    const flowJsonPath = path.join(outDir, "flow.json");
    const flowJson = flowSourcePath
      ? await readFile(flowSourcePath, "utf8")
      : `${JSON.stringify(flow, null, 2)}\n`;
    await writeFile(flowJsonPath, flowJson);
    outputs.moduleWasmPath = moduleWasmPath;
    outputs.runtimeWasmPath = runtimeWasmPath;
    outputs.manifestPath = manifestPath;
    outputs.flowPlgPath = flowPlgPath;
    outputs.artifactPath = artifactPath;
    outputs.flowJsonPath = flowJsonPath;
    if (check.engineLinkage) {
      // Ship the deterministic flatsql_link shim next to the artifact so any
      // host can instantiate the memory-crossing component without depending
      // on the SDK at runtime (sdn-server embeds the identical bytes).
      const shimPath = path.join(outDir, "flatsql-link-shim.wasm");
      await writeFile(shimPath, FLATSQL_LINK_SHIM_WASM);
      outputs.linkShimPath = shimPath;
    }
  }

  return {
    check,
    manifest,
    flowPlgBytes,
    artifact,
    wasmBytes,
    outputs,
    report,
  };
}

// Internals exposed for regression tests only (see test/flow-wildcard-edge-contract.test.js).
export const __testables = {
  resolveEdgeTypeContract,
  signedFlowEdgeContract,
  // Exposed so the admissible-signature contract can be tested against the
  // SHARED statement-domain vectors directly, instead of inferring it from a
  // full compile that fails for a dozen later reasons.
  verifyIsomorphicNodeArtifacts,
  normalizePluginFamilyName,
  resolveNodePluginFamilyBindings,
};
