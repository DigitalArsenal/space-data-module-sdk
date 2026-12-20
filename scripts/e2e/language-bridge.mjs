// Language bridge, end to end (stack #3280): one compiled module, SDS bytes in and out by manifest port id,
// the promise call and the sync call answering the same bytes, unknown method / port refused, missing input
// answered in the module's own error code.
//
//   node scripts/e2e/language-bridge.mjs
import assert from "node:assert/strict";

import {
  cleanupCompilation,
  compileModuleFromSource,
  ModuleThreadModel,
} from "../../src/index.js";
import { createBrowserModuleHarness } from "../../src/host/browserModuleHarness.js";
import {
  createLanguageBridge,
  describeModuleSurface,
} from "../../src/host/languageBridge.js";

const FRAME = Object.freeze({
  schemaName: "CAT.fbs",
  fileIdentifier: "$CAT",
  rootTypeName: "CAT",
});

const port = (portId, required) => ({
  portId,
  acceptedTypeSets: [
    {
      setId: `${portId}-frame`,
      allowedTypes: [{ ...FRAME, wireFormat: "flatbuffer" }],
    },
  ],
  minStreams: required ? 1 : 0,
  maxStreams: 1,
  required,
});

const manifest = {
  pluginId: "com.digitalarsenal.examples.language-bridge",
  name: "Language bridge echo",
  version: "0.0.1",
  pluginFamily: "analysis",
  capabilities: [],
  externalInterfaces: [],
  runtimeTargets: ["browser", "wasmedge"],
  invokeSurfaces: ["direct"],
  methods: [
    {
      methodId: "echo",
      displayName: "Echo",
      inputPorts: [port("request", true)],
      outputPorts: [port("response", false)],
      maxBatch: 1,
      drainPolicy: "single-shot",
    },
  ],
};

const source = `#include <stdint.h>
#include "space_data_module_invoke.h"

int echo(void) {
  const plugin_input_frame_t *frame = plugin_get_input_frame(0);
  if (!frame) {
    plugin_set_error("missing-frame", "No input frame was provided.");
    return 3;
  }
  plugin_push_output("response", frame->schema_name, frame->file_identifier,
                     frame->payload, frame->payload_length);
  return 0;
}
`;

const cleanups = [];
const t = { after: (f) => cleanups.push(f) };
try {
  const compilation = await compileModuleFromSource({
    manifest,
    sourceCode: source,
    language: "c",
    threadModel: ModuleThreadModel.SINGLE_THREAD,
  });
  t.after(() => cleanupCompilation(compilation));

  const harness = await createBrowserModuleHarness({
    wasmSource: compilation.wasmBytes,
    manifest,
    surface: "direct",
  });
  t.after(() => harness.destroy());

  const bridge = createLanguageBridge(harness, {
    manifest: harness.readManifest(),
  });
  assert.deepEqual(bridge.surface, describeModuleSurface(manifest));
  assert.equal(bridge.surface.methods[0].inputs[0].types[0].fileIdentifier, "$CAT");

  const payload = new TextEncoder().encode("bytes in, bytes out");
  const viaPromise = await bridge.call("echo", { request: payload });
  const viaSync = bridge.callSync("echo", { request: payload });
  assert.equal(viaPromise.statusCode, 0);
  assert.deepEqual(viaSync, viaPromise);
  assert.deepEqual(Array.from(viaSync.outputs.response[0]), Array.from(payload));

  assert.throws(() => bridge.callSync("nope", {}), /no method "nope"/);
  assert.throws(
    () => bridge.callSync("echo", { wrong: payload }),
    /no input port "wrong"/,
  );
  const missing = bridge.callSync("echo", {});
  assert.equal(missing.errorCode, "missing-required-input");

  console.log("language-bridge e2e: ok");
} finally {
  for (const f of cleanups.reverse()) await f();
}
