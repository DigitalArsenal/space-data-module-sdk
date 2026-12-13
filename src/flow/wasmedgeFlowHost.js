/**
 * Native WasmEdge compiled-flow host (`space_data_module_runtime_*` ABI).
 *
 * Executes the exact same compiled SDN flow WASM artifacts (`linked-direct`,
 * `host`, and mixed `isomorphic` child nodes with SHA-256 + ML-DSA-65 + signed
 * parent `$PLG` / opaque `CONFIG` verification) natively on WasmEdge via the
 * C API bridge (`src/flow/native/wasmedge_flow_host.c`), matching the V8
 * `createFlowRuntimeHost` / `createIsomorphicFlowRuntimeHost` API surface and
 * enforcing byte-identical outputs and security invariants.
 *
 * Node-only module: never imported from browser-facing subpaths.
 */

import { accessSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { closeSync, readSync, writeSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rename, rm, unlink } from "node:fs/promises";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { SDS_MANIFEST_SECTION_NAME } from "../bundle/constants.js";
import { readBoundManifestBytes } from "../bundle/codeManifest.js";
import {
  resolveModuleSignaturePolicy,
  verifyModuleArtifact,
} from "../bundle/signing.js";
import {
  createHostSyncDispatcher,
  createHostcallBridge,
} from "../host/abi.js";
import { createNodeHost } from "../host/nodeHost.js";
import { assertArtifactRuntimeTarget } from "../host/runtimeTargetGate.js";
import {
  decodePluginInvokeResponse,
  encodePluginInvokeRequest,
} from "../invoke/codec.js";
import { DefaultManifestExports } from "../runtime/constants.js";
import { sha256Bytes } from "../utils/crypto.js";
import { bytesToHex } from "../utils/encoding.js";
import { decodeGuestText } from "../utils/guestText.js";
import {
  DEPENDENCY_DESCRIPTOR_FIELDS,
  DEPENDENCY_DESCRIPTOR_SIZE,
  DISPATCH_DESCRIPTOR_SIZE,
  EDGE_DESCRIPTOR_FIELDS,
  EDGE_DESCRIPTOR_SIZE,
  FLOW_INVALID_INDEX,
  FRAME_DESCRIPTOR_SIZE,
  INGRESS_STATE_SIZE,
  INVOCATION_DESCRIPTOR_FIELDS,
  INVOCATION_DESCRIPTOR_SIZE,
  MUTABILITY_NAMES,
  MutabilityCode,
  NODE_DISPATCH_DESCRIPTOR_FIELDS,
  NODE_STATE_SIZE,
  OWNERSHIP_NAMES,
  OwnershipCode,
  ROUTING_STATE_SIZE,
  WireFormatCode,
  assertDescriptorAbiGeneration,
  buildFrameTypeRef,
  canonicalConfigInput,
  childRequestFrame,
  configRequestFrame,
  decodeCanonicalPlg,
  exactArtifactBytes,
  flowManifestNodes,
  flowOutputFrame,
  isPowerOfTwo,
  normalizeMutability,
  normalizeNodeId,
  normalizeOwnership,
  normalizePluginId,
  normalizeWireFormat,
  readFrameDescriptorFromDataView,
  readU32FieldsFromDataView,
  stripPublicationTrailer,
  typeRefMatchesDescriptor,
  writeFrameDescriptorToDataView,
} from "./flowAbi.js";

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRIDGE_SOURCE_PATH = path.resolve(
  __dirname,
  "native",
  "wasmedge_flow_host.c",
);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Binary IPC protocol constants (must match src/flow/native/wasmedge_flow_host.c)
const OP_PING = 1;
const OP_LOAD_INSTANCE = 2;
const OP_UNLOAD_INSTANCE = 3;
const OP_HAS_EXPORT = 4;
const OP_CALL = 5;
const OP_MEM_READ = 6;
const OP_MEM_WRITE = 7;
const OP_MEM_SIZE = 8;
const OP_READ_CSTRING = 9;
const OP_READ_MANIFEST = 10;
const OP_DIRECT_INVOKE = 11;
const OP_SHUTDOWN = 12;
const OP_HOSTCALL_REPLY = 100;

const MSG_OK = 1;
const MSG_ERROR = 2;
const MSG_HOSTCALL = 3;

const LOAD_FLAG_LEGACY_HOST_COMPAT = 1 << 0;
const LOAD_FLAG_DIRECT_SURFACE = 1 << 1;
const LOAD_FLAG_RUN_RUNTIME_INIT = 1 << 2;
const LOAD_FLAG_LOG_OUTPUT = 1 << 3;

const ISOMORPHIC_CONFIG_OVERRIDE_CODE = "isomorphic_config_override";

const cachedBridgeBuilds = new Map();

function normalizePathOption(value) {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return path.resolve(value.trim());
}

function sharedLibraryCandidates() {
  if (process.platform === "darwin") {
    return ["libwasmedge.0.dylib", "libwasmedge.dylib"];
  }
  if (process.platform === "win32") {
    return ["wasmedge.dll"];
  }
  return ["libwasmedge.so.0", "libwasmedge.so"];
}

function findSharedLibraryInDir(libDir) {
  if (!libDir) return null;
  for (const filename of sharedLibraryCandidates()) {
    const candidate = path.join(libDir, filename);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveVersionFromHeaders(includeDir) {
  if (!includeDir) return null;
  const versionHeader = path.join(includeDir, "wasmedge", "version.h");
  if (!existsSync(versionHeader)) return null;
  try {
    const content = readFileSync(versionHeader, "utf8");
    const match = content.match(/#define\s+WASMEDGE_VERSION\s+"([^"]+)"/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function findExecutableOnPath(command, extraDirs = []) {
  const dirs = [
    ...extraDirs.filter(Boolean),
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean),
  ];
  for (const dir of dirs) {
    const candidate = path.join(dir, command);
    if (!existsSync(candidate)) continue;
    try {
      accessSync(candidate);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

function detectCompilerCommand() {
  if (process.platform === "darwin") {
    const probe = spawnSync("xcrun", ["--find", "clang"], {
      stdio: "ignore",
    });
    if (probe.status === 0) return "xcrun";
    return findExecutableOnPath("clang") ? "clang" : null;
  }
  const preferred = process.env.CC?.trim();
  if (preferred) {
    if (path.isAbsolute(preferred) && existsSync(preferred)) return preferred;
    if (findExecutableOnPath(preferred)) return preferred;
  }
  for (const candidate of ["cc", "clang", "gcc"]) {
    if (findExecutableOnPath(candidate)) return candidate;
  }
  return null;
}

/**
 * Inspect the local machine for a usable native WasmEdge C API installation
 * (headers, `libwasmedge`, and C compiler) for `createWasmEdgeFlowRuntimeHost`.
 */
export function detectWasmEdgeRuntime(options = {}) {
  const base = {
    available: false,
    platform: process.platform,
    arch: process.arch,
    version: null,
    wasmedgeDir: null,
    includeDir: null,
    libDir: null,
    sharedLibraryPath: null,
    cliPath: null,
    compilerCommand: null,
    reason: null,
  };

  if (process.platform === "win32") {
    return {
      ...base,
      reason:
        "Native WasmEdge flow host bridge currently requires a POSIX platform (macOS or Linux).",
    };
  }

  const explicitDir = normalizePathOption(
    options.wasmedgeDir ?? process.env.WASMEDGE_DIR,
  );
  const explicitInclude = normalizePathOption(
    options.wasmedgeIncludeDir ?? process.env.WASMEDGE_INCLUDE_DIR,
  );
  const explicitLib = normalizePathOption(
    options.wasmedgeLibDir ?? process.env.WASMEDGE_LIB_DIR,
  );

  const home = os.homedir();
  const candidates = [];
  if (explicitInclude || explicitLib) {
    candidates.push({
      dir: explicitDir ?? (explicitInclude ? path.resolve(explicitInclude, "..") : null),
      includeDir: explicitInclude ?? (explicitDir ? path.join(explicitDir, "include") : null),
      libDirs: [
        explicitLib,
        ...(explicitDir ? [path.join(explicitDir, "lib"), path.join(explicitDir, "lib64")] : []),
      ].filter(Boolean),
    });
  }
  if (explicitDir) {
    candidates.push({
      dir: explicitDir,
      includeDir: path.join(explicitDir, "include"),
      libDirs: [path.join(explicitDir, "lib"), path.join(explicitDir, "lib64")],
    });
  }
  candidates.push(
    {
      dir: path.join(home, ".wasmedge"),
      includeDir: path.join(home, ".wasmedge", "include"),
      libDirs: [
        path.join(home, ".wasmedge", "lib"),
        path.join(home, ".wasmedge", "lib64"),
      ],
    },
    {
      dir: "/opt/homebrew",
      includeDir: "/opt/homebrew/include",
      libDirs: ["/opt/homebrew/opt/wasmedge/lib", "/opt/homebrew/lib"],
    },
    {
      dir: "/usr/local",
      includeDir: "/usr/local/include",
      libDirs: ["/usr/local/lib", "/usr/local/lib64"],
    },
    {
      dir: "/opt/wasmedge",
      includeDir: "/opt/wasmedge/include",
      libDirs: ["/opt/wasmedge/lib", "/opt/wasmedge/lib64"],
    },
    {
      dir: "/usr",
      includeDir: "/usr/include",
      libDirs: [
        "/usr/lib",
        "/usr/lib64",
        "/usr/lib/x86_64-linux-gnu",
        "/usr/lib/aarch64-linux-gnu",
      ],
    },
  );

  let resolved = null;
  for (const candidate of candidates) {
    if (!candidate.includeDir) continue;
    const header = path.join(candidate.includeDir, "wasmedge", "wasmedge.h");
    const enumHeader = path.join(
      candidate.includeDir,
      "wasmedge",
      "enum_configure.h",
    );
    if (!existsSync(header) || !existsSync(enumHeader)) continue;
    for (const libDir of candidate.libDirs) {
      const sharedLibraryPath = findSharedLibraryInDir(libDir);
      if (!sharedLibraryPath) continue;
      resolved = {
        wasmedgeDir: candidate.dir,
        includeDir: candidate.includeDir,
        libDir,
        sharedLibraryPath,
      };
      break;
    }
    if (resolved) break;
  }

  const cliPath = findExecutableOnPath("wasmedge", [
    resolved?.wasmedgeDir ? path.join(resolved.wasmedgeDir, "bin") : null,
    path.join(home, ".wasmedge", "bin"),
  ]);
  const compilerCommand = detectCompilerCommand();

  if (!resolved) {
    return {
      ...base,
      cliPath,
      compilerCommand,
      reason:
        "WasmEdge C API headers and libwasmedge were not found. Install WasmEdge (e.g. ~/.wasmedge) or set WASMEDGE_DIR / WASMEDGE_INCLUDE_DIR / WASMEDGE_LIB_DIR.",
    };
  }

  const version = resolveVersionFromHeaders(resolved.includeDir);
  if (!compilerCommand) {
    return {
      ...base,
      ...resolved,
      version,
      cliPath,
      reason:
        "No C11 compiler (clang/cc/gcc) was found to build the native WasmEdge flow host bridge.",
    };
  }

  return {
    ...base,
    ...resolved,
    available: true,
    version,
    cliPath,
    compilerCommand,
    reason: null,
  };
}

/**
 * Returns true if the local machine has a usable native WasmEdge C API install.
 */
export function isWasmEdgeAvailable(options = {}) {
  return detectWasmEdgeRuntime(options).available;
}

function buildCompilerArgs({ compilerCommand, includeDir, libDir, outputPath }) {
  const common = [
    BRIDGE_SOURCE_PATH,
    "-std=c11",
    "-O2",
    "-pthread",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-Wno-unused-parameter",
    "-Wno-error=visibility",
    `-I${includeDir}`,
    `-L${libDir}`,
    "-lwasmedge",
    `-Wl,-rpath,${libDir}`,
    "-o",
    outputPath,
  ];
  if (process.platform === "darwin") {
    const darwinPrefix = compilerCommand === "xcrun" ? ["clang"] : [];
    return [...darwinPrefix, "-Wl,-headerpad_max_install_names", ...common];
  }
  return common;
}

/**
 * Build (or reuse cached) native WasmEdge flow host bridge binary.
 */
export async function resolveWasmEdgeFlowHostBridge(options = {}) {
  const explicit =
    options.bridgeBinary ?? process.env.SDM_WASMEDGE_FLOW_HOST_BINARY;
  if (explicit) {
    return path.resolve(String(explicit));
  }

  const detected = detectWasmEdgeRuntime(options);
  if (!detected.available) {
    throw new Error(detected.reason ?? "Native WasmEdge runtime is unavailable.");
  }

  const realSharedLib = realpathSync(detected.sharedLibraryPath);
  const libStat = statSync(realSharedLib);
  const sourceBytes = await readFile(BRIDGE_SOURCE_PATH);
  const versionHeaderPath = path.join(
    detected.includeDir,
    "wasmedge",
    "version.h",
  );
  const versionHeaderBytes = existsSync(versionHeaderPath)
    ? await readFile(versionHeaderPath)
    : Buffer.alloc(0);

  const digest = createHash("sha256")
    .update(sourceBytes)
    .update(versionHeaderBytes)
    .update(
      JSON.stringify([
        process.platform,
        process.arch,
        detected.compilerCommand,
        detected.includeDir,
        detected.libDir,
        realSharedLib,
        libStat.size,
        Math.trunc(libStat.mtimeMs),
      ]),
    )
    .digest("hex");

  if (!cachedBridgeBuilds.has(digest)) {
    const buildPromise = (async () => {
      const cacheDir = path.join(os.tmpdir(), "sdm-wasmedge-flow-hosts");
      await mkdir(cacheDir, { recursive: true, mode: 0o700 });
      const outputPath = path.join(
        cacheDir,
        `wasmedge-flow-host-${digest.slice(0, 24)}`,
      );
      if (!existsSync(outputPath)) {
        const staging = `${outputPath}.${process.pid}.${Math.random().toString(16).slice(2, 10)}`;
        try {
          const compilerArgs = buildCompilerArgs({
            compilerCommand: detected.compilerCommand,
            includeDir: detected.includeDir,
            libDir: detected.libDir,
            outputPath: staging,
          });
          await execFileAsync(detected.compilerCommand, compilerArgs);
          if (process.platform === "darwin") {
            await execFileAsync("install_name_tool", [
              "-change",
              "@rpath/libwasmedge.0.dylib",
              realSharedLib,
              staging,
            ]);
          }
          await rename(staging, outputPath);
        } finally {
          await rm(staging, { force: true });
        }
      }
      await execFileAsync(outputPath, ["--version"]);
      return outputPath;
    })();
    cachedBridgeBuilds.set(digest, buildPromise);
    buildPromise.catch(() => cachedBridgeBuilds.delete(digest));
  }
  return cachedBridgeBuilds.get(digest);
}

// ---------------------------------------------------------------------------
// Binary IPC framing helpers (strictly little-endian, zero JSON)
// ---------------------------------------------------------------------------

function writeExactFdSync(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset);
    if (written <= 0) {
      throw new Error("WasmEdge native bridge request pipe closed unexpectedly.");
    }
    offset += written;
  }
}

function readExactFdSync(fd, length) {
  const out = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const got = readSync(fd, out, offset, length - offset, null);
    if (got <= 0) {
      throw new Error("WasmEdge native bridge response pipe closed unexpectedly.");
    }
    offset += got;
  }
  return out;
}

function concatChunks(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function u32Buf(value) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(value >>> 0, 0);
  return b;
}

function i32Buf(value) {
  const b = Buffer.allocUnsafe(4);
  b.writeInt32LE(value | 0, 0);
  return b;
}

function encodeStringList(strings) {
  const chunks = [u32Buf(strings.length)];
  for (const str of strings) {
    const bytes = textEncoder.encode(String(str));
    chunks.push(u32Buf(bytes.length), bytes);
  }
  return concatChunks(chunks);
}

function normalizeEnvEntries(env) {
  if (!env || typeof env !== "object") return [];
  return Object.entries(env).map(([key, value]) => `${key}=${String(value ?? "")}`);
}

function createHostcallExecutor(options = {}) {
  let scratchBuffer = new ArrayBuffer(0);
  const dispatch =
    typeof options.hostcallDispatch === "function"
      ? options.hostcallDispatch
      : options.host
        ? createHostSyncDispatcher(options.host)
        : null;
  if (!dispatch) return null;
  const bridge = createHostcallBridge({
    dispatch,
    getMemory: () => ({ buffer: scratchBuffer }),
  });
  return (opBytes, payloadBytes) => {
    const total = opBytes.length + payloadBytes.length;
    scratchBuffer = new ArrayBuffer(total);
    const view = new Uint8Array(scratchBuffer);
    view.set(opBytes, 0);
    view.set(payloadBytes, opBytes.length);
    const status = bridge.imports.space_data_module_host.call(
      0,
      opBytes.length,
      opBytes.length,
      payloadBytes.length,
    );
    return {
      statusCode: status | 0,
      responseBytes: bridge.getLastResponseBytes(),
    };
  };
}

function createDefaultFailClosedHostcallExecutor() {
  const fallbackHost = createNodeHost();
  return createHostcallExecutor({ host: fallbackHost });
}

class WasmEdgeBridgeSession {
  constructor({ child, reqHandle, resHandle, wasmedgeVersion, stderrChunks }) {
    this.child = child;
    this.reqHandle = reqHandle;
    this.resHandle = resHandle;
    this.wasmedgeVersion = wasmedgeVersion;
    this.stderrChunks = stderrChunks;
    this.destroyed = false;
    this.hostcallHandlers = new Map();
    this.defaultHostcallHandler = null;
    this._onProcessExit = () => {
      this._forceCleanup();
    };
    process.once("exit", this._onProcessExit);
  }

  static async start(bridgeBinary, { logOutput = false } = {}) {
    const ipcDir = await mkdtemp(path.join(os.tmpdir(), "sdm-we-flow-ipc-"));
    const reqPath = path.join(ipcDir, "req.fifo");
    const resPath = path.join(ipcDir, "res.fifo");
    const child = spawn(bridgeBinary, ["--ipc-dir", ipcDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderrChunks = [];
    child.stderr.on("data", (chunk) => {
      if (logOutput) process.stderr.write(chunk);
      if (stderrChunks.length < 32) {
        stderrChunks.push(chunk.toString("utf8"));
      }
    });

    const formatStderr = () => {
      const text = stderrChunks.join("").trim();
      return text ? ` (bridge stderr: ${text})` : "";
    };

    let reqHandle = null;
    let resHandle = null;
    try {
      const readyVersion = await new Promise((resolve, reject) => {
        let stdoutBuf = "";
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(
            new Error(
              `Timed out waiting for native WasmEdge flow host bridge startup${formatStderr()}`,
            ),
          );
        }, 10_000);
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.stdout.off("data", onData);
          child.off("exit", onExit);
          child.off("error", onError);
          fn(value);
        };
        const onData = (chunk) => {
          stdoutBuf += chunk.toString("utf8");
          const nl = stdoutBuf.indexOf("\n");
          if (nl < 0) return;
          const line = stdoutBuf.slice(0, nl).trim();
          if (line.startsWith("READY ")) {
            finish(resolve, line.slice("READY ".length).trim());
          } else {
            finish(
              reject,
              new Error(
                `Unexpected WasmEdge bridge startup banner "${line}"${formatStderr()}`,
              ),
            );
          }
        };
        const onExit = (code, signal) => {
          finish(
            reject,
            new Error(
              `Native WasmEdge flow host bridge exited early (code=${code}, signal=${signal})${formatStderr()}`,
            ),
          );
        };
        const onError = (error) => {
          finish(reject, error);
        };
        child.stdout.on("data", onData);
        child.once("exit", onExit);
        child.once("error", onError);
      });

      // Keep draining stdout if guest modules print anything to WASI stdout.
      child.stdout.on("data", (chunk) => {
        if (logOutput) process.stdout.write(chunk);
      });

      const earlyExit = new Promise((_, reject) => {
        child.once("exit", (code, signal) => {
          reject(
            new Error(
              `Native WasmEdge flow host bridge exited during FIFO handshake (code=${code}, signal=${signal})${formatStderr()}`,
            ),
          );
        });
      });

      // Open order matches C bridge: req.fifo first, then res.fifo.
      reqHandle = await Promise.race([open(reqPath, "w"), earlyExit]);
      resHandle = await Promise.race([open(resPath, "r"), earlyExit]);

      const session = new WasmEdgeBridgeSession({
        child,
        reqHandle,
        resHandle,
        wasmedgeVersion: readyVersion,
        stderrChunks,
      });

      const pongBytes = session.rpc(OP_PING, Buffer.alloc(0));
      session.wasmedgeVersion = textDecoder.decode(pongBytes) || readyVersion;

      // Unlink FIFOs immediately after handshake; open fds stay valid on POSIX.
      await unlink(reqPath).catch(() => {});
      await unlink(resPath).catch(() => {});
      await rm(ipcDir, { recursive: true, force: true }).catch(() => {});

      return session;
    } catch (error) {
      if (reqHandle) await reqHandle.close().catch(() => {});
      if (resHandle) await resHandle.close().catch(() => {});
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
      await rm(ipcDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  setHostcallHandler(instanceId, executor) {
    if (executor) {
      this.hostcallHandlers.set(instanceId, executor);
    } else {
      this.hostcallHandlers.delete(instanceId);
    }
  }

  _assertAlive() {
    if (this.destroyed) {
      throw new Error("WasmEdge flow runtime host has been destroyed.");
    }
  }

  rpc(opcode, payload) {
    this._assertAlive();
    const reqFd = this.reqHandle.fd;
    const resFd = this.resHandle.fd;
    const payloadBuf =
      payload instanceof Buffer
        ? payload
        : payload instanceof Uint8Array
          ? Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)
          : Buffer.alloc(0);

    const header = Buffer.allocUnsafe(8);
    header.writeUInt32LE(opcode >>> 0, 0);
    header.writeUInt32LE(payloadBuf.length >>> 0, 4);
    try {
      writeExactFdSync(reqFd, header);
      if (payloadBuf.length > 0) writeExactFdSync(reqFd, payloadBuf);

      for (;;) {
        const resHeader = readExactFdSync(resFd, 8);
        const msgType = resHeader.readUInt32LE(0);
        const msgLen = resHeader.readUInt32LE(4);
        const msgPayload =
          msgLen > 0 ? readExactFdSync(resFd, msgLen) : Buffer.alloc(0);

        if (msgType === MSG_HOSTCALL) {
          if (msgLen < 12) {
            throw new Error("Malformed MSG_HOSTCALL frame from WasmEdge bridge.");
          }
          const instanceId = msgPayload.readUInt32LE(0);
          const opLen = msgPayload.readUInt32LE(4);
          const dataLen = msgPayload.readUInt32LE(8);
          const opBytes = msgPayload.subarray(12, 12 + opLen);
          const dataBytes = msgPayload.subarray(12 + opLen, 12 + opLen + dataLen);

          let executor = this.hostcallHandlers.get(instanceId);
          if (!executor) {
            this.defaultHostcallHandler ??= createDefaultFailClosedHostcallExecutor();
            executor = this.defaultHostcallHandler;
          }
          const { statusCode, responseBytes } = executor(opBytes, dataBytes);
          const replyHeader = Buffer.allocUnsafe(16);
          replyHeader.writeUInt32LE(OP_HOSTCALL_REPLY, 0);
          replyHeader.writeUInt32LE((8 + responseBytes.length) >>> 0, 4);
          replyHeader.writeInt32LE(statusCode | 0, 8);
          replyHeader.writeUInt32LE(responseBytes.length >>> 0, 12);
          writeExactFdSync(reqFd, replyHeader);
          if (responseBytes.length > 0) {
            writeExactFdSync(reqFd, responseBytes);
          }
          continue;
        }

        if (msgType === MSG_OK) {
          return new Uint8Array(
            msgPayload.buffer,
            msgPayload.byteOffset,
            msgPayload.byteLength,
          );
        }
        if (msgType === MSG_ERROR) {
          throw new Error(textDecoder.decode(msgPayload));
        }
        throw new Error(
          `Unexpected WasmEdge bridge message type ${msgType}.`,
        );
      }
    } catch (error) {
      const stderrText = this.stderrChunks.join("").trim();
      if (
        stderrText &&
        !String(error?.message ?? "").includes(stderrText)
      ) {
        error.message = `${error.message} (bridge stderr: ${stderrText})`;
      }
      throw error;
    }
  }

  loadInstance(wasmBytes, {
    args = [],
    env = {},
    legacyHostImportCompat = false,
    directSurface = false,
    runRuntimeInit = false,
    logOutput = false,
  } = {}) {
    let flags = 0;
    if (legacyHostImportCompat) flags |= LOAD_FLAG_LEGACY_HOST_COMPAT;
    if (directSurface) flags |= LOAD_FLAG_DIRECT_SURFACE;
    if (runRuntimeInit) flags |= LOAD_FLAG_RUN_RUNTIME_INIT;
    if (logOutput) flags |= LOAD_FLAG_LOG_OUTPUT;

    const payload = concatChunks([
      u32Buf(flags),
      encodeStringList(args),
      encodeStringList(normalizeEnvEntries(env)),
      u32Buf(wasmBytes.length),
      wasmBytes,
    ]);
    const res = this.rpc(OP_LOAD_INSTANCE, payload);
    const dv = new DataView(res.buffer, res.byteOffset, res.byteLength);
    return {
      instanceId: dv.getUint32(0, true),
      memoryByteLength: Number(dv.getBigUint64(4, true)),
    };
  }

  unloadInstance(instanceId) {
    this.hostcallHandlers.delete(instanceId);
    if (this.destroyed) return;
    this.rpc(OP_UNLOAD_INSTANCE, u32Buf(instanceId));
  }

  hasExport(instanceId, name) {
    const nameBytes = textEncoder.encode(name);
    const res = this.rpc(
      OP_HAS_EXPORT,
      concatChunks([u32Buf(instanceId), u32Buf(nameBytes.length), nameBytes]),
    );
    return res.length > 0 && res[0] !== 0;
  }

  call(instanceId, name, ...args) {
    const nameBytes = textEncoder.encode(name);
    const chunks = [
      u32Buf(instanceId),
      u32Buf(nameBytes.length),
      nameBytes,
      u32Buf(args.length),
    ];
    for (const arg of args) chunks.push(i32Buf(arg));
    const res = this.rpc(OP_CALL, concatChunks(chunks));
    const dv = new DataView(res.buffer, res.byteOffset, res.byteLength);
    const retCount = dv.getUint32(0, true);
    if (retCount === 0) return undefined;
    const kind = dv.getUint8(4);
    if (kind === 1) return dv.getBigInt64(5, true);
    return dv.getInt32(5, true);
  }

  readMemory(instanceId, ptr, length) {
    if (length === 0) return new Uint8Array(0);
    return this.rpc(
      OP_MEM_READ,
      concatChunks([u32Buf(instanceId), u32Buf(ptr), u32Buf(length)]),
    ).slice();
  }

  writeMemory(instanceId, ptr, bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (data.length === 0) return;
    this.rpc(
      OP_MEM_WRITE,
      concatChunks([u32Buf(instanceId), u32Buf(ptr), u32Buf(data.length), data]),
    );
  }

  getMemoryByteLength(instanceId) {
    const res = this.rpc(OP_MEM_SIZE, u32Buf(instanceId));
    const dv = new DataView(res.buffer, res.byteOffset, res.byteLength);
    return Number(dv.getBigUint64(0, true));
  }

  readCString(instanceId, ptr, maxLength = 1024) {
    if (!ptr) return "";
    const bytes = this.rpc(
      OP_READ_CSTRING,
      concatChunks([u32Buf(instanceId), u32Buf(ptr), u32Buf(maxLength)]),
    );
    return decodeGuestText(bytes);
  }

  readManifest(instanceId, bytesSymbol, sizeSymbol) {
    const b = textEncoder.encode(bytesSymbol);
    const s = textEncoder.encode(sizeSymbol);
    const res = this.rpc(
      OP_READ_MANIFEST,
      concatChunks([
        u32Buf(instanceId),
        u32Buf(b.length),
        b,
        u32Buf(s.length),
        s,
      ]),
    );
    return res.length > 0 ? res.slice() : null;
  }

  directInvoke(instanceId, requestBytes) {
    const bytes =
      requestBytes instanceof Uint8Array
        ? requestBytes
        : new Uint8Array(requestBytes);
    return this.rpc(
      OP_DIRECT_INVOKE,
      concatChunks([u32Buf(instanceId), u32Buf(bytes.length), bytes]),
    ).slice();
  }

  _forceCleanup() {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      if (this.reqHandle?.fd >= 0) closeSync(this.reqHandle.fd);
    } catch {
      // ignore
    }
    try {
      if (this.resHandle?.fd >= 0) closeSync(this.resHandle.fd);
    } catch {
      // ignore
    }
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      try {
        this.child.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.child.unref?.();
    }
  }

  destroy() {
    if (this.destroyed) return;
    process.off("exit", this._onProcessExit);
    let cleanShutdown = false;
    try {
      this.rpc(OP_SHUTDOWN, Buffer.alloc(0));
      cleanShutdown = true;
    } catch {
      // bridge may already have exited
    }
    this.destroyed = true;
    try {
      this.reqHandle?.close?.().catch(() => {});
    } catch {
      // ignore
    }
    try {
      this.resHandle?.close?.().catch(() => {});
    } catch {
      // ignore
    }
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      if (!cleanShutdown) {
        try {
          this.child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
      this.child.unref?.();
    }
    this.hostcallHandlers.clear();
  }
}

// ---------------------------------------------------------------------------
// Signature policy + drain argument normalization
// ---------------------------------------------------------------------------

function resolveSignaturePolicy(opts = {}) {
  if (opts.verifySignature === false) return null;
  if (
    opts.verifySignature === undefined &&
    (opts.trustedPublicKeys !== undefined || opts.requireSignature !== undefined)
  ) {
    return resolveModuleSignaturePolicy({
      verifySignature: {
        trustedPublicKeys: opts.trustedPublicKeys,
        requireSignature: opts.requireSignature,
      },
    });
  }
  return resolveModuleSignaturePolicy(opts);
}

function normalizeDrainArgs(firstArg, secondArg) {
  if (secondArg !== undefined) {
    return {
      customHandlers: firstArg ?? {},
      drainOptions: secondArg ?? {},
    };
  }
  if (!firstArg || typeof firstArg !== "object") {
    return { customHandlers: {}, drainOptions: {} };
  }
  // Distinguish isomorphicFlowHost-style `drain({ handlers, maxIterations, frameBudget })`
  // from flowRuntimeHost-style `drain({ "plugin:method": fn })`.
  const hasOptionKeys =
    (typeof firstArg.handlers === "object" && firstArg.handlers !== null) ||
    typeof firstArg.maxIterations === "number" ||
    typeof firstArg.frameBudget === "number";
  const hasFunctionValues = Object.values(firstArg).some(
    (value) => typeof value === "function",
  );
  if (hasOptionKeys && !hasFunctionValues) {
    return {
      customHandlers: firstArg.handlers ?? {},
      drainOptions: {
        maxIterations: firstArg.maxIterations,
        frameBudget: firstArg.frameBudget,
      },
    };
  }
  return {
    customHandlers: firstArg,
    drainOptions: {},
  };
}

// ---------------------------------------------------------------------------
// Public native WasmEdge flow runtime host factory
// ---------------------------------------------------------------------------

/**
 * Instantiate a compiled SDN flow WASM artifact natively in WasmEdge (plus
 * one isolated, hash- and signature-verified WasmEdge child instance per
 * `isomorphic` node).
 */
export async function createWasmEdgeFlowRuntimeHost(options = {}) {
  if (options.wasmModule !== undefined && options.wasmModule !== null) {
    throw new TypeError(
      "WasmEdge flow hosting rejects a precompiled WebAssembly.Module because it executes exact artifact bytes natively in WasmEdge and verifies the signed parent PLG.",
    );
  }

  const parentArtifactBytes = exactArtifactBytes(
    options.wasmSource ?? options.wasmBytes,
  );
  const parentSignaturePolicy = resolveSignaturePolicy(options);
  if (parentSignaturePolicy) {
    await verifyModuleArtifact(parentArtifactBytes, parentSignaturePolicy);
  }

  const bridgeBinary = await resolveWasmEdgeFlowHostBridge(options);
  const bridge = await WasmEdgeBridgeSession.start(bridgeBinary, {
    logOutput: options.logOutput === true,
  });

  try {
    const loadableParentBytes = stripPublicationTrailer(parentArtifactBytes);
    const parentLoaded = bridge.loadInstance(loadableParentBytes, {
      args: options.args ?? ["flow-runtime"],
      env: options.env ?? {},
      legacyHostImportCompat: options.legacyHostImportCompat === true,
      directSurface: true,
      runRuntimeInit: true,
      logOutput: options.logOutput === true,
    });
    const parentId = parentLoaded.instanceId;

    const parentHostcall = createHostcallExecutor({
      host: options.host,
      hostcallDispatch: options.hostcallDispatch,
    });
    if (parentHostcall) {
      bridge.setHostcallHandler(parentId, parentHostcall);
    }

    if (!bridge.hasExport(parentId, "malloc")) {
      throw new Error(
        "Flow artifact must export malloc for host-side frame allocation.",
      );
    }
    if (!bridge.hasExport(parentId, "free")) {
      throw new Error(
        "Flow artifact must export free for host-side frame lifetime management.",
      );
    }

    const callParent = (name, ...args) => {
      const symbol = `space_data_module_runtime_${name}`;
      return bridge.call(parentId, symbol, ...args);
    };
    const malloc = (size) => bridge.call(parentId, "malloc", size) >>> 0;
    const free = (ptr) => {
      bridge.call(parentId, "free", ptr);
    };
    const readCString = (ptr, maxLength = 1024) =>
      bridge.readCString(parentId, ptr, maxLength);
    const readMemory = (ptr, length) => bridge.readMemory(parentId, ptr, length);
    const writeMemory = (ptr, bytes) => bridge.writeMemory(parentId, ptr, bytes);
    const getMemoryByteLength = () => bridge.getMemoryByteLength(parentId);

    const readParentManifestRaw = () => {
      const pluginManifest = bridge.readManifest(
        parentId,
        DefaultManifestExports.pluginBytesSymbol,
        DefaultManifestExports.pluginSizeSymbol,
      );
      if (pluginManifest && pluginManifest.length > 0) return pluginManifest;
      const flowManifest = bridge.readManifest(
        parentId,
        "flow_get_manifest_flatbuffer",
        "flow_get_manifest_flatbuffer_size",
      );
      if (flowManifest && flowManifest.length > 0) return flowManifest;
      return null;
    };

    const boundParentManifestBytes = await readBoundManifestBytes(
      parentArtifactBytes,
      { readManifest: readParentManifestRaw },
    );
    const decodedParentManifest = boundParentManifestBytes
      ? decodeCanonicalPlg(boundParentManifestBytes, "Signed flow manifest")
      : null;

    const descriptorAbiGeneration = bridge.hasExport(
      parentId,
      "space_data_module_runtime_get_descriptor_abi_generation",
    )
      ? (callParent("get_descriptor_abi_generation") >>> 0) || 1
      : 1;
    const hasDrainLinked = bridge.hasExport(
      parentId,
      "space_data_module_runtime_drain_linked",
    );
    const resetExportName = bridge.hasExport(
      parentId,
      "space_data_module_runtime_reset_state",
    )
      ? "reset_state"
      : "reset";

    const nodeCount = callParent("get_node_descriptor_count") >>> 0;
    const typeDescriptorCount = callParent("get_edge_descriptor_count") >>> 0;
    const edgeCount = callParent("get_route_edge_descriptor_count") >>> 0;
    const triggerCount = callParent("get_trigger_descriptor_count") >>> 0;
    const dependencyCount = callParent("get_dependency_descriptor_count") >>> 0;

    // Cache immutable compile-time descriptor tables once at load.
    const dispatchDescriptors = [];
    if (nodeCount > 0) {
      const base = callParent("get_node_dispatch_descriptors") >>> 0;
      if (!base) throw new Error("no dispatch descriptors");
      const raw = readMemory(base, nodeCount * DISPATCH_DESCRIPTOR_SIZE);
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let index = 0; index < nodeCount; index += 1) {
        const d = readU32FieldsFromDataView(
          dv,
          index * DISPATCH_DESCRIPTOR_SIZE,
          NODE_DISPATCH_DESCRIPTOR_FIELDS,
        );
        dispatchDescriptors.push({
          ...d,
          nodeId: readCString(d.nodeIdPtr),
          dependencyId: readCString(d.dependencyIdPtr),
          pluginId: readCString(d.pluginIdPtr),
          methodId: readCString(d.methodIdPtr),
          dispatchModel: readCString(d.dispatchModelPtr),
        });
      }
    }

    const dependencyDescriptors = [];
    if (dependencyCount > 0) {
      const base = callParent("get_dependency_descriptors") >>> 0;
      if (!base) throw new Error("no dependency descriptors");
      const raw = readMemory(base, dependencyCount * DEPENDENCY_DESCRIPTOR_SIZE);
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let index = 0; index < dependencyCount; index += 1) {
        const d = readU32FieldsFromDataView(
          dv,
          index * DEPENDENCY_DESCRIPTOR_SIZE,
          DEPENDENCY_DESCRIPTOR_FIELDS,
        );
        dependencyDescriptors.push({
          ...d,
          dependencyId: readCString(d.dependencyIdPtr),
          pluginId: readCString(d.pluginIdPtr),
          version: readCString(d.versionPtr),
          sha256: readCString(d.sha256Ptr) || null,
          signature: readCString(d.signaturePtr) || null,
          signerPublicKey: readCString(d.signerPublicKeyPtr) || null,
        });
      }
    }

    const edgeDescriptors = [];
    if (typeDescriptorCount > 0 && descriptorAbiGeneration === 2) {
      const base = callParent("get_edge_descriptors") >>> 0;
      if (!base) throw new Error("no edge descriptors");
      const raw = readMemory(base, typeDescriptorCount * EDGE_DESCRIPTOR_SIZE);
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let index = 0; index < typeDescriptorCount; index += 1) {
        const d = readU32FieldsFromDataView(
          dv,
          index * EDGE_DESCRIPTOR_SIZE,
          EDGE_DESCRIPTOR_FIELDS,
        );
        edgeDescriptors.push({
          ...d,
          fromPort: readCString(d.fromPortPtr),
          toPort: readCString(d.toPortPtr),
          schemaName: readCString(d.schemaNamePtr),
          fileIdentifier: readCString(d.fileIdentifierPtr),
          schemaVersion: readCString(d.schemaVersionPtr) || null,
          schemaHash:
            d.schemaHashPtr && d.schemaHashSize
              ? readMemory(d.schemaHashPtr, d.schemaHashSize)
              : new Uint8Array(),
          rootTypeName: readCString(d.rootTypeNamePtr),
        });
      }
    }

    const hasIsomorphicNodes = dispatchDescriptors.some(
      (node) => node.dispatchModel === "isomorphic",
    );

    // Enforce the native WasmEdge runtime-target gate (unconditional when
    // mounting isomorphic children; explicit `runtimeTarget: null` opt-out
    // only for non-isomorphic flows).
    const declaredLeg = hasIsomorphicNodes
      ? "wasmedge"
      : options.runtimeTarget === undefined
        ? "wasmedge"
        : options.runtimeTarget;
    if (declaredLeg) {
      assertArtifactRuntimeTarget({
        embeddedManifest: decodedParentManifest,
        manifest: options.manifest,
        leg: String(declaredLeg).trim().toLowerCase(),
        what: "composed flow artifact",
      });
    }

    // Bind and verify isomorphic child artifacts + instantiate isolated
    // per-node WasmEdge instances.
    const childRecords = new Map();
    const isomorphicHandlers = {};
    const reservedHandlerKeys = new Set();

    if (hasIsomorphicNodes || (options.children?.length ?? 0) > 0) {
      if (!decodedParentManifest) {
        throw new Error(
          `Isomorphic flow artifact carries no PLG manifest in its signed code (no ${SDS_MANIFEST_SECTION_NAME} section, no manifest export).`,
        );
      }
      const manifestNodes = flowManifestNodes(decodedParentManifest);
      const declaredDeps = new Map();
      for (const descriptor of dependencyDescriptors) {
        if (declaredDeps.has(descriptor.pluginId)) {
          throw new Error(
            `Flow declares duplicate dependency "${descriptor.pluginId}".`,
          );
        }
        declaredDeps.set(descriptor.pluginId, descriptor);
      }

      const verifiedChildArtifacts = new Map();
      for (const child of options.children ?? []) {
        const pluginId = normalizePluginId(child?.pluginId);
        if (verifiedChildArtifacts.has(pluginId)) {
          throw new Error(
            `Isomorphic child "${pluginId}" is supplied more than once.`,
          );
        }
        const descriptor = declaredDeps.get(pluginId);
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
        const childSigPolicy =
          child.verifySignature === false
            ? null
            : (resolveSignaturePolicy(child) ?? parentSignaturePolicy);
        if (childSigPolicy) {
          await verifyModuleArtifact(artifactBytes, childSigPolicy);
        }
        verifiedChildArtifacts.set(pluginId, {
          child,
          pluginId,
          sha256,
          descriptor,
          artifactBytes,
          loadableBytes: stripPublicationTrailer(artifactBytes),
        });
      }

      for (const node of dispatchDescriptors) {
        if (node.dispatchModel !== "isomorphic") continue;
        const nodeId = normalizeNodeId(node.nodeId);
        const artifact = verifiedChildArtifacts.get(node.pluginId);
        if (!artifact) {
          throw new Error(
            `Flow is missing exact isomorphic child artifact "${node.pluginId}" for node "${node.nodeId}".`,
          );
        }
        if (childRecords.has(nodeId)) {
          throw new Error(
            `Flow declares duplicate isomorphic node "${nodeId}".`,
          );
        }
        const signedNode = manifestNodes.get(nodeId);
        if (!signedNode || signedNode.pluginId !== node.pluginId) {
          throw new Error(
            `Runtime node "${nodeId}" does not match the signed parent PLG node declaration.`,
          );
        }

        const { child, artifactBytes, loadableBytes, descriptor, pluginId, sha256 } =
          artifact;
        const surface = child.surface ?? "direct";
        if (surface !== "direct") {
          throw new Error(
            `WasmEdge isomorphic child "${nodeId}" requires surface "direct" (got "${surface}").`,
          );
        }

        const childLoaded = bridge.loadInstance(loadableBytes, {
          args: child.args ?? [pluginId],
          env: child.env ?? {},
          directSurface: true,
          runRuntimeInit: false,
          logOutput: child.logOutput === true || options.logOutput === true,
        });
        const childId = childLoaded.instanceId;

        const childHostcall = createHostcallExecutor({
          host: child.host,
          hostcallDispatch: child.hostcallDispatch,
        });
        if (childHostcall) {
          bridge.setHostcallHandler(childId, childHostcall);
        }

        const readChildManifest = () =>
          bridge.readManifest(
            childId,
            DefaultManifestExports.pluginBytesSymbol,
            DefaultManifestExports.pluginSizeSymbol,
          );
        const boundChildManifestBytes = await readBoundManifestBytes(
          artifactBytes,
          { readManifest: readChildManifest },
        );
        const decodedChildManifest = boundChildManifestBytes
          ? decodeCanonicalPlg(
              boundChildManifestBytes,
              `Isomorphic node "${nodeId}" child manifest`,
            )
          : null;

        assertArtifactRuntimeTarget({
          embeddedManifest: decodedChildManifest,
          manifest: child.manifest,
          leg: "wasmedge",
          what: "module",
        });

        const config = signedNode.config.slice();
        let configInput = null;
        if (config.length > 0) {
          if (!decodedChildManifest) {
            throw new Error(
              `Isomorphic node "${nodeId}" has signed CONFIG bytes, but its child artifact exposes no PLG manifest.`,
            );
          }
          configInput = canonicalConfigInput(
            decodedChildManifest,
            node.methodId,
            nodeId,
          );
        }

        const childHarness = {
          runtime: {
            kind: "wasmedge",
            surface: "direct",
            wasmedgeVersion: bridge.wasmedgeVersion,
          },
          instanceId: childId,
          readManifest: readChildManifest,
          async invokeRaw(requestBytes) {
            return bridge.directInvoke(childId, requestBytes);
          },
          async invoke(request) {
            const requestBytes = encodePluginInvokeRequest(request);
            const responseBytes = bridge.directInvoke(childId, requestBytes);
            return decodePluginInvokeResponse(responseBytes);
          },
          destroy() {
            bridge.unloadInstance(childId);
          },
        };

        childRecords.set(nodeId, {
          nodeId,
          pluginId,
          sha256,
          descriptor,
          config: config.slice(),
          configInputPortId: configInput?.portId ?? null,
          harness: childHarness,
        });

        isomorphicHandlers[nodeId] = async ({ methodId, frames }) => {
          if (
            configInput &&
            frames.some((frame) => frame?.portId === configInput.portId)
          ) {
            const err = new Error(
              `Isomorphic node "${nodeId}" invocation cannot override its signed CONFIG input.`,
            );
            err.code = ISOMORPHIC_CONFIG_OVERRIDE_CODE;
            throw err;
          }
          const inputs = frames.map(childRequestFrame);
          if (configInput) {
            inputs.unshift(configRequestFrame(configInput, config));
          }
          const response = await childHarness.invoke({ methodId, inputs });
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
        reservedHandlerKeys.add(nodeId);
        if (descriptor.dependencyId) {
          reservedHandlerKeys.add(descriptor.dependencyId);
        }
      }
    }

    // Transient allocation helpers inside parent's WasmEdge linear memory.
    function allocTracked(size, allocations, description) {
      const ptr = malloc(size);
      if (!ptr) {
        throw new Error(`${description} malloc(${size}) failed in flow artifact`);
      }
      allocations.push(ptr);
      return ptr;
    }

    function releaseAllocations(allocations) {
      for (let index = allocations.length - 1; index >= 0; index -= 1) {
        free(allocations[index]);
      }
      allocations.length = 0;
    }

    function allocAlignedBytes(bytes, alignment = 1, allocations = []) {
      if (!isPowerOfTwo(alignment)) {
        throw new RangeError(
          `Frame alignment ${alignment} must be a positive power of two.`,
        );
      }
      if (bytes.length === 0) return 0;
      const rawPtr = allocTracked(
        bytes.length + alignment - 1,
        allocations,
        "aligned frame payload",
      );
      const ptr = Math.ceil(rawPtr / alignment) * alignment;
      writeMemory(ptr, bytes);
      return ptr;
    }

    function allocCString(text, allocations = []) {
      const encoded = textEncoder.encode(String(text ?? ""));
      const buf = new Uint8Array(encoded.length + 1);
      buf.set(encoded, 0);
      buf[encoded.length] = 0;
      const ptr = allocTracked(buf.length, allocations, "frame port string");
      writeMemory(ptr, buf);
      return ptr;
    }

    let nextExternalFrameId = 1n;

    const host = {
      runtime: "wasmedge",
      wasmedgeVersion: bridge.wasmedgeVersion,
      descriptorAbiGeneration,
      nodeCount,
      typeDescriptorCount,
      edgeCount,
      triggerCount,
      dependencyCount,
      children: childRecords,

      readManifest() {
        return boundParentManifestBytes
          ? boundParentManifestBytes.slice()
          : readParentManifestRaw();
      },

      readCString,
      readMemory,
      writeMemory,
      getMemoryByteLength,

      resetState() {
        callParent(resetExportName);
      },

      reset() {
        callParent(resetExportName);
      },

      getNodeDispatchDescriptor(index) {
        if (!Number.isInteger(index) || index < 0 || index >= nodeCount) {
          throw new RangeError(
            `node dispatch descriptor index ${index} is out of range`,
          );
        }
        return { ...dispatchDescriptors[index] };
      },

      getDependencyDescriptor(index) {
        if (!Number.isInteger(index) || index < 0 || index >= dependencyCount) {
          throw new RangeError(
            `dependency descriptor index ${index} is out of range`,
          );
        }
        return { ...dependencyDescriptors[index] };
      },

      getEdgeDescriptor(index) {
        if (
          !Number.isInteger(index) ||
          index < 0 ||
          index >= typeDescriptorCount
        ) {
          throw new RangeError(`edge descriptor index ${index} is out of range`);
        }
        assertDescriptorAbiGeneration(descriptorAbiGeneration);
        const entry = edgeDescriptors[index];
        return {
          ...entry,
          schemaHash: entry.schemaHash.slice(),
        };
      },

      getTypeDescriptor(index) {
        return index >= 0 && index < typeDescriptorCount
          ? this.getEdgeDescriptor(index)
          : null;
      },

      getRoutingState() {
        const ptr = callParent("get_routing_state") >>> 0;
        if (!ptr) throw new Error("no routing state");
        const raw = readMemory(ptr, ROUTING_STATE_SIZE);
        const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        return {
          alignedSharedRoutes: v.getBigUint64(0, true),
          alignedCopiedRoutes: v.getBigUint64(8, true),
          canonicalRoutes: v.getBigUint64(16, true),
          rejectedFrames: v.getBigUint64(24, true),
        };
      },

      getNodeState(index) {
        if (!Number.isInteger(index) || index < 0 || index >= nodeCount) {
          throw new RangeError(`node state index ${index} is out of range`);
        }
        const base = callParent("get_node_states") >>> 0;
        if (!base) throw new Error("no node states");
        const raw = readMemory(
          base + index * NODE_STATE_SIZE,
          NODE_STATE_SIZE,
        );
        const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        return {
          invocationCount: v.getBigUint64(0, true),
          consumedFrames: v.getBigUint64(8, true),
          queuedFrames: v.getUint32(16, true),
          backlogRemaining: v.getUint32(20, true),
          lastStatus: v.getUint32(24, true),
          ready: v.getUint8(28) !== 0,
          yielded: v.getUint8(29) !== 0,
        };
      },

      getIngressState(index) {
        if (!Number.isInteger(index) || index < 0 || index >= triggerCount) {
          throw new RangeError(`ingress state index ${index} is out of range`);
        }
        const base = callParent("get_ingress_states") >>> 0;
        if (!base) throw new Error("no ingress states");
        const raw = readMemory(
          base + index * INGRESS_STATE_SIZE,
          INGRESS_STATE_SIZE,
        );
        const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        return {
          totalReceived: v.getBigUint64(0, true),
          totalDropped: v.getBigUint64(8, true),
          queuedFrames: v.getUint32(16, true),
        };
      },

      drainLinked(maxIterations = 1000) {
        if (!hasDrainLinked) return 0;
        return callParent("drain_linked", maxIterations) | 0;
      },

      getReadyNodeIndex() {
        return callParent("get_ready_node_index") >>> 0;
      },

      beginNodeInvocation(nodeIndex, frameBudget = 64) {
        return callParent("begin_node_invocation", nodeIndex, frameBudget) | 0;
      },

      getCurrentInvocationDescriptor() {
        const ptr = callParent("get_current_invocation_descriptor") >>> 0;
        if (!ptr || ptr === FLOW_INVALID_INDEX) return null;
        const raw = readMemory(ptr, INVOCATION_DESCRIPTOR_SIZE);
        const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        return readU32FieldsFromDataView(dv, 0, INVOCATION_DESCRIPTOR_FIELDS);
      },

      applyNodeInvocationResult(
        nodeIndex,
        statusCode,
        backlogRemaining,
        yielded,
        framesPtr,
        frameCount,
      ) {
        return (
          callParent(
            "apply_node_invocation_result",
            nodeIndex,
            statusCode,
            backlogRemaining,
            yielded ? 1 : 0,
            framesPtr,
            frameCount,
          ) | 0
        );
      },

      completeNodeInvocation(nodeIndex) {
        callParent("complete_node_invocation", nodeIndex);
      },

      enqueueTrigger(triggerIndex) {
        callParent("enqueue_trigger_frames", triggerIndex);
      },

      enqueueTriggerFrame(triggerIndex, frame = {}) {
        const allocations = [];
        try {
          const payload =
            frame.bytes instanceof Uint8Array
              ? frame.bytes
              : frame.bytes
                ? new Uint8Array(frame.bytes)
                : new Uint8Array(0);
          const typeRef = frame.typeRef ?? {};
          const wireFormat = normalizeWireFormat(
            typeRef.wireFormat ?? frame.wireFormat,
          );
          const alignment = Number(
            frame.alignment ??
              (wireFormat === "aligned-binary" ? typeRef.requiredAlignment : 1) ??
              1,
          );
          if (!isPowerOfTwo(alignment)) {
            throw new RangeError(
              `Frame alignment ${alignment} must be a positive power of two.`,
            );
          }
          if (
            wireFormat === "aligned-binary" &&
            Number(typeRef.byteLength ?? 0) !== payload.length
          ) {
            throw new RangeError(
              `Aligned frame byteLength ${typeRef.byteLength ?? 0} does not match payload length ${payload.length}.`,
            );
          }
          let typeDescriptorIdx = FLOW_INVALID_INDEX;
          const explicitType =
            wireFormat === "aligned-binary" ||
            [
              "schemaName",
              "fileIdentifier",
              "rootTypeName",
              "schemaVersion",
              "schemaHash",
              "byteLength",
              "fixedStringLength",
              "requiredAlignment",
            ].some(
              (field) => typeRef[field] !== undefined && typeRef[field] !== null,
            );
          if (explicitType) {
            for (let index = 0; index < typeDescriptorCount; index += 1) {
              const descriptor = this.getEdgeDescriptor(index);
              if (!typeRefMatchesDescriptor(typeRef, descriptor, wireFormat)) {
                continue;
              }
              typeDescriptorIdx = index;
              break;
            }
            if (typeDescriptorIdx === FLOW_INVALID_INDEX) {
              throw new Error(
                "Trigger frame does not match any compiled exact SDS identity.",
              );
            }
          }
          const ownershipName = normalizeOwnership(frame.ownership);
          const mutabilityName = normalizeMutability(frame.mutability);
          if (
            mutabilityName !== "immutable" &&
            ownershipName !== "transferred"
          ) {
            throw new Error(
              "Mutable aligned frames require transferred ownership.",
            );
          }
          const payloadPtr =
            payload.length > 0
              ? allocAlignedBytes(payload, alignment, allocations)
              : 0;
          const portPtr = frame.portId
            ? allocCString(frame.portId, allocations)
            : 0;
          const framePtr = allocTracked(
            FRAME_DESCRIPTOR_SIZE,
            allocations,
            "frame descriptor",
          );
          const frameId = BigInt(
            frame.frameId ?? frame.traceToken ?? nextExternalFrameId++,
          );
          const descBuf = new Uint8Array(FRAME_DESCRIPTOR_SIZE);
          writeFrameDescriptorToDataView(
            new DataView(descBuf.buffer),
            0,
            {
              typeDescriptorIdx,
              portIdPtr: portPtr,
              alignment,
              offset: payloadPtr,
              size: payload.length,
              streamId: frame.streamId ?? 0,
              sequence: frame.sequence ?? 0,
              traceToken: frameId,
              endOfStream: frame.endOfStream === true,
              occupied: true,
              wireFormat: WireFormatCode[wireFormat],
              ownership: OwnershipCode[ownershipName],
              mutability: MutabilityCode[mutabilityName],
            },
          );
          writeMemory(framePtr, descBuf);
          const enqueued =
            callParent("enqueue_trigger_frame", triggerIndex, framePtr) | 0;
          if (enqueued < 0) {
            throw new Error(`Flow runtime rejected trigger frame (${enqueued}).`);
          }
          return enqueued;
        } finally {
          releaseAllocations(allocations);
        }
      },

      async drain(handlersOrOptions = {}, maybeOptions) {
        const { customHandlers, drainOptions } = normalizeDrainArgs(
          handlersOrOptions,
          maybeOptions,
        );
        for (const key of reservedHandlerKeys) {
          if (Object.prototype.hasOwnProperty.call(customHandlers, key)) {
            throw new Error(
              `Custom handler "${key}" cannot override node-scoped isomorphic dispatch.`,
            );
          }
        }

        const maxIterations = drainOptions.maxIterations ?? 1000;
        const frameBudget = drainOptions.frameBudget ?? 64;
        const result = { iterations: 0, nodesInvoked: 0, handlersSkipped: 0 };

        for (let i = 0; i < maxIterations; i += 1) {
          if (hasDrainLinked) {
            const dispatched = callParent("drain_linked", maxIterations) | 0;
            if (dispatched > 0) {
              result.nodesInvoked += dispatched;
              result.iterations += dispatched;
            }
          }
          const nodeIndex = callParent("get_ready_node_index") >>> 0;
          if (nodeIndex === FLOW_INVALID_INDEX) break;
          result.iterations += 1;

          const consumed =
            callParent("begin_node_invocation", nodeIndex, frameBudget) | 0;
          if (consumed < 0) {
            callParent("complete_node_invocation", nodeIndex);
            continue;
          }
          const inv = this.getCurrentInvocationDescriptor();
          if (!inv) {
            callParent("complete_node_invocation", nodeIndex);
            continue;
          }

          const pluginId = readCString(inv.pluginIdPtr);
          const methodId = readCString(inv.methodIdPtr);
          let dependencyId = "";
          let nodeId = "";
          let dispatchModel = "";
          if (inv.dispatchDescriptorIdx !== FLOW_INVALID_INDEX) {
            const dd = dispatchDescriptors[inv.dispatchDescriptorIdx];
            if (dd) {
              dependencyId = dd.dependencyId;
              nodeId = dd.nodeId;
              dispatchModel = dd.dispatchModel;
            }
          }

          const handler =
            dispatchModel === "isomorphic"
              ? (isomorphicHandlers[nodeId] ?? null)
              : (customHandlers[`${pluginId}:${methodId}`] ??
                customHandlers[dependencyId] ??
                customHandlers[nodeId] ??
                customHandlers[methodId] ??
                null);

          if (!handler) {
            result.handlersSkipped += 1;
            if (dispatchModel === "linked-direct") {
              callParent("dispatch_current_invocation_direct", frameBudget);
              callParent("complete_node_invocation", nodeIndex);
              result.nodesInvoked += 1;
              continue;
            }
            callParent("complete_node_invocation", nodeIndex);
            continue;
          }

          const frames = [];
          if (inv.frameCount > 0 && inv.framesPtr > 0) {
            const rawFrames = readMemory(
              inv.framesPtr,
              inv.frameCount * FRAME_DESCRIPTOR_SIZE,
            );
            const dv = new DataView(
              rawFrames.buffer,
              rawFrames.byteOffset,
              rawFrames.byteLength,
            );
            for (let f = 0; f < inv.frameCount; f += 1) {
              const fd = readFrameDescriptorFromDataView(
                dv,
                f * FRAME_DESCRIPTOR_SIZE,
              );
              if (!fd.occupied) continue;
              const typeDescriptor = this.getTypeDescriptor(fd.typeDescriptorIdx);
              const wireFormat =
                fd.wireFormat === 1 ? "aligned-binary" : "flatbuffer";
              const typeRef = buildFrameTypeRef(typeDescriptor, wireFormat);
              frames.push({
                portId: readCString(fd.portIdPtr),
                bytes:
                  fd.size > 0 && fd.offset > 0
                    ? readMemory(fd.offset, fd.size)
                    : new Uint8Array(0),
                typeRef,
                wireFormat,
                alignment: fd.alignment,
                ownership: OWNERSHIP_NAMES[fd.ownership] ?? "unknown",
                mutability: MUTABILITY_NAMES[fd.mutability] ?? "unknown",
                frameId: fd.traceToken,
                arenaGeneration: fd.ingressIndex,
                streamId: fd.streamId,
                sequence: fd.sequence,
                endOfStream: fd.endOfStream,
              });
            }
          }

          let handlerResult;
          try {
            handlerResult =
              (await handler({
                nodeIndex,
                pluginId,
                methodId,
                dependencyId,
                nodeId,
                frames,
              })) ?? {};
          } catch (error) {
            if (error?.code === ISOMORPHIC_CONFIG_OVERRIDE_CODE) {
              callParent("complete_node_invocation", nodeIndex);
              throw error;
            }
            handlerResult = { statusCode: -1, error };
          }

          const outputs = Array.isArray(handlerResult.outputs)
            ? handlerResult.outputs
            : [];
          const allocations = [];
          let framesPtr = 0;
          try {
            if (outputs.length > 0) {
              const generation =
                callParent("get_current_invocation_generation") >>> 0;
              framesPtr = allocTracked(
                outputs.length * FRAME_DESCRIPTOR_SIZE,
                allocations,
                "invocation output descriptors",
              );
              const outDescBuf = new Uint8Array(
                outputs.length * FRAME_DESCRIPTOR_SIZE,
              );
              const outView = new DataView(outDescBuf.buffer);
              outputs.forEach((out, idx) => {
                const payload =
                  out.bytes instanceof Uint8Array
                    ? out.bytes
                    : new Uint8Array(out.bytes ?? []);
                const outputTypeRef = out.typeRef ?? {};
                const outputWireFormat = normalizeWireFormat(
                  outputTypeRef.wireFormat ?? out.wireFormat,
                );
                let typeDescriptorIdx = FLOW_INVALID_INDEX;
                let hasOutgoingPort = false;
                for (let edgeIndex = 0; edgeIndex < edgeCount; edgeIndex += 1) {
                  const edge = this.getEdgeDescriptor(edgeIndex);
                  if (edge.fromNode !== nodeIndex || edge.fromPort !== out.portId) {
                    continue;
                  }
                  hasOutgoingPort = true;
                  if (
                    !typeRefMatchesDescriptor(outputTypeRef, edge, outputWireFormat)
                  ) {
                    continue;
                  }
                  typeDescriptorIdx = edgeIndex;
                  break;
                }
                if (hasOutgoingPort && typeDescriptorIdx === FLOW_INVALID_INDEX) {
                  throw new Error(
                    `Output frame on port "${out.portId ?? ""}" does not match the compiled exact SDS identity.`,
                  );
                }
                const alignment = Number(
                  out.alignment ??
                    (outputWireFormat === "aligned-binary"
                      ? outputTypeRef.requiredAlignment
                      : 1) ??
                    1,
                );
                if (!isPowerOfTwo(alignment)) {
                  throw new RangeError(
                    `Frame alignment ${alignment} must be a positive power of two.`,
                  );
                }
                if (
                  outputWireFormat === "aligned-binary" &&
                  Number(outputTypeRef.byteLength ?? 0) !== payload.length
                ) {
                  throw new RangeError(
                    `Aligned frame byteLength ${outputTypeRef.byteLength ?? 0} does not match payload length ${payload.length}.`,
                  );
                }
                const ownershipName = normalizeOwnership(out.ownership);
                const mutabilityName = normalizeMutability(out.mutability);
                if (
                  mutabilityName !== "immutable" &&
                  ownershipName !== "transferred"
                ) {
                  throw new Error(
                    "Mutable aligned frames require transferred ownership.",
                  );
                }
                writeFrameDescriptorToDataView(
                  outView,
                  idx * FRAME_DESCRIPTOR_SIZE,
                  {
                    ingressIndex: generation,
                    typeDescriptorIdx,
                    portIdPtr: out.portId
                      ? allocCString(out.portId, allocations)
                      : 0,
                    alignment,
                    offset:
                      payload.length > 0
                        ? allocAlignedBytes(payload, alignment, allocations)
                        : 0,
                    size: payload.length,
                    streamId: out.streamId ?? 0,
                    sequence: out.sequence ?? 0,
                    traceToken: BigInt(out.frameId ?? nextExternalFrameId++),
                    endOfStream: out.endOfStream === true,
                    occupied: true,
                    wireFormat: WireFormatCode[outputWireFormat],
                    ownership: OwnershipCode[ownershipName],
                    mutability: MutabilityCode[mutabilityName],
                    lifetime: 1,
                  },
                );
              });
              writeMemory(framesPtr, outDescBuf);
            }

            const applied =
              callParent(
                "apply_node_invocation_result",
                nodeIndex,
                handlerResult.statusCode ?? 0,
                handlerResult.backlogRemaining ?? 0,
                handlerResult.yielded ? 1 : 0,
                framesPtr,
                outputs.length,
              ) | 0;
            if (applied < 0) {
              throw new Error(
                `Flow runtime rejected invocation outputs (${applied}).`,
              );
            }
          } finally {
            releaseAllocations(allocations);
            callParent("complete_node_invocation", nodeIndex);
          }
          result.nodesInvoked += 1;
        }
        return result;
      },

      /**
       * Convenience helper: enqueue one or more trigger frames and drain the
       * flow to completion.
       */
      async run(triggerOrOptions = {}, frameOrHandlers, drainOptions, extraDrainOptions) {
        if (typeof triggerOrOptions === "number") {
          if (frameOrHandlers !== undefined && frameOrHandlers !== null) {
            this.enqueueTriggerFrame(triggerOrOptions, frameOrHandlers);
          } else {
            this.enqueueTrigger(triggerOrOptions);
          }
          return this.drain(drainOptions ?? {}, extraDrainOptions);
        }
        const cfg = triggerOrOptions ?? {};
        const triggerIndex = cfg.triggerIndex ?? 0;
        if (Array.isArray(cfg.frames)) {
          for (const frame of cfg.frames) {
            this.enqueueTriggerFrame(triggerIndex, frame);
          }
        } else if (cfg.frame !== undefined) {
          this.enqueueTriggerFrame(triggerIndex, cfg.frame);
        } else {
          this.enqueueTrigger(triggerIndex);
        }
        return this.drain(cfg.handlers ?? {}, {
          maxIterations: cfg.maxIterations,
          frameBudget: cfg.frameBudget,
        });
      },

      destroy() {
        bridge.destroy();
      },
    };

    return host;
  } catch (error) {
    bridge.destroy();
    throw error;
  }
}
