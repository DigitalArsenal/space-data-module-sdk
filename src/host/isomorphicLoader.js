/**
 * Isomorphic module loader — NODE/WasmEdge leg (the `default` condition).
 *
 * Unified entry point that detects the runtime environment and artifact
 * profile, then loads the module through the appropriate path:
 *   - Browser (jsdom/embedded window under Node): createBrowserModuleHarness
 *   - Node/WasmEdge: createModuleHarness (subprocess) or the WasmEdge command
 *     harness below
 *
 * The same compiled .wasm artifact works in every environment; only HOW it is
 * launched differs, and that difference is absorbed here — never in a guest.
 *
 * A browser resolves `./host/isomorphic` to `isomorphicLoaderBrowser.js`
 * instead, via the package's `browser` export condition. The two legs share
 * `isomorphicLoaderCore.js` so the runtime-independent half cannot drift. The
 * split is what keeps a browser bundle from statically resolving the
 * node:child_process/os/path/fs imports below
 * (`module-sdk-browser-entry-node-builtins`).
 */

import {
  createBrowserModuleHarness,
  toLoadableWasmBytes,
  zeroWasmBytes,
} from "./browserModuleHarness.js";
import {
  resolveModuleSignaturePolicy,
  verifyModuleArtifact,
} from "../bundle/signing.js";
import { readBoundManifestBytes } from "../bundle/codeManifest.js";
import { decodePlgManifest } from "../manifest/plgCodec.js";
import { attachHostDispatch, inspectModule } from "./isomorphicLoaderCore.js";
import { assertArtifactRuntimeTarget } from "./runtimeTargetGate.js";
import { DEFAULT_HOSTCALL_IMPORT_MODULE } from "./abi.js";
import { WasiExitError } from "./wasiShim.js";
import { invokeErrorFromCommandRun } from "../invoke/commandOutcome.js";
import { normalizeWasmEdgeOutcome } from "../testing/wasmedgeOutput.js";

/** The runner's hostcall relay stream (--sdm-hostcall-fd): the child's first extra stdio pipe. */
const HOSTCALL_RELAY_FD = 3;

/** The typed failure the WasmEdge command harness's runner answers for any operation but plugin.getConfig. */
export const WASMEDGE_UNSUPPORTED_MESSAGE = "the WasmEdge command harness serves only plugin.getConfig";

export { inspectModule, attachHostDispatch };

const isBrowser =
  typeof globalThis.window !== "undefined" &&
  typeof globalThis.document !== "undefined";

