import { SDS_MANIFEST_SECTION_NAME } from "../bundle/constants.js";
import {
  resolveModuleSignaturePolicy,
  verifyModuleArtifact,
} from "../bundle/signing.js";
import { readBoundManifestBytes } from "../bundle/codeManifest.js";
import { createBrowserModuleHarness } from "../host/browserModuleHarness.js";
import { sha256Bytes } from "../utils/crypto.js";
import { bytesToHex } from "../utils/encoding.js";
import {
  canonicalConfigInput,
  childRequestFrame,
  configRequestFrame,
  decodeCanonicalPlg,
  exactArtifactBytes,
  flowManifestNodes,
  flowOutputFrame,
  normalizeNodeId,
  normalizePluginId,
} from "./flowAbi.js";
import { createFlowRuntimeHost } from "./flowRuntimeHost.js";

// The flow's node list comes from its SIGNED code: the manifest the parent's
// running instance returns (or an sds.manifest section left in the bytes
// before the trailer). The trailer's manifest entry is not covered by the
// signature; it is only compared with the code's copy, and a difference is
// refused by name (readBoundManifestBytes).
async function signedFlowManifest(artifactBytes, parent) {
  const manifestBytes = await readBoundManifestBytes(artifactBytes, {
    instance: parent.instance,
    memory: parent.memory,
  });
  if (!manifestBytes) {
    throw new Error(
      `Isomorphic flow artifact carries no PLG manifest in its signed code (no ${SDS_MANIFEST_SECTION_NAME} section, no manifest export).`,
    );
  }
  return decodeCanonicalPlg(manifestBytes, "Signed flow manifest");
}

function childEmbeddedManifest(harness, nodeId) {
  const manifestBytes = harness.readManifest();
  if (manifestBytes) {
    return decodeCanonicalPlg(
      manifestBytes,
      `Isomorphic node "${nodeId}" child manifest`,
    );
  }
  throw new Error(
    `Isomorphic node "${nodeId}" has signed CONFIG bytes, but its child artifact exposes no PLG manifest.`,
  );
}

/**
 * Instantiate one compiled flow runtime plus one exact hash-bound signed child
 * instance per isomorphic graph node. Artifact verification remains keyed by
 * plugin dependency while instance state, signed opaque CONFIG, and dispatch
 * remain keyed by nodeId. The adapter converts generic PIV/TAB frame envelopes
 * without inspecting application schemas.
 */
