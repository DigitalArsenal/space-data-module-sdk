/**
 * The capability graph, end to end: manifests on disk, through the public API
 * and through `space-data-module graph` as a separate process.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditCoverage,
  buildCapabilityGraph,
  composeModules,
  explainNode,
  findImpact,
  findSchemaConsumers,
  findSchemaPath,
  findSchemaProducers,
  searchGraph,
} from "../src/index.js";

const CLI = fileURLToPath(new URL("../bin/space-data-module.js", import.meta.url));

const type = (code, extra = {}) => ({
  schemaName: `${code}.fbs`,
  fileIdentifier: `$${code}`,
  rootTypeName: code,
  wireFormat: "flatbuffer",
  ...extra,
});
const port = (portId, types, required = true) => ({
  portId,
  required,
  acceptedTypeSets: [{ setId: portId, allowedTypes: types }],
});
const manifest = (name, pluginFamily, methods, extra = {}) => ({
  pluginId: `com.example.${name}`,
  name: `Example ${name}`,
  version: "1.2.3",
  pluginFamily,
  threadModel: "wasi-sequential",
  capabilities: ["clock"],
  methods: methods.map(([methodId, inputPorts, outputPorts]) => ({ methodId, inputPorts, outputPorts })),
  ...extra,
});

let root;
let second;
let graph;

function write(base, directory, value) {
  const folder = path.join(base, directory);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, "plugin-manifest.json"),
    typeof value === "string" ? value : JSON.stringify(value),
  );
}
const cli = (...args) => {
  const run = spawnSync(process.execPath, [CLI, "graph", ...args], { encoding: "utf8" });
  return { code: run.status, out: run.stdout, err: run.stderr };
};
const cliJson = (...args) => JSON.parse(cli(...args, "--root", root, "--json").out);

before(() => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "capability-graph-")));
  root = path.join(temp, "modules");
  second = path.join(temp, "more-modules");

  // OMM -> OEM -> CDM -> RPT is a chain. `shortcut` reads OMM in one method and
  // writes CDM in ANOTHER, so it is no step from OMM to CDM.
  write(root, "propagator/orbit", manifest("orbit", "propagator", [
    ["propagate", [port("elements", [type("OMM")])], [port("ephemeris", [type("OEM")])]],
  ], { description: "Flies element sets to an ephemeris." }));
  write(root, "analysis/screen", manifest("screen", "conjunction", [
    ["screen", [port("ephemeris", [type("OEM")]), port("sizes", [type("CAT")])], [port("message", [type("CDM")])]],
  ]));
  write(root, "exporter/report", manifest("report", "exporter", [
    ["write", [port("message", [type("CDM")])], [port("report", [type("RPT")])]],
  ]));
  write(root, "analysis/shortcut", manifest("shortcut", "analysis", [
    ["read", [port("elements", [type("OMM")])], [port("table", [type("PCE")])]],
    ["guess", [port("table", [type("PCE")])], [port("message", [type("CDM")])]],
  ]));
  write(root, "resources/panel", manifest("panel", "resources", [
    ["deploy_solar_array", [port("array", [type("PNL")])], [port("array", [type("PNL")])]],
  ], { description: "Folds a solar array out and in." }));
  // Accepts anything: states no contract, so it is never a link.
  write(root, "hostcap/sink", manifest("sink", "infrastructure", [
    ["store", [port("records", [{ acceptsAnyFlatbuffer: true }])], []],
  ]));
  // The right schema in the wrong wire format.
  write(root, "analysis/aligned", manifest("aligned", "analysis", [
    ["pack", [port("ephemeris", [type("OEM", { wireFormat: "aligned-binary", byteLength: 64, requiredAlignment: 8 })])], []],
  ]));
  write(root, "basilisk/old", manifest("old", "basilisk", [
    ["step", [port("state", [type("PVS")])], [port("state", [type("PVS")])]],
  ]));
  // None of these is a module.
  for (const skipped of [".git", "dist", "fixtures", "node_modules", "test", "tests"]) {
    write(root, `analysis/screen/${skipped}/copy`, manifest("copy", "no-such-family", []));
  }
  write(second, "dynamics/rover", manifest("rover", "dynamics", [
    ["step", [port("state", [type("PVS")])], [port("state", [type("PVS")])]],
  ]));
  graph = buildCapabilityGraph({ roots: [root, second] });
});

after(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));

test("build reads each module once, with its contract and its place in the taxonomy", () => {
  assert.deepEqual(graph.modules.map((module) => module.id), [
    "com.example.aligned", "com.example.old", "com.example.orbit", "com.example.panel",
    "com.example.report", "com.example.rover", "com.example.screen", "com.example.shortcut",
    "com.example.sink",
  ]);
  assert.deepEqual(graph.unreadable, []);
  const screen = graph.modules.find((module) => module.id === "com.example.screen");
  assert.equal(screen.path, "modules/analysis/screen");
  assert.equal(screen.version, "1.2.3");
  assert.equal(screen.threadModel, "wasi-sequential");
  assert.deepEqual(screen.capabilities, ["clock"]);
  assert.equal(screen.pluginFamily, "conjunction");
  assert.equal(screen.harnessFamily, "conjunction");
  assert.equal(screen.capabilityClass, "CONJUNCTION_ASSESSMENT");
  assert.equal(typeof screen.legacyPluginCategory, "string");
  assert.deepEqual(screen.methods[0].inputPorts[0].types[0], type("OEM"));
});

test("the same manifests give the same graph, whatever the order of the roots' overlap", () => {
  const again = buildCapabilityGraph({ roots: [root, second, path.join(root, "analysis")] });
  assert.equal(JSON.stringify(again), JSON.stringify(graph));
  assert.throws(() => buildCapabilityGraph({ roots: [] }), TypeError);
});

test("search ranks the node that holds more of the words first", () => {
  const [first] = searchGraph(graph, "solar array");
  assert.equal(first.id, "com.example.panel:deploy_solar_array");
  assert.equal(searchGraph(graph, "OEM")[0].id, "$OEM");
  assert.ok(searchGraph(graph, "conjunction").some((node) => node.id === "family:conjunction"));
  assert.equal(searchGraph(graph, "example", { limit: 2 }).length, 2);
  assert.deepEqual(searchGraph(graph, "zzzz"), []);
  assert.deepEqual(searchGraph(graph, "  "), []);
});

test("explain answers for a module, a family and a schema", () => {
  const byId = explainNode(graph, "com.example.screen");
  assert.equal(byId.kind, "module");
  assert.equal(byId.docs, "families/conjunction.html");
  assert.deepEqual(byId.consumes, ["$CAT", "$OEM"]);
  assert.deepEqual(byId.produces, ["$CDM"]);
  assert.deepEqual(explainNode(graph, "analysis/screen"), byId);
  assert.deepEqual(explainNode(graph, "modules/analysis/screen"), byId);

  const family = explainNode(graph, "family:dynamics");
  assert.equal(family.kind, "family");
  assert.deepEqual(family.modules, ["com.example.old", "com.example.rover"]);
  assert.deepEqual(family.pluginFamilies.map((member) => member.name).sort(), ["basilisk", "dynamics"]);

  const schema = explainNode(graph, "OEM.fbs");
  assert.equal(schema.id, "$OEM");
  assert.deepEqual(explainNode(graph, "$OEM"), schema);
  assert.deepEqual(schema.producers.map((entry) => entry.module), ["com.example.orbit"]);
  assert.equal(explainNode(graph, "nowhere"), null);
  assert.equal(explainNode(graph, "family:nowhere"), null);
});

test("producers and consumers match a schema exactly", () => {
  for (const name of ["$CDM", "CDM.fbs", "CDM"]) {
    assert.deepEqual(
      findSchemaProducers(graph, name).map((entry) => `${entry.module}:${entry.method}`),
      ["com.example.screen:screen", "com.example.shortcut:guess"],
    );
    assert.deepEqual(findSchemaConsumers(graph, name).map((entry) => entry.module), ["com.example.report"]);
  }
  assert.deepEqual(findSchemaConsumers(graph, "CD"), []);
  assert.ok(!findSchemaConsumers(graph, "$OMM").some((entry) => entry.module === "com.example.sink"));
});

test("compose links what fits and names what is open, mismatched, isolated or missing", () => {
  const fits = composeModules(graph, ["propagator/orbit", "analysis/screen"]);
  assert.equal(fits.ok, true);
  assert.deepEqual(fits.links, [{
    schema: "$OEM",
    from: { module: "com.example.orbit", method: "propagate", port: "ephemeris" },
    to: { module: "com.example.screen", method: "screen", port: "ephemeris" },
  }]);
  assert.deepEqual(fits.openInputs.map((input) => [input.port, input.schemas]), [
    ["elements", ["$OMM"]],
    ["sizes", ["$CAT"]],
  ]);

  const mismatch = composeModules(graph, ["propagator/orbit", "analysis/aligned"]);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.incompatible.length, 1);
  assert.match(mismatch.incompatible[0].reason, /wire format flatbuffer is not aligned-binary/);

  const wildcard = composeModules(graph, ["propagator/orbit", "hostcap/sink"]);
  assert.deepEqual(wildcard.links, []);
  assert.deepEqual(wildcard.isolated, ["com.example.orbit", "com.example.sink"]);
  assert.equal(wildcard.openInputs.find((input) => input.module === "com.example.sink").acceptsAny, true);

  const missing = composeModules(graph, ["propagator/orbit", "analysis/nowhere"]);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ["analysis/nowhere"]);
});

test("path goes in and out of one method at each step and states what else it needs", () => {
  const found = findSchemaPath(graph, "OMM.fbs", "$RPT");
  assert.equal(found.found, true);
  assert.deepEqual(found.steps.map((step) => `${step.module}:${step.method}`), [
    "com.example.orbit:propagate", "com.example.screen:screen", "com.example.report:write",
  ]);
  assert.deepEqual(found.steps[1].otherRequiredInputs, [{ port: "sizes", schemas: ["$CAT"] }]);

  // Two chains of two reach $CDM; the first by module name is given, every time.
  const tied = findSchemaPath(graph, "OMM", "CDM");
  assert.deepEqual(tied.steps.map((step) => step.module), ["com.example.orbit", "com.example.screen"]);
  assert.deepEqual(findSchemaPath(graph, "OMM", "CDM"), tied);

  assert.equal(findSchemaPath(graph, "OMM", "RPT", { maxDepth: 2 }).found, false);
  assert.equal(findSchemaPath(graph, "RPT", "OMM").found, false);
  assert.match(findSchemaPath(graph, "OMM", "ZZZ").reason, /no port in the graph carries ZZZ/);
  assert.deepEqual(findSchemaPath(graph, "OMM", "OMM"), { found: true, from: "$OMM", to: "$OMM", steps: [] });
});

test("impact counts downstream modules by hop, and stops at the depth", () => {
  const all = findImpact(graph, "propagator/orbit");
  assert.deepEqual(all.hops.map(({ hop, modules }) => [hop, modules.map((module) => module.id)]), [
    [1, ["com.example.screen"]],
    [2, ["com.example.report"]],
  ]);
  assert.equal(all.total, 2);
  assert.equal(findImpact(graph, "propagator/orbit", { depth: 1 }).total, 1);
  assert.deepEqual(
    findImpact(graph, "$OMM", { depth: 1 }).hops[0].modules.map((module) => module.id),
    ["com.example.orbit", "com.example.shortcut"],
  );
  assert.throws(() => findImpact(graph, "nowhere"), { code: "unknown-node" });
});

test("two modules with one pluginId are told apart by path, and an unclear name is refused", () => {
  const twins = path.join(path.dirname(root), "twins");
  for (const place of ["a", "b"]) write(twins, place, manifest("twin", "analysis", []));
  const pair = buildCapabilityGraph({ roots: [twins] });
  assert.deepEqual(pair.modules.map((module) => module.id), [
    "com.example.twin@twins/a", "com.example.twin@twins/b",
  ]);
  assert.equal(explainNode(pair, "a").path, "twins/a");
  assert.throws(() => explainNode(pair, "com.example.twin"), { code: "ambiguous-module" });
});

test("coverage accounts for every module, and fails on a family it does not know", () => {
  const audit = auditCoverage(graph);
  assert.equal(audit.totalModules, 9);
  assert.equal(audit.accountedModules, 9);
  assert.deepEqual(audit.unaccountedModules, []);
  assert.equal(audit.byHarnessFamily.dynamics, 2);
  assert.equal(audit.byFamily.basilisk, 1);
  assert.equal(audit.byCapabilityClass.PROPAGATION, 3);
  assert.deepEqual(audit.deprecatedModules, ["com.example.old"]);

  const broken = path.join(path.dirname(root), "broken");
  write(broken, "stranger", manifest("stranger", "wizardry", []));
  write(broken, "silent", { ...manifest("silent", "analysis", []), pluginFamily: undefined });
  write(broken, "torn", "{ not json");
  write(broken, "good", manifest("good", "catalog", []));
  const failed = auditCoverage(buildCapabilityGraph({ roots: [broken] }));
  assert.equal(failed.totalModules, 4);
  assert.equal(failed.accountedModules, 1);
  assert.deepEqual(failed.unaccountedModules.map((entry) => entry.path), [
    "broken/silent", "broken/stranger", "broken/torn",
  ]);
  const run = cli("coverage", "--root", broken);
  assert.equal(run.code, 1);
  assert.match(run.out, /^FAIL 1 of 4 module\(s\) accounted for, 3 unaccounted/);
  assert.match(run.out, /unaccounted com\.example\.stranger: .*wizardry/);
});

test("the CLI gives the API's own answers", () => {
  const one = buildCapabilityGraph({ roots: [root] });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(cliJson("search", "solar", "array"), plain(searchGraph(one, "solar array")));
  assert.deepEqual(cliJson("search", "example", "--limit", "2"), plain(searchGraph(one, "example", { limit: 2 })));
  assert.deepEqual(cliJson("explain", "analysis/screen"), plain(explainNode(one, "analysis/screen")));
  assert.deepEqual(cliJson("explain", "family:resources"), plain(explainNode(one, "family:resources")));
  assert.deepEqual(cliJson("producers", "$OEM"), plain(findSchemaProducers(one, "$OEM")));
  assert.deepEqual(cliJson("consumers", "OEM.fbs"), plain(findSchemaConsumers(one, "$OEM")));
  assert.deepEqual(
    cliJson("compose", "propagator/orbit", "analysis/screen"),
    plain(composeModules(one, ["propagator/orbit", "analysis/screen"])),
  );
  assert.deepEqual(cliJson("path", "OMM", "RPT"), plain(findSchemaPath(one, "OMM", "RPT")));
  assert.deepEqual(cliJson("impact", "propagator/orbit", "--depth", "1"), plain(findImpact(one, "propagator/orbit", { depth: 1 })));
  assert.deepEqual(cliJson("coverage"), plain(auditCoverage(one)));
});

test("the CLI reads several roots, prints plain text, and says by exit code whether it found an answer", () => {
  const covered = cli("coverage", "--root", root, "--root", second);
  assert.equal(covered.code, 0, covered.err);
  assert.match(covered.out, /^PASS 9 of 9 module\(s\) accounted for, 0 unaccounted/);
  assert.match(covered.out, /NOTE com\.example\.old still declares the deprecated basilisk family/);

  const chain = cli("path", "OMM.fbs", "RPT.fbs", "--root", root);
  assert.equal(chain.code, 0);
  assert.match(chain.out, /\$OMM -> \$RPT: 3 module\(s\)/);
  assert.match(chain.out, /also needs sizes \[\$CAT\]/);

  assert.equal(cli("path", "RPT", "OMM", "--root", root).code, 1);
  assert.equal(cli("search", "zzzz", "--root", root).code, 1);
  assert.equal(cli("compose", "propagator/orbit", "analysis/aligned", "--root", root).code, 1);

  const empty = path.join(path.dirname(root), "empty");
  fs.mkdirSync(empty);
  assert.equal(cli("coverage", "--root", empty).code, 1, "no modules is not a pass");

  for (const args of [["path", "OMM"], ["explain", "nowhere"], ["path", "OMM", "RPT", "--depth", "0"], ["coverage", "--roots", root]]) {
    const run = cli(...args, "--root", root);
    assert.notEqual(run.code, 0, args.join(" "));
    assert.notEqual(run.err, "", args.join(" "));
  }
  assert.notEqual(cli("nonsense").code, 0);
  const help = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
  assert.match(help.stdout, /space-data-module graph coverage/);
});