async function createWasmEdgeCommandHarness(options = {}) {
  const [
    { spawn },
    { readFile },
    pathModule,
    { encodePluginInvokeRequest, decodePluginInvokeResponse },
    { buildWasmEdgeSpawnEnv },
    { DefaultInvokeExports },
    { toUint8Array },
  ] = await Promise.all([
    import("node:child_process"),
    import("node:fs/promises"),
    import("node:path"),
    import("../invoke/codec.js"),
    import("../testing/processInvoke.js"),
    import("../runtime/constants.js"),
    import("../runtime/bufferLike.js"),
  ]);
  const path = pathModule.default ?? pathModule;
  const wasmPath = path.resolve(String(options.wasmSource));
  const wasmBytes = await readFile(wasmPath);
  // Signed/published artifacts carry an appended publication record
  // collection that WasmEdge rejects ("malformed section id"). Strip to the
  // canonical module payload; if anything was stripped, launch WasmEdge from
  // a temp copy of the stripped bytes. Under a signature policy loadModule()
  // passes, as wasmSource, its own private copy of the bytes it verified, so
  // these are those bytes, not a second read of the caller's file.
  const loadableBytes = toLoadableWasmBytes(wasmBytes);
  const inspection = await inspectModule(loadableBytes);

  const threaded = inspection.imports.some((entry) =>
    entry.module === "wasi" && entry.name === "thread-spawn");
  // The plain WasmEdge CLI provides WASI and nothing else: an artifact that
  // imports the typed hostcall bridge (space_data_module_host) fails to
  // instantiate there ("unknown import"). The SDK's runner serves the bridge,
  // threaded or not, so a bridged artifact always runs on it; plain wasmedge
  // stays for WASI-only artifacts.
  const bridged = inspection.imports.some((entry) =>
    entry.module === DEFAULT_HOSTCALL_IMPORT_MODULE);
  const useRunner = threaded || bridged;
  const hasCommand = inspection.exports.includes(DefaultInvokeExports.commandSymbol);
  const hasDirect = inspection.exports.includes(DefaultInvokeExports.invokeSymbol);
  // The one-shot wasi-threads runner serves the direct surface of a reactor,
  // and of a command artifact when the caller asks for it (--sdm-direct): the
  // module's constructors then run through its initializer export, never main.
  const surface = hasCommand && !(options.surface === "direct" && useRunner && hasDirect)
    ? "command"
    : "direct";
  if (surface === "direct" && (!useRunner || !hasDirect)) {
    throw new Error(
      "Standalone WasmEdge loading requires a command-surface artifact with the _start export.",
    );
  }

  const command = useRunner
    ? await (await import("../testing/buildWasmEdgeRunner.js")).resolveWasmEdgeWasiThreadsRunner(options)
    : options.wasmEdgeRunnerBinary ?? options.wasmEdgeBinary ?? "wasmedge";
  let launchWasmPath = wasmPath;
  let tempArtifactDir = null;
  const ensureTempDir = async () => {
    if (!tempArtifactDir) {
      const [{ mkdtemp }, osModule] = await Promise.all([
        import("node:fs/promises"),
        import("node:os"),
      ]);
      const os = osModule.default ?? osModule;
      tempArtifactDir = await mkdtemp(path.join(os.tmpdir(), "sdm-module-"));
    }
    return tempArtifactDir;
  };
  if (loadableBytes.byteLength !== wasmBytes.byteLength) {
    const { writeFile } = await import("node:fs/promises");
    launchWasmPath = path.join(await ensureTempDir(), "module.wasm");
    await writeFile(launchWasmPath, loadableBytes);
  }
  // The runner serves the bridge one of two ways. With options.serveHostcalls
  // it relays every hostcall to this process, where options.hostcallDispatch
  // (else options.host) answers it - async operations included - while the
  // guest thread blocks. Otherwise it replays staged $PIV answers, as on the
  // parity lanes: plugin.getConfig answers the module's config (options.config,
  // else the host's plugin.getConfig(), else {}), and every other operation
  // answers a typed "unsupported" failure.
  const hostcallArgs = [];
  let relayDispatch = null;
  if (bridged && options.serveHostcalls === true) {
    if (typeof options.hostcallDispatch !== "function" && !options.host) {
      throw new TypeError("serveHostcalls needs options.host or options.hostcallDispatch to answer the module's hostcalls.");
    }
    const { createAsyncHostDispatcher } = await import("./abi.js");
    relayDispatch = typeof options.hostcallDispatch === "function" ? options.hostcallDispatch : createAsyncHostDispatcher(options.host);
    hostcallArgs.push("--sdm-hostcall-fd", String(HOSTCALL_RELAY_FD));
  } else if (bridged) {
    const [{ writeFile }, { encodeParityHostcallAnswers, PARITY_HOSTCALL_FILES }] = await Promise.all([
      import("node:fs/promises"),
      import("../testing/parityHostcalls.js"),
    ]);
    const config = options.config ??
      (typeof options.host?.plugin?.getConfig === "function" ? await options.host.plugin.getConfig() : {});
    const answers = encodeParityHostcallAnswers(config, WASMEDGE_UNSUPPORTED_MESSAGE);
    const dir = await ensureTempDir();
    const configPath = path.join(dir, PARITY_HOSTCALL_FILES.config);
    const unsupportedPath = path.join(dir, PARITY_HOSTCALL_FILES.unsupported);
    await writeFile(configPath, answers.config);
    await writeFile(unsupportedPath, answers.unsupported);
    hostcallArgs.push("--sdm-hostcall-config", configPath, "--sdm-hostcall-unsupported", unsupportedPath);
  }

  const args = [
    ...(surface === "direct" && hasCommand ? ["--sdm-direct"] : []),
    ...hostcallArgs,
    ...(options.enableThreads === false ? [] : ["--enable-threads"]),
    ...Object.entries(options.env ?? {}).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
    launchWasmPath,
    ...(Array.isArray(options.args) ? options.args : []),
  ];
  const launchPlan = {
    command,
    args,
    env: buildWasmEdgeSpawnEnv(options.env),
    cwd: options.cwd ?? process.cwd(),
    wasmPath: launchWasmPath,
  };

  const hostcallRelay = relayDispatch ? import("./hostcallRelay.js") : null;
  if (hostcallRelay) await hostcallRelay;

  async function invokeRaw(requestBytes) {
    const normalizedRequest = toUint8Array(requestBytes);
    if (!normalizedRequest) {
      throw new TypeError(
        "Expected Uint8Array, ArrayBufferView, or ArrayBuffer request bytes.",
      );
    }

    return new Promise((resolve, reject) => {
      const child = spawn(launchPlan.command, launchPlan.args, {
        cwd: launchPlan.cwd,
        env: launchPlan.env,
        stdio: relayDispatch ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
      });
      if (relayDispatch) {
        hostcallRelay.then(({ serveHostcallRelay }) => serveHostcallRelay(child.stdio[HOSTCALL_RELAY_FD], relayDispatch));
      }
      const stdoutChunks = [];
      const stderrChunks = [];

      function formatFailure(message, cause = null) {
        const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
        const details = stderrText ? `${message}\n${stderrText}` : message;
        return cause ? new Error(details, { cause }) : new Error(details);
      }

      child.stdout.on("data", (chunk) => {
        stdoutChunks.push(Buffer.from(chunk));
      });
      child.stderr.on("data", (chunk) => {
        stderrChunks.push(Buffer.from(chunk));
      });
      child.on("error", (error) => {
        reject(
          formatFailure(
            "Failed to launch WasmEdge command harness.",
            error,
          ),
        );
      });
      child.on("close", (code, signal) => {
        if (signal !== null) {
          reject(
            formatFailure(
              `WasmEdge command harness exited with signal ${signal}.`,
            ),
          );
          return;
        }
        const stdout = new Uint8Array(Buffer.concat(stdoutChunks));
        if (code === 0) {
          resolve(stdout);
          return;
        }
        const stderr = Buffer.concat(stderrChunks);
        const normalized = normalizeWasmEdgeOutcome({ stdout, stderr });
        const invokeError = invokeErrorFromCommandRun(code, normalized.stdout);
        if (invokeError) {
          reject(invokeError);
        } else if (normalized.diagnostics) {
          reject(new Error(
            `WasmEdge command harness exited with code ${code}.\n${normalized.diagnosticText.trim()}`,
          ));
        } else {
          const error = new WasiExitError(code);
          error.stderr = stderr.toString("utf8");
          reject(error);
        }
      });
      child.stdin.end(Buffer.from(normalizedRequest));
    });
  }

  return {
    runtime: {
      kind: "wasmedge",
      profile: inspection.profile,
      surface,
    },
    launchPlan,
    invokeRaw,
    async invoke(request = {}) {
      const requestBytes = encodePluginInvokeRequest(request);
      const responseBytes = await invokeRaw(requestBytes);
      return decodePluginInvokeResponse(responseBytes);
    },
    readManifest() {
      return null;
    },
    async destroy() {
      if (tempArtifactDir) {
        const { rm } = await import("node:fs/promises");
        await rm(tempArtifactDir, { recursive: true, force: true });
        tempArtifactDir = null;
      }
    },
  };
}