export async function createIsomorphicFlowRuntimeHost(options = {}) {
  if (options.wasmModule !== undefined && options.wasmModule !== null) {
    throw new TypeError(
      "Isomorphic flow hosting rejects a precompiled WebAssembly.Module because it cannot prove that module matches the signed parent PLG artifact bytes.",
    );
  }
  const parentArtifactBytes = exactArtifactBytes(
    options.wasmSource ?? options.wasmBytes,
  );
  const parentSignaturePolicy = resolveModuleSignaturePolicy(options);
  if (parentSignaturePolicy) {
    await verifyModuleArtifact(parentArtifactBytes, parentSignaturePolicy);
  }
  const parent = await createFlowRuntimeHost({
    wasmSource: parentArtifactBytes,
    // UNCONDITIONAL, with no opt-out. This host mounts every isomorphic child
    // through the BROWSER module harness, whose gate cannot be turned off — so
    // an escape hatch here would only ever produce an ungated parent with
    // gated children, and a half-gate is not a gate. There is no legitimate
    // non-browser use of this host precisely because of that mount; callers
    // that want the runtime-agnostic host call createFlowRuntimeHost, which
    // does take a stated leg.
    runtimeTarget: "browser",
    args: options.args,
    env: options.env,
    logOutput: options.logOutput,
    extraImports: options.extraImports,
    legacyHostImportCompat: options.legacyHostImportCompat,
    engineLink: options.engineLink,
  });
  const manifestNodes = flowManifestNodes(
    await signedFlowManifest(parentArtifactBytes, parent),
  );
  const declared = new Map();
  for (let index = 0; index < parent.dependencyCount; index += 1) {
    const descriptor = parent.getDependencyDescriptor(index);
    if (declared.has(descriptor.pluginId)) {
      throw new Error(`Flow declares duplicate dependency "${descriptor.pluginId}".`);
    }
    declared.set(descriptor.pluginId, descriptor);
  }

  const childArtifacts = new Map();
  for (const child of options.children ?? []) {
    const pluginId = normalizePluginId(child?.pluginId);
    if (childArtifacts.has(pluginId)) {
      throw new Error(`Isomorphic child "${pluginId}" is supplied more than once.`);
    }
    const descriptor = declared.get(pluginId);
    if (!descriptor || !descriptor.sha256) {
      throw new Error(
        `Isomorphic child "${pluginId}" is not bound by a parent dependency SHA-256 descriptor.`,
      );
    }
    const artifactBytes = exactArtifactBytes(child.wasmSource);
    const sha256 = bytesToHex(await sha256Bytes(artifactBytes));
    if (sha256 !== descriptor.sha256) {
      throw new Error(
        `Isomorphic child "${pluginId}" hash mismatch: expected ${descriptor.sha256}, received ${sha256}.`,
      );
    }
    childArtifacts.set(pluginId, {
      child,
      pluginId,
      sha256,
      descriptor,
      artifactBytes,
    });
  }

  const childRecords = new Map();
  const handlers = {};
  const reservedHandlerKeys = new Set();
  try {
    for (let index = 0; index < parent.nodeCount; index += 1) {
      const node = parent.getNodeDispatchDescriptor(index);
      if (node.dispatchModel !== "isomorphic") continue;
      const nodeId = normalizeNodeId(node.nodeId);
      const artifact = childArtifacts.get(node.pluginId);
      if (!artifact) {
        throw new Error(
          `Flow is missing exact isomorphic child artifact "${node.pluginId}" for node "${node.nodeId}".`,
        );
      }
      if (childRecords.has(nodeId)) {
        throw new Error(`Flow declares duplicate isomorphic node "${nodeId}".`);
      }
      const signedNode = manifestNodes.get(nodeId);
      if (!signedNode || signedNode.pluginId !== node.pluginId) {
        throw new Error(
          `Runtime node "${nodeId}" does not match the signed parent PLG node declaration.`,
        );
      }

      const { child, artifactBytes, descriptor, pluginId, sha256 } = artifact;
      const harness = await createBrowserModuleHarness({
        wasmSource: artifactBytes,
        manifest: child.manifest,
        surface: child.surface ?? "direct",
        verifySignature: child.verifySignature,
        host: child.host,
        hostcallDispatch: child.hostcallDispatch,
        imports: child.imports,
      });
      const config = signedNode.config.slice();
      let configInput = null;
      try {
        configInput =
          config.length > 0
            ? canonicalConfigInput(
                childEmbeddedManifest(harness, nodeId),
                node.methodId,
                nodeId,
              )
            : null;
      } catch (error) {
        harness.destroy();
        throw error;
      }
      const record = {
        nodeId,
        pluginId,
        sha256,
        descriptor,
        config: config.slice(),
        configInputPortId: configInput?.portId ?? null,
        harness,
      };
      childRecords.set(nodeId, record);
      handlers[nodeId] = async ({ methodId, frames }) => {
        if (
          configInput &&
          frames.some((frame) => frame?.portId === configInput.portId)
        ) {
          throw new Error(
            `Isomorphic node "${nodeId}" invocation cannot override its signed CONFIG input.`,
          );
        }
        const inputs = frames.map(childRequestFrame);
        if (configInput) {
          inputs.unshift(configRequestFrame(configInput, config));
        }
        const response = await harness.invoke({ methodId, inputs });
        return {
          statusCode: response.statusCode,
          yielded: response.yielded,
          backlogRemaining: response.backlogRemaining,
          outputs: response.outputs.map(flowOutputFrame),
          errorCode: response.errorCode,
          errorMessage: response.errorMessage,
        };
      };
      reservedHandlerKeys.add(`${pluginId}:${node.methodId}`);
      if (descriptor.dependencyId) {
        reservedHandlerKeys.add(descriptor.dependencyId);
      }
    }
  } catch (error) {
    for (const record of childRecords.values()) record.harness.destroy();
    throw error;
  }

  return {
    ...parent,
    parent,
    children: childRecords,
    async drain(drainOptions = {}) {
      const customHandlers = drainOptions.handlers ?? {};
      for (const key of reservedHandlerKeys) {
        if (Object.prototype.hasOwnProperty.call(customHandlers, key)) {
          throw new Error(
            `Custom handler "${key}" cannot override node-scoped isomorphic dispatch.`,
          );
        }
      }
      return parent.drain(
        { ...customHandlers, ...handlers },
        {
          ...drainOptions,
          handlers: undefined,
        },
      );
    },
    destroy() {
      for (const record of childRecords.values()) record.harness.destroy();
    },
  };
}
