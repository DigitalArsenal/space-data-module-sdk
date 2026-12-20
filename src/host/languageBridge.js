// Language bridge: one byte-level calling convention for user code in any
// language (Python in Pyodide, JavaScript, C/C++ compiled in the page).
//
// What crosses is SDS FlatBuffer bytes, keyed by the manifest's own port ids.
// The bridge adds no framing of its own and does no physics: it reads the
// module's embedded manifest, names the methods, and hands each call to the
// harness's invoke ABI (`plugin_invoke_stream`). The same module.wasm answers
// the same bytes the same way whichever language calls it.
import { decodePluginManifest } from "../manifest/codec.js";

const toBytes = (value, what) => {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new TypeError(`${what} must be bytes (Uint8Array).`);
};

const typeLabel = (type) => ({
  schemaName: type.schemaName ?? "",
  fileIdentifier: type.fileIdentifier ?? "",
  rootTypeName: type.rootTypeName ?? "",
  wireFormat: type.wireFormat ?? "flatbuffer",
  requiredAlignment: type.requiredAlignment ?? 0,
});

const describePort = (port) => ({
  portId: port.portId,
  required: port.required !== false,
  minStreams: port.minStreams ?? 0,
  maxStreams: port.maxStreams ?? 0,
  description: port.description ?? "",
  types: (port.acceptedTypeSets ?? [])
    .flatMap((set) => set.allowedTypes ?? [])
    .map(typeLabel),
});

/** A plain-data description of what a module offers: JSON-safe, any language. */
export function describeModuleSurface(manifest) {
  const decoded =
    manifest instanceof Uint8Array || manifest instanceof ArrayBuffer
      ? decodePluginManifest(manifest)
      : manifest;
  return {
    pluginId: decoded.pluginId,
    name: decoded.name ?? decoded.pluginId,
    version: decoded.version ?? "",
    methods: (decoded.methods ?? []).map((method) => ({
      methodId: method.methodId,
      displayName: method.displayName ?? method.methodId,
      description: method.description ?? "",
      inputs: (method.inputPorts ?? []).map(describePort),
      outputs: (method.outputPorts ?? []).map(describePort),
    })),
  };
}

/**
 * Bind a loaded module harness to the bridge.
 * `call(methodId, inputs)`: inputs = { portId: bytes | bytes[] } -> response
 * { statusCode, errorCode, errorMessage, outputs: { portId: bytes[] } }.
 * `callSync` is the same call without a promise, for runtimes (Python) that
 * cannot suspend; it needs the harness's direct surface.
 */
export function createLanguageBridge(harness, { manifest } = {}) {
  const manifestBytes = manifest ?? harness.readManifest?.();
  if (!manifestBytes) {
    throw new Error("Language bridge needs the module's embedded manifest.");
  }
  const surface = describeModuleSurface(manifestBytes);
  const methods = new Map(surface.methods.map((m) => [m.methodId, m]));

  function request(methodId, inputs, options) {
    const method = methods.get(methodId);
    if (!method) {
      throw new Error(`${surface.pluginId} has no method "${methodId}".`);
    }
    const frames = [];
    for (const [portId, given] of Object.entries(inputs ?? {})) {
      const port = method.inputs.find((p) => p.portId === portId);
      if (!port) {
        throw new Error(`${methodId} has no input port "${portId}".`);
      }
      const type =
        port.types.find((t) => t.wireFormat === "flatbuffer") ?? port.types[0];
      for (const payload of Array.isArray(given) ? given : [given]) {
        frames.push({
          portId,
          payload: toBytes(payload, `${methodId}.${portId}`),
          typeRef: type ? { ...type } : undefined,
        });
      }
    }
    return {
      methodId,
      inputs: frames,
      outputStreamCap: options?.outputStreamCap ?? 0,
      ...(options?.traceId ? { traceId: options.traceId } : {}),
    };
  }

  const shape = (response) => {
    const outputs = {};
    for (const frame of response.outputs ?? []) {
      (outputs[frame.portId] ??= []).push(toBytes(frame.payload, "output"));
    }
    return {
      statusCode: response.statusCode,
      errorCode: response.errorCode ?? null,
      errorMessage: response.errorMessage ?? null,
      outputs,
    };
  };

  return {
    surface,
    async call(methodId, inputs, options) {
      return shape(await harness.invoke(request(methodId, inputs, options)));
    },
    callSync(methodId, inputs, options) {
      if (typeof harness.invokeDirectSync !== "function") {
        throw new Error("callSync needs a harness with the direct surface.");
      }
      return shape(harness.invokeDirectSync(request(methodId, inputs, options)));
    },
  };
}