/**
 * Load a WASM module isomorphically.
 *
 * @param {Object} options
 * @param {Uint8Array|ArrayBuffer|Response|string|WebAssembly.Module} options.wasmSource
 *   The WASM artifact — same binary for all runtimes.
 * @param {Object} [options.host] - Host instance (BrowserHost or NodeHost).
 * @param {string[]} [options.args] - WASI args.
 * @param {Object} [options.env] - WASI environment variables.
 * @param {string} [options.surface] - "direct" or "command".
 * @param {Object} [options.config] - The module config plugin.getConfig answers
 *   on the WasmEdge leg (default: options.host's plugin.getConfig(), else {}).
 * @param {boolean} [options.serveHostcalls] - WasmEdge leg: relay every
 *   hostcall to options.hostcallDispatch / options.host in this process
 *   (async operations such as http.request_batch included) instead of
 *   replaying staged answers.
 * @param {Object} [options.runtimeHost] - Runtime host for row/region ops.
 * @returns {Promise<Object>} Harness with invoke(), readManifest(), destroy().
 */
export async function loadModule(options = {}) {
  const signaturePolicy = resolveModuleSignaturePolicy(options);
  if (isBrowser) {
    return createBrowserModuleHarness(options);
  }
  const owned = { verifiedCopy: null };
  let harness;
  try {
    harness = await loadServerModule(options, signaturePolicy, owned);
  } catch (error) {
    await owned.verifiedCopy?.remove();
    throw error;
  }
  const verifiedCopy = owned.verifiedCopy;
  if (!verifiedCopy) {
    return harness;
  }
  // The verified copy lives as long as the harness that runs it.
  const destroy = typeof harness.destroy === "function" ? harness.destroy.bind(harness) : null;
  harness.verifiedArtifactPath = verifiedCopy.path;
  harness.destroy = async (...args) => {
    try {
      return destroy ? await destroy(...args) : undefined;
    } finally {
      await verifiedCopy.remove();
    }
  };
  return harness;
}

