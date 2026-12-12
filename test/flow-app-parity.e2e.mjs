import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as flatbuffers from "flatbuffers";
import {
  APP,
  appRuntimeTarget,
  capabilityClass,
} from "spacedatastandards.org/lib/js/APP/main.js";

import {
  APP_FILE_IDENTIFIER,
  decodeAppManifest,
  encodeAppManifest,
  validateAppManifest,
} from "../src/app/index.js";
import { signModuleArtifact } from "../src/bundle/signing.js";
import {
  buildFlowModuleManifest,
  checkFlowProgram,
  compileFlowProgram,
} from "../src/flow/flowCompiler.js";
import { createFlowRuntimeHost } from "../src/flow/flowRuntimeHost.js";
import { normalizeManifestForSdnFlow } from "../src/flow/normalize.js";
import { decodePluginManifest, encodePluginManifest } from "../src/manifest/index.js";

function dualTypeSet(
  setId,
  schemaName,
  fileIdentifier,
  {
    schemaVersion = "1.0.0",
    schemaHash = [0x10, 0x20, 0x30, 0x40],
    rootTypeName = schemaName.replace(".fbs", ""),
    byteLength = 64,
    requiredAlignment = 8,
  } = {},
) {
  const identity = {
    schemaName,
    fileIdentifier,
    schemaVersion,
    schemaHash,
    rootTypeName,
  };
  return {
    setId,
    allowedTypes: [
      { ...identity, wireFormat: "flatbuffer" },
      {
        ...identity,
        wireFormat: "aligned-binary",
        byteLength,
        requiredAlignment,
      },
    ],
  };
}

function canonicalTypeSet(
  setId,
  schemaName,
  fileIdentifier,
  {
    schemaVersion = "1.0.0",
    schemaHash = [0x10, 0x20, 0x30, 0x40],
    rootTypeName = schemaName.replace(".fbs", ""),
  } = {},
) {
  return {
    setId,
    allowedTypes: [
      {
        schemaName,
        fileIdentifier,
        schemaVersion,
        schemaHash,
        rootTypeName,
        wireFormat: "flatbuffer",
      },
    ],
  };
}

function makePort(portId, { required = true, minStreams = required ? 1 : 0, maxStreams = 1, typeSets }) {
  return {
    portId,
    required,
    minStreams,
    maxStreams,
    acceptedTypeSets: typeSets,
  };
}

function makeDependency({ pluginId, version = "1.0.0", methods, artifact = null }) {
  const manifest = {
    pluginId,
    name: pluginId,
    version,
    pluginFamily: "analysis",
    capabilities: [],
    externalInterfaces: [],
    methods,
    schemasUsed: [],
    runtimeTargets: ["browser", "wasmedge"],
    buildArtifacts: [
      {
        artifactId: `${pluginId}-wasm`,
        kind: "wasm",
        path: "dist/isomorphic/module.wasm",
        target: "browser,wasmedge",
      },
    ],
    abiVersion: 1,
  };
  return {
    pluginId,
    manifest,
    normalized: normalizeManifestForSdnFlow(manifest),
    guestLink: null,
    ...(artifact
      ? {
          artifactBytes: artifact.bytes,
          publisherRecord: artifact.publisher,
        }
      : {}),
  };
}

async function signedEmptyArtifact(seedByte, keyId) {
  const seedHex = seedByte.repeat(32);
  const rawWasm = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const signed = await signModuleArtifact(rawWasm, {
    privateKeySeedHex: seedHex,
    keyId,
    signatureScope: "publication",
  });
  return {
    bytes: signed.wasmBytes,
    sha256: createHash("sha256").update(signed.wasmBytes).digest("hex"),
    publisher: { keyId, publicKeyHex: signed.signature.publicKeyHex },
  };
}

