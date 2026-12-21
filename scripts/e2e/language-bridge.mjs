// Language bridge, end to end (stack #3280): one compiled module, SDS bytes in and out by manifest port id,
// the promise call and the sync call answering the same bytes, unknown method / port refused, missing input
// answered in the module's own error code.
//
//   node scripts/e2e/language-bridge.mjs
import assert from "node:assert/strict";
import * as flatbuffers from "flatbuffers";
import {
  GNC,
  GNCT,
  GNCBindingContextT,
  GNCBindingT,
  gncBindingLanguage,
  gncBindingRole,
  gncEnvelopeKind,
} from "spacedatastandards.org/lib/js/GNC/main.js";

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

  // Verify SDS 1.364.0 $GNC binding languages (PYTHON_3, JAVASCRIPT, TYPESCRIPT, C, CPP)
  // round-trip byte-for-byte across both async and sync bridge calls.
  const expectedLangs = [
    ["PYTHON_3", 1, gncBindingRole.ON_START, "hooks.py", "on_start"],
    ["JAVASCRIPT", 2, gncBindingRole.ON_STEP, "hooks.js", "onStep"],
    ["TYPESCRIPT", 3, gncBindingRole.ON_COMPLETE, "hooks.ts", "onComplete"],
    ["C", 4, gncBindingRole.EXTERNAL_FORCE, "drag.c", "compute_force"],
    ["CPP", 5, gncBindingRole.EXTERNAL_FORCE_AND_TORQUE, "srp.cpp", "compute_wrench"],
  ];
  for (const [name, ordinal] of expectedLangs) {
    assert.equal(gncBindingLanguage[name], ordinal, `gncBindingLanguage.${name} === ${ordinal}`);
  }
  const gncRecord = Object.assign(new GNCT(), {
    INVOCATION_ID: "bridge-gnc-multilang",
    OBJECT_ID: "sat-1",
    ENVELOPE_KIND: gncEnvelopeKind.CONFIG,
    BINDING_CONTEXT: Object.assign(new GNCBindingContextT(), {
      STEP_S: 60,
      DURATION_S: 86400,
      BINDINGS: expectedLangs.map(([name, ordinal, role, src, fn]) =>
        Object.assign(new GNCBindingT(), {
          BINDING_ID: `b-${name.toLowerCase()}`,
          ROLE: role,
          ENABLED: true,
          LANGUAGE: ordinal,
          SOURCE_PATH: src,
          FUNCTION_NAME: fn,
          SAMPLE_EVERY_STEPS: 0,
        }),
      ),
    }),
  });
  const builder = new flatbuffers.Builder(1024);
  GNC.finishGNCBuffer(builder, gncRecord.pack(builder));
  const gncBytes = builder.asUint8Array();
  const gncSync = bridge.callSync("echo", { request: gncBytes });
  const gncAsync = await bridge.call("echo", { request: gncBytes });
  assert.equal(gncSync.statusCode, 0);
  assert.deepEqual(gncSync, gncAsync);
  const decodedGnc = GNC.getRootAsGNC(new flatbuffers.ByteBuffer(gncSync.outputs.response[0])).unpack();
  assert.deepEqual(
    decodedGnc.BINDING_CONTEXT.BINDINGS.map((b) => gncBindingLanguage[b.LANGUAGE]),
    ["PYTHON_3", "JAVASCRIPT", "TYPESCRIPT", "C", "CPP"],
  );

  console.log("language-bridge e2e: ok");
} finally {
  for (const f of cleanups.reverse()) await f();
}