// The verified bytes, written to a new private temporary directory
// (owner-only), for the harness to read instead of the caller's path.
async function writeVerifiedArtifactCopy(bytes) {
  const [{ mkdtemp, writeFile, rm }, osModule, pathModule] = await Promise.all([
    import("node:fs/promises"),
    import("node:os"),
    import("node:path"),
  ]);
  const os = osModule.default ?? osModule;
  const path = pathModule.default ?? pathModule;
  const dir = await mkdtemp(path.join(os.tmpdir(), "sdm-verified-"));
  const filePath = path.join(dir, "module.wasm");
  try {
    await writeFile(filePath, bytes, { mode: 0o600, flag: "wx" });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    path: filePath,
    async remove() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function loadServerModule(options, signaturePolicy, owned) {
  const { createModuleHarness } = await import("../testing/moduleHarness.js");
  const source = options.wasmSource;
  if (typeof source !== "string") {
    throw new TypeError(
      "Server-side isomorphic loader expects a file path string for wasmSource.",
    );
  }

  const runtimeKind = options.runtimeKind ?? "wasmedge";

  // ONE READ of the artifact, serving every question this function asks of the
  // bytes: the signature, the runtime-target declaration, and the profile
  // inspection below. Each of those used to open the file for itself. The
  // plaintext buffer this function materialized is scrubbed the moment the
  // last of them is answered, matching the browser harness's
  // ownedArtifactBytes contract.
  const runtimeHostRequested =
    String(options.hostProfile ?? "").trim().toLowerCase() === "runtime-host" ||
    Array.isArray(options.modules) ||
    (typeof options.defaultModuleId === "string" &&
      options.defaultModuleId.trim().length > 0);
  // The profile inspection is the ONLY consumer here that needs a compiled
  // module. The runtime-host path does not take it, and it must not start
  // paying a V8 compile of the whole artifact on every load just because the
  // runtime-target gate arrived — the gate reads a custom section, which is a
  // byte-level question.
  const needsCompiledModule =
    runtimeKind === "wasmedge" &&
    !runtimeHostRequested;
  const needsBytes = Boolean(signaturePolicy) || runtimeKind === "wasmedge";
  let artifactBytes = null;
  let wasmModule = null;
  let embeddedManifest = null;
  // Under a signature policy every runtime runs the bytes that were VERIFIED:
  // they are written to a private temporary file and that file, never the
  // caller's path, is what the harness reads and launches. Reading the path
  // again after the check would let a file swapped in between run unverified.
  let launchSource = source;
  if (needsBytes) {
    const { readFile } = await import("node:fs/promises");
    artifactBytes = new Uint8Array(await readFile(source));
    let verifiedSignature = false;
    if (signaturePolicy) {
      const verification = await verifyModuleArtifact(artifactBytes, signaturePolicy);
      verifiedSignature =
        signaturePolicy.requireSignature === true && verification?.verified === true;
      owned.verifiedCopy = await writeVerifiedArtifactCopy(artifactBytes);
      launchSource = owned.verifiedCopy.path;
    }
    if (runtimeKind === "wasmedge") {
      // The declaration comes from the SIGNED code (readBoundManifestBytes),
      // never from the trailer's manifest entry, which the signature does not
      // cover; a trailer copy that differs from the code's is refused by name.
      // The code is run in this process to ask it ONLY when its signature
      // was verified under a policy that requires one; otherwise the manifest
      // exports are answered from the bytes alone or not at all.
      const manifestBytes = await readBoundManifestBytes(artifactBytes, {
        verifiedSignature,
      });
      embeddedManifest = null;
      if (manifestBytes) {
        try {
          embeddedManifest = decodePlgManifest(manifestBytes);
        } catch {
          // An undecodable manifest is not a declaration.
        }
      }
    }
    if (needsCompiledModule) {
      wasmModule = await WebAssembly.compile(toLoadableWasmBytes(artifactBytes));
    }
    zeroWasmBytes(artifactBytes);
    artifactBytes = null;
  }

  if (runtimeKind === "wasmedge") {
    // MIRROR OF THE BROWSER GATE. Enforcing the declaration on one leg only is
    // itself a divergence between the legs: a `["browser"]`-only artifact
    // handed to WasmEdge would run until it reached something WasmEdge does
    // not serve, while the reverse case is refused at the door. Both legs read
    // the same declaration and refuse the same way.
    assertArtifactRuntimeTarget({
      embeddedManifest,
      manifest: options.manifest,
      leg: "wasmedge",
    });
    if (needsCompiledModule) {
      const inspection = await inspectModule(wasmModule);
      const threaded = inspection.imports.some((entry) => entry.module === "wasi" && entry.name === "thread-spawn");
      const bridged = inspection.imports.some((entry) => entry.module === DEFAULT_HOSTCALL_IMPORT_MODULE);
      const useRunner = threaded || bridged;
      if (
        (inspection.profile === "standalone" || inspection.profile === "module-host-abi") &&
        (inspection.exports.includes("_start") || (useRunner && inspection.exports.includes("plugin_invoke_stream"))) &&
        (!options.wasmEdgeRunnerBinary || options.surface === "command" || useRunner)
      ) {
        return attachHostDispatch(
          await createWasmEdgeCommandHarness({ ...options, wasmSource: launchSource }),
          options.host ?? null,
        );
      }
    }

    return attachHostDispatch(
      await createModuleHarness({
        runtime: {
          kind: "wasmedge",
          wasmPath: launchSource,
        wasmEdgeBinary: options.wasmEdgeBinary,
        wasmEdgeRunnerBinary: options.wasmEdgeRunnerBinary,
        enableThreads: options.enableThreads,
        env: options.env,
        cwd: options.cwd,
        hostProfile: options.hostProfile,
        modules: options.modules,
        defaultModuleId: options.defaultModuleId,
          metadata: options.metadata,
        },
      }),
      options.host ?? null,
    );
  }

  return attachHostDispatch(
    await createModuleHarness({
      runtime: {
        kind: runtimeKind,
        command: options.command ?? runtimeKind,
        // Caller-given args are the caller's: the loader cannot know what
        // they read. The default runs the verified copy.
        args: options.args ?? [launchSource],
        env: options.env,
        cwd: options.cwd,
        hostProfile: options.hostProfile,
        modules: options.modules,
        defaultModuleId: options.defaultModuleId,
      },
    }),
    options.host ?? null,
  );
}