function catalogForManifests(...manifests) {
  const entries = new Map();
  for (const manifest of manifests) {
    for (const method of manifest?.methods ?? []) {
      for (const direction of ["inputPorts", "outputPorts"]) {
        for (const port of method?.[direction] ?? []) {
          for (const typeSet of port?.acceptedTypeSets ?? []) {
            for (const typeRef of typeSet?.allowedTypes ?? []) {
              if (!typeRef?.schemaName || !typeRef?.fileIdentifier) continue;
              const key = `${typeRef.schemaName}\0${typeRef.fileIdentifier}`;
              if (entries.has(key)) continue;
              const hash = Array.isArray(typeRef.schemaHash)
                ? typeRef.schemaHash.map((b) => b.toString(16).padStart(2, "0")).join("")
                : (typeRef.schemaHash ?? null);
              entries.set(key, {
                schemaCode: `PARITY_${entries.size}`,
                schemaName: typeRef.schemaName,
                fileIdentifier: typeRef.fileIdentifier,
                rootTypeName: typeRef.rootTypeName ?? null,
                version: typeRef.schemaVersion ?? null,
                hash,
                idl: "",
                files: [],
              });
            }
          }
        }
      }
    }
  }
  return [...entries.values()];
}

test("issue #2215 E2E: multi-trigger cIdent collision, fan-out/egress validation, compiled multi-sink runtime, and $APP round-trip", async () => {
  const childArtifact = await signedEmptyArtifact("7a", "issue-2215-flow-app-e2e");

  const ommInput = dualTypeSet("omm-in", "OMM.fbs", "$OMM");
  const cdmInput = dualTypeSet("cdm-in", "CDM.fbs", "$CDM");
  const ommCanonicalOnly = canonicalTypeSet("omm-canon", "OMM.fbs", "$OMM");
  const ommBadAligned = dualTypeSet("omm-bad-align", "OMM.fbs", "$OMM", {
    byteLength: 128,
    requiredAlignment: 16,
  });
  const reportOutput = dualTypeSet("report-out", "OEM.fbs", "$OEM");
  const altOutput = dualTypeSet("alt-out", "MNV.fbs", "$MNV");

  const depA = makeDependency({
    pluginId: "test.preflight.alpha",
    artifact: childArtifact,
    methods: [
      {
        methodId: "screen",
        inputPorts: [
          makePort("elements", {
            required: false,
            minStreams: 0,
            maxStreams: 64,
            typeSets: [ommInput],
          }),
        ],
        outputPorts: [makePort("report", { typeSets: [reportOutput] })],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
  });
  const depB = makeDependency({
    pluginId: "test.preflight.beta",
    artifact: childArtifact,
    methods: [
      {
        methodId: "screen",
        inputPorts: [
          makePort("elements", {
            required: true,
            minStreams: 1,
            maxStreams: 16,
            typeSets: [ommInput],
          }),
        ],
        outputPorts: [makePort("report", { typeSets: [reportOutput] })],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
  });
  const depCdm = makeDependency({
    pluginId: "test.preflight.cdm",
    artifact: childArtifact,
    methods: [
      {
        methodId: "analyze",
        inputPorts: [makePort("conjunction", { typeSets: [cdmInput] })],
        outputPorts: [makePort("maneuver", { typeSets: [altOutput] })],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
  });
  const depCdmSharedPort = makeDependency({
    pluginId: "test.preflight.cdm-shared",
    artifact: childArtifact,
    methods: [
      {
        methodId: "analyze",
        inputPorts: [makePort("elements", { typeSets: [cdmInput] })],
        outputPorts: [makePort("report", { typeSets: [altOutput] })],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
  });
  const depCanonOnlySharedPort = makeDependency({
    pluginId: "test.preflight.canon-only",
    artifact: childArtifact,
    methods: [
      {
        methodId: "screen",
        inputPorts: [makePort("elements", { typeSets: [ommCanonicalOnly] })],
        outputPorts: [makePort("report", { typeSets: [reportOutput] })],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
  });
  const depBadAligned = makeDependency({
    pluginId: "test.preflight.bad-aligned",
    artifact: childArtifact,
    methods: [
      {
        methodId: "screen",
        inputPorts: [makePort("other", { typeSets: [ommBadAligned] })],
        outputPorts: [],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
  });
  const depDisjointStreams = makeDependency({
    pluginId: "test.preflight.disjoint-streams",
    artifact: childArtifact,
    methods: [
      {
        methodId: "screen",
        inputPorts: [
          makePort("elements", {
            required: true,
            minStreams: 100,
            maxStreams: 200,
            typeSets: [ommInput],
          }),
        ],
        outputPorts: [],
        maxBatch: 1,
        drainPolicy: "single-shot",
      },
    ],
  });

  const deps = new Map(
    [
      depA,
      depB,
      depCdm,
      depCdmSharedPort,
      depCanonOnlySharedPort,
      depBadAligned,
      depDisjointStreams,
    ].map((d) => [d.pluginId, d]),
  );

  const isoNode = (nodeId, pluginId, methodId) => ({
    nodeId,
    pluginId,
    methodId,
    kind: "transform",
    dispatchModel: "isomorphic",
    artifact: {
      path: `nodes/${nodeId}/module.wasm`,
      sha256: childArtifact.sha256,
      publisher: `nodes/${nodeId}/publisher.json`,
    },
  });

  // 1. Trigger cIdent collision detection in checkFlowProgram and buildFlowModuleManifest.
  const collidingTriggerFlow = {
    programId: "test.preflight.trigger-collision",
    version: "1.0.0",
    nodes: [isoNode("a", depA.pluginId, "screen"), isoNode("c", depCdm.pluginId, "analyze")],
    edges: [],
    triggers: [
      { triggerId: "mission-preflight", kind: "manual" },
      { triggerId: "mission_preflight", kind: "manual" },
    ],
    triggerBindings: [
      { triggerId: "mission-preflight", targetNodeId: "a", targetPortId: "elements" },
      { triggerId: "mission_preflight", targetNodeId: "c", targetPortId: "conjunction" },
    ],
    requiredPlugins: [depA.pluginId, depCdm.pluginId],
  };
  const collisionCheck = checkFlowProgram({ flow: collidingTriggerFlow, dependencies: deps });
  assert.equal(collisionCheck.ok, false);
  assert.ok(
    collisionCheck.errors.some((issue) => issue.code === "duplicate-trigger-method-id"),
    JSON.stringify(collisionCheck.errors),
  );
  assert.throws(
    () => buildFlowModuleManifest({ flow: collidingTriggerFlow, check: collisionCheck, dependencies: deps }),
    /duplicate-trigger-method-id/,
  );

  // 2. Incompatible concrete SDS wire types on trigger fan-out (compile-time -54 rule),
  //    both for distinct targetPortIds and shared targetPortIds.
  for (const [label, secondDep, secondPortId] of [
    ["distinct ports", depCdm, "conjunction"],
    ["shared port", depCdmSharedPort, "elements"],
  ]) {
    const badFanoutFlow = {
      programId: `test.preflight.bad-fanout.${label.replace(/\s+/g, "-")}`,
      version: "1.0.0",
      nodes: [
        isoNode("a", depA.pluginId, "screen"),
        isoNode("bad", secondDep.pluginId, "analyze"),
      ],
      edges: [],
      triggers: [{ triggerId: "ingest", kind: "manual" }],
      triggerBindings: [
        { triggerId: "ingest", targetNodeId: "a", targetPortId: "elements" },
        { triggerId: "ingest", targetNodeId: "bad", targetPortId: secondPortId },
      ],
      requiredPlugins: [depA.pluginId, secondDep.pluginId],
    };
    const badCheck = checkFlowProgram({ flow: badFanoutFlow, dependencies: deps });
    assert.equal(badCheck.ok, false, label);
    assert.ok(
      badCheck.errors.some((issue) => issue.code === "trigger-fanout-type-mismatch"),
      `${label}: ${JSON.stringify(badCheck.errors)}`,
    );
    assert.throws(
      () => buildFlowModuleManifest({ flow: badFanoutFlow, check: badCheck, dependencies: deps }),
      /incompatible SDS wire types/i,
    );
  }

  // 3. Incompatible aligned-binary layout on trigger fan-out.
  const badAlignedFlow = {
    programId: "test.preflight.bad-aligned-fanout",
    version: "1.0.0",
    nodes: [
      isoNode("a", depA.pluginId, "screen"),
      isoNode("b", depBadAligned.pluginId, "screen"),
    ],
    edges: [],
    triggers: [{ triggerId: "ingest", kind: "manual" }],
    triggerBindings: [
      { triggerId: "ingest", targetNodeId: "a", targetPortId: "elements" },
      { triggerId: "ingest", targetNodeId: "b", targetPortId: "other" },
    ],
    requiredPlugins: [depA.pluginId, depBadAligned.pluginId],
  };
  const badAlignedCheck = checkFlowProgram({ flow: badAlignedFlow, dependencies: deps });
  assert.equal(badAlignedCheck.ok, false);
  assert.ok(
    badAlignedCheck.errors.some((issue) => issue.code === "trigger-fanout-aligned-layout-mismatch"),
    JSON.stringify(badAlignedCheck.errors),
  );

  // 4. Shared targetPortId with conflicting port contracts (dual vs canonical-only, and disjoint stream bounds).
  for (const [label, secondDep] of [
    ["aligned-presence", depCanonOnlySharedPort],
    ["disjoint-streams", depDisjointStreams],
  ]) {
    const conflictPortFlow = {
      programId: `test.preflight.port-conflict.${label}`,
      version: "1.0.0",
      nodes: [
        isoNode("a", depA.pluginId, "screen"),
        isoNode("b", secondDep.pluginId, "screen"),
      ],
      edges: [],
      triggers: [{ triggerId: "ingest", kind: "manual" }],
      triggerBindings: [
        { triggerId: "ingest", targetNodeId: "a", targetPortId: "elements" },
        { triggerId: "ingest", targetNodeId: "b", targetPortId: "elements" },
      ],
      requiredPlugins: [depA.pluginId, secondDep.pluginId],
    };
    const conflictCheck = checkFlowProgram({ flow: conflictPortFlow, dependencies: deps });
    assert.equal(conflictCheck.ok, false, label);
    assert.ok(
      conflictCheck.errors.some((issue) => issue.code === "trigger-fanout-port-conflict"),
      `${label}: ${JSON.stringify(conflictCheck.errors)}`,
    );
    assert.throws(
      () => buildFlowModuleManifest({ flow: conflictPortFlow, check: conflictCheck, dependencies: deps }),
      /conflicting port contracts/i,
    );
  }

  // 5. Conflicting egress port contracts across two distinct host sink nodes sharing toPortId.
  const conflictingEgressFlow = {
    programId: "test.preflight.egress-conflict",
    version: "1.0.0",
    nodes: [
      isoNode("a", depA.pluginId, "screen"),
      isoNode("c", depCdm.pluginId, "analyze"),
      { nodeId: "sink-a", pluginId: "test.sink.a", methodId: "emit", kind: "sink" },
      { nodeId: "sink-b", pluginId: "test.sink.b", methodId: "emit", kind: "sink" },
    ],
    edges: [
      { fromNodeId: "a", fromPortId: "report", toNodeId: "sink-a", toPortId: "result" },
      { fromNodeId: "c", fromPortId: "maneuver", toNodeId: "sink-b", toPortId: "result" },
    ],
    triggers: [
      { triggerId: "screen-omm", kind: "manual" },
      { triggerId: "screen-cdm", kind: "manual" },
    ],
    triggerBindings: [
      { triggerId: "screen-omm", targetNodeId: "a", targetPortId: "elements" },
      { triggerId: "screen-cdm", targetNodeId: "c", targetPortId: "conjunction" },
    ],
    requiredPlugins: [depA.pluginId, depCdm.pluginId],
  };
  const egressConflictCheck = checkFlowProgram({ flow: conflictingEgressFlow, dependencies: deps });
  assert.equal(egressConflictCheck.ok, false);
  assert.ok(
    egressConflictCheck.errors.some((issue) => issue.code === "egress-port-conflict"),
    JSON.stringify(egressConflictCheck.errors),
  );
  assert.throws(
    () => buildFlowModuleManifest({ flow: conflictingEgressFlow, check: egressConflictCheck, dependencies: deps }),
    /share output portId "result" with conflicting port contracts/i,
  );

  // 6. Valid multi-trigger + compatible fan-out + compatible multi-sink flow compiles,
  //    dedupes egress portIds, merges shared inputPort bounds, runs on flowRuntimeHost,
  //    and packages into a canonical $APP record with runtimeClass, primaryCategory, and categories.
  const validFlow = {
    programId: "test.preflight.multi-trigger-app",
    name: "Mission Preflight Multi-Trigger Flow",
    version: "1.0.0",
    nodes: [
      isoNode("alpha", depA.pluginId, "screen"),
      isoNode("beta", depB.pluginId, "screen"),
      isoNode("cdm", depCdm.pluginId, "analyze"),
      { nodeId: "sink-alpha", pluginId: "test.sink.alpha", methodId: "emit", kind: "sink" },
      { nodeId: "sink-beta", pluginId: "test.sink.beta", methodId: "emit", kind: "sink" },
      { nodeId: "sink-maneuver", pluginId: "test.sink.maneuver", methodId: "emit", kind: "sink" },
    ],
    edges: [
      { fromNodeId: "alpha", fromPortId: "report", toNodeId: "sink-alpha", toPortId: "report" },
      { fromNodeId: "beta", fromPortId: "report", toNodeId: "sink-beta", toPortId: "report" },
      { fromNodeId: "cdm", fromPortId: "maneuver", toNodeId: "sink-maneuver", toPortId: "maneuver" },
    ],
    triggers: [
      { triggerId: "ingest-omm", kind: "manual" },
      { triggerId: "ingest-cdm", kind: "manual" },
    ],
    triggerBindings: [
      { triggerId: "ingest-omm", targetNodeId: "alpha", targetPortId: "elements" },
      { triggerId: "ingest-omm", targetNodeId: "beta", targetPortId: "elements" },
      { triggerId: "ingest-cdm", targetNodeId: "cdm", targetPortId: "conjunction" },
    ],
    requiredPlugins: [depA.pluginId, depB.pluginId, depCdm.pluginId],
  };

  const compiled = await compileFlowProgram({
    flow: validFlow,
    dependencies: deps,
    catalog: catalogForManifests(depA.manifest, depB.manifest, depCdm.manifest),
  });
  assert.equal(compiled.check.ok, true, JSON.stringify(compiled.check.errors));

  const decodedPlg = decodePluginManifest(encodePluginManifest(compiled.manifest));
  assert.deepEqual(
    decodedPlg.methods.map((method) => method.methodId),
    ["ingest_omm", "ingest_cdm"],
  );

  // Fan-out input port "elements" deduplicates cleanly and preserves merged bounds
  // from alpha (required: false, 0..64) and beta (required: true, 1..16) -> required: true, 1..16.
  const ommMethod = decodedPlg.methods[0];
  assert.equal(ommMethod.inputPorts.length, 1);
  assert.equal(ommMethod.inputPorts[0].portId, "elements");
  assert.equal(ommMethod.inputPorts[0].required, true);
  assert.equal(ommMethod.inputPorts[0].minStreams, 1);
  assert.equal(ommMethod.inputPorts[0].maxStreams, 16);

  // Distinct host sink nodes sink-alpha and sink-beta both targeting "report"
  // deduplicate to one "report" output port plus "maneuver".
  assert.deepEqual(
    ommMethod.outputPorts.map((port) => port.portId),
    ["report", "maneuver"],
  );
  assert.deepEqual(
    decodedPlg.methods[1].outputPorts.map((port) => port.portId),
    ["report", "maneuver"],
  );

  // Execute the compiled multi-trigger flow through createFlowRuntimeHost.
  const host = await createFlowRuntimeHost({ wasmSource: compiled.wasmBytes });
  const ommCanonical = ommInput.allowedTypes[0];
  const oemCanonical = reportOutput.allowedTypes[0];
  const sinkLog = [];
  host.enqueueTriggerFrame(0, {
    portId: "elements",
    bytes: new TextEncoder().encode("omm-batch"),
    typeRef: ommCanonical,
  });
  await host.drain(
    {
      [`${depA.pluginId}:screen`]: () => ({
        outputs: [
          {
            portId: "report",
            bytes: new TextEncoder().encode("alpha-report"),
            typeRef: oemCanonical,
          },
        ],
      }),
      [`${depB.pluginId}:screen`]: () => ({
        outputs: [
          {
            portId: "report",
            bytes: new TextEncoder().encode("beta-report"),
            typeRef: oemCanonical,
          },
        ],
      }),
      "test.sink.alpha:emit": ({ frames }) => {
        sinkLog.push(["sink-alpha", new TextDecoder().decode(frames[0].bytes)]);
        return { statusCode: 0 };
      },
      "test.sink.beta:emit": ({ frames }) => {
        sinkLog.push(["sink-beta", new TextDecoder().decode(frames[0].bytes)]);
        return { statusCode: 0 };
      },
    },
    { maxIterations: 12 },
  );
  assert.deepEqual(sinkLog, [
    ["sink-alpha", "alpha-report"],
    ["sink-beta", "beta-report"],
  ]);

  // 7. Package the compiled flow into canonical $APP bytes with runtimeClass,
  //    primaryCategory, and categories, and verify raw FlatBuffer + decoded round-trip.
  const flowHash = createHash("sha256").update(compiled.wasmBytes).digest("hex");
  const fullAppManifest = {
    id: "org.example.mission-preflight",
    name: "Mission Preflight",
    version: "1.0.0",
    description: "Multi-trigger preflight APP manifest.",
    runtimeClass: "both",
    primaryCategory: "MISSION_DESIGN_AND_ANALYSIS",
    categories: [
      "MISSION_DESIGN_AND_ANALYSIS",
      "FLOW_AND_COMPOSITION",
      "CONJUNCTION_ASSESSMENT",
    ],
    modules: [
      {
        id: "flow",
        pluginId: validFlow.programId,
        contentHash: flowHash,
        version: validFlow.version,
        role: "primary",
        runtimeTarget: "both",
      },
    ],
    data: [
      { id: "omm-in", sdsType: "OMM", direction: "consumes", moduleId: "flow" },
      { id: "cdm-in", sdsType: "CDM", direction: "consumes", moduleId: "flow" },
      { id: "report-out", sdsType: "OEM", direction: "produces", moduleId: "flow" },
      { id: "maneuver-out", sdsType: "MNV", direction: "produces", moduleId: "flow" },
    ],
    sources: [
      { id: "catalog-omm", kind: "dataset", ref: "celestrak-omm" },
    ],
    pages: [],
    dataflow: [
      {
        name: "ingest-omm",
        direction: "from_page",
        sdsSchema: "OMM",
        transport: "ipfs_cid",
        moduleId: "flow",
        methodId: "ingest_omm",
        portId: "elements",
        contentEncoding: "utf8",
      },
      {
        name: "report-out",
        direction: "to_page",
        sdsSchema: "OEM",
        transport: "ipfs_cid",
        moduleId: "flow",
        methodId: "ingest_omm",
        portId: "report",
        contentEncoding: "utf8",
      },
    ],
  };

  const beforeEncode = structuredClone(fullAppManifest);
  assert.equal(validateAppManifest(fullAppManifest), fullAppManifest);
  const encodedApp = encodeAppManifest(fullAppManifest);
  assert.deepEqual(fullAppManifest, beforeEncode, "encodeAppManifest must not mutate input");
  assert.equal(new TextDecoder().decode(encodedApp.subarray(8, 12)), APP_FILE_IDENTIFIER);

  // Verify raw SDS APP FlatBuffer fields directly.
  const rawApp = APP.getSizePrefixedRootAsAPP(
    new flatbuffers.ByteBuffer(new Uint8Array(encodedApp)),
  );
  assert.equal(rawApp.RUNTIME_CLASS(), appRuntimeTarget.BOTH);
  assert.equal(rawApp.PRIMARY_CATEGORY(), capabilityClass.MISSION_DESIGN_AND_ANALYSIS);
  assert.deepEqual(Array.from(rawApp.categoriesArray() ?? []), [
    capabilityClass.MISSION_DESIGN_AND_ANALYSIS,
    capabilityClass.FLOW_AND_COMPOSITION,
    capabilityClass.CONJUNCTION_ASSESSMENT,
  ]);

  // Verify decoded round-trip equality.
  assert.deepEqual(decodeAppManifest(encodedApp), fullAppManifest);

  // Verify page-only runtimeClass and single primaryCategory without categories array.
  const pageOnlyApp = {
    ...fullAppManifest,
    runtimeClass: "page",
    primaryCategory: "PROPAGATION",
  };
  delete pageOnlyApp.categories;
  assert.deepEqual(decodeAppManifest(encodeAppManifest(pageOnlyApp)), pageOnlyApp);

  // Verify lowercase/slug capabilityClass inputs normalize cleanly on round-trip.
  const slugInputApp = {
    ...fullAppManifest,
    primaryCategory: "mission-design-and-analysis",
    categories: ["mission-design-and-analysis", "flow_and_composition"],
  };
  const decodedSlugApp = decodeAppManifest(encodeAppManifest(slugInputApp));
  assert.equal(decodedSlugApp.primaryCategory, "MISSION_DESIGN_AND_ANALYSIS");
  assert.deepEqual(decodedSlugApp.categories, [
    "MISSION_DESIGN_AND_ANALYSIS",
    "FLOW_AND_COMPOSITION",
  ]);

  // Verify omitting runtimeClass, primaryCategory, and categories preserves existing behavior.
  const omittedFieldsApp = { ...fullAppManifest };
  delete omittedFieldsApp.runtimeClass;
  delete omittedFieldsApp.primaryCategory;
  delete omittedFieldsApp.categories;
  const decodedOmitted = decodeAppManifest(encodeAppManifest(omittedFieldsApp));
  assert.deepEqual(decodedOmitted, omittedFieldsApp);
  assert.equal("runtimeClass" in decodedOmitted, false);
  assert.equal("primaryCategory" in decodedOmitted, false);
  assert.equal("categories" in decodedOmitted, false);

  // Verify APP validation rejects invalid runtimeClass, categories, duplicates, and missing primaryCategory.
  assert.throws(
    () => validateAppManifest({ ...fullAppManifest, runtimeClass: "server" }),
    /runtimeClass.*node, page, both/i,
  );
  assert.throws(
    () => validateAppManifest({ ...fullAppManifest, primaryCategory: "NOT_A_CATEGORY" }),
    /primaryCategory/i,
  );
  assert.throws(
    () =>
      validateAppManifest({
        ...fullAppManifest,
        categories: ["MISSION_DESIGN_AND_ANALYSIS", "MISSION_DESIGN_AND_ANALYSIS"],
      }),
    /duplicate capabilityClass/i,
  );
  assert.throws(
    () =>
      validateAppManifest({
        ...fullAppManifest,
        categories: ["MISSION_DESIGN_AND_ANALYSIS", "UNSPECIFIED"],
      }),
    /must not be UNSPECIFIED/i,
  );
  assert.throws(
    () =>
      validateAppManifest({
        ...fullAppManifest,
        categories: ["FLOW_AND_COMPOSITION"],
      }),
    /must include primaryCategory/i,
  );
  assert.throws(
    () =>
      validateAppManifest({
        ...omittedFieldsApp,
        categories: ["MISSION_DESIGN_AND_ANALYSIS"],
      }),
    /primaryCategory is omitted or UNSPECIFIED/i,
  );
});
