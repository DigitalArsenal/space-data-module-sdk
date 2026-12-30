#!/usr/bin/env node
import { readGuestLinkLibraries } from "../src/compiler/guestLinkLibraries.js";

import path from "node:path";
import process from "node:process";
import { readFile, writeFile } from "node:fs/promises";

import {
  compileModuleFromSource,
  protectModuleArtifact,
} from "../src/compiler/index.js";
import {
  loadComplianceConfig,
  loadManifestFromFile,
  resolveManifestFiles,
  validateArtifactWithStandards,
  validateManifestWithStandards,
} from "../src/compliance/index.js";
import { bytesToBase64 } from "../src/utils/encoding.js";
import {
  signModuleArtifact,
  verifyModuleArtifact,
} from "../src/bundle/signing.js";
import {
  checkFlowProgram,
  compileFlowProgram,
  loadFlowDocument,
  resolveFlowDependencies,
} from "../src/flow/flowCompiler.js";

const HELP_FLAGS = new Set(["--help", "-h"]);

async function main(argv) {
  const [command, ...rest] = argv;
  // `<command> --help` prints help and exits 0 for every command; init has its own page.
  if (command && !HELP_FLAGS.has(command) && rest.some((arg) => HELP_FLAGS.has(arg))) {
    if (command === "init") await printInitUsage();
    else printUsage();
    return 0;
  }
  switch (command) {
    case "check":
      return runCheck(rest);
    case "compile":
      return runCompile(rest);
    case "init":
      return runInit(rest);
    case "flow":
      return runFlow(rest);
    case "graph":
      return runGraph(rest);
    case "parity":
      return runParity(rest);
    case "parity-gate":
      return runParityGateCommand(rest);
    case "conformance":
      return runConformanceCommand(rest);
    case "protect":
      return runProtect(rest);
    case "sign":
      return runSign(rest);
    case "verify":
      return runVerify(rest);
    case "help":
    case "--help":
    case "-h":
      printUsage();
      return 0;
    default:
      printUsage();
      return command ? 1 : 0;
  }
}

function parseArgs(argv) {
  const options = {
    json: false,
    singleFileBundle: false,
    repoRoot: process.cwd(),
    manifestPath: null,
    wasmPath: null,
    sourcePath: null,
    language: "c",
    outputPath: null,
    recipientPublicKeyHex: null,
    mnemonic: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    switch (value) {
      case "--json":
        options.json = true;
        break;
      case "--single-file-bundle":
        options.singleFileBundle = true;
        break;
      case "--repo-root":
        options.repoRoot = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--manifest":
        options.manifestPath = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--wasm":
        options.wasmPath = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--thread-model":
        options.threadModel = requireValue(argv, ++index, value);
        break;
      case "--prebuilt-libraries":
        options.prebuiltLibrariesPath = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--source":
        options.sourcePath = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--language":
        options.language = requireValue(argv, ++index, value);
        break;
      case "--out":
        options.outputPath = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--family":
        options.family = requireValue(argv, ++index, value);
        break;
      case "--name":
        options.name = requireValue(argv, ++index, value);
        break;
      case "--plugin-id":
        options.pluginId = requireValue(argv, ++index, value);
        break;
      case "--force":
        options.force = true;
        break;
      case "--recipient-public-key":
        options.recipientPublicKeyHex = requireValue(argv, ++index, value);
        break;
      case "--mnemonic":
        options.mnemonic = requireValue(argv, ++index, value);
        break;
      case "--deps":
        options.depsPath = requireValue(argv, ++index, value);
        break;
      case "--key":
        options.keyPath = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--trusted":
        options.trustedKeys = requireValue(argv, ++index, value);
        break;
      case "--require-signature":
        options.requireSignature = true;
        break;
      case "--scope":
        options.signatureScope = requireValue(argv, ++index, value);
        break;
      case "--fixture":
        options.fixturePath = path.resolve(requireValue(argv, ++index, value));
        break;
      case "--lanes":
        options.lanes = requireValue(argv, ++index, value)
          .split(",")
          .map((lane) => lane.trim())
          .filter(Boolean);
        break;
      case "--timeout-sec":
        options.timeoutMs =
          Number(requireValue(argv, ++index, value)) * 1000;
        break;
      case "--self-test-divergence":
        options.injectDivergence = requireValue(argv, ++index, value);
        break;
      case "--chrome-binary":
        options.chromeBinary = requireValue(argv, ++index, value);
        break;
      case "--wasmedge-binary":
        options.wasmedgeBinary = requireValue(argv, ++index, value);
        break;
      case "--docker-platform":
        options.dockerPlatform = requireValue(argv, ++index, value);
        break;
      case "--allow-single-lane":
        options.allowSingleLane = true;
        break;
      case "--stack-size":
        options.stackSize = Number(requireValue(argv, ++index, value));
        break;
      case "--allow-test-signer":
        options.allowTestSigner = true;
        break;
      case "--gate-manifest":
        options.gateManifestPath = path.resolve(
          requireValue(argv, ++index, value),
        );
        break;
      case "--artifact": {
        // --artifact <id>=<path>[:<surface>] — inject an artifact owned by
        // another repo (e.g. a decrypted closed rf-* module) WITHOUT this repo
        // depending on that checkout.
        const spec = requireValue(argv, ++index, value);
        const eq = spec.indexOf("=");
        if (eq < 1) {
          throw new Error(`--artifact expects <id>=<path>[:<surface>], got "${spec}"`);
        }
        const id = spec.slice(0, eq);
        const rest = spec.slice(eq + 1);
        const colon = rest.lastIndexOf(":");
        const hasSurface = colon > 0 && !rest.slice(colon + 1).includes("/");
        options.extraArtifacts = options.extraArtifacts ?? [];
        options.extraArtifacts.push({
          id,
          path: path.resolve(hasSurface ? rest.slice(0, colon) : rest),
          surface: hasSurface ? rest.slice(colon + 1) : "module",
        });
        break;
      }
      case "--artifact-lanes": {
        // --artifact-lanes <id>=<lane,lane> — the GATE'S claim about which
        // lanes an artifact owes evidence on. Without this the strongest of the
        // three scoping rules ("the artifact does not pick its examiners") was
        // reachable only from a gate manifest file, i.e. never for the
        // cross-repo artifacts injected with --artifact, which are exactly the
        // ones whose declarations this repo does not own.
        const spec = requireValue(argv, ++index, value);
        const eq = spec.indexOf("=");
        if (eq < 1) {
          throw new Error(
            `--artifact-lanes expects <id>=<lane,lane>, got "${spec}"`,
          );
        }
        options.expectedLanesById = options.expectedLanesById ?? {};
        options.expectedLanesById[spec.slice(0, eq)] = spec
          .slice(eq + 1)
          .split(",")
          .map((lane) => lane.trim())
          .filter(Boolean);
        break;
      }
      case "--require-native-wasmedge":
        options.requireNativeWasmEdge = true;
        break;
      case "--expect-fail":
        options.expectFailure = true;
        break;
      default:
        throw new Error(`Unknown argument: ${value}`);
    }
  }

  return options;
}

function requireValue(argv, index, flagName) {
  const value = argv[index];
  if (!value) {
    throw new Error(`${flagName} requires a value.`);
  }
  return value;
}

function printUsage() {
  console.log(`Usage:
  space-data-module check --repo-root .
  space-data-module check --manifest ./manifest.json --wasm ./dist/module.wasm
  space-data-module compile --manifest ./manifest.json --source ./src/module.c --out ./dist/module.wasm [--prebuilt-libraries ./dist/guest-link/metadata.json] [--thread-model wasi-sequential]
  space-data-module init --family propagator --name my-propagator
  space-data-module init --family data-source --name my-source
  space-data-module init --family data-source --name my-source --out ./data-source/my-source [--plugin-id com.example.data-source.my-source] [--force] [--json]
  space-data-module init --family data-proxy --name my-source              (an external source served by pass-through)
  space-data-module init --family rf-decoder --name my-decoder             (RF & protocol decoder: $IQC / $TMF -> $RFO / $TMF / $XTC)
  space-data-module init --help                                          (families with a template, defaults, what a scaffold holds)
  space-data-module parity --wasm ./dist/isomorphic/module.wasm --fixture ./fixtures/parity/basic.json
  space-data-module parity --wasm ./dist/isomorphic/module.wasm --fixture ./f.json --lanes browser,wasmedge,docker-wasmedge [--json]
  space-data-module parity ... --self-test-divergence docker-wasmedge   (fire drill: prove the diff fails loudly)
  space-data-module parity-gate                                          (THE isomorphism acceptance gate: certified artifact set x real lanes)
  space-data-module parity-gate --artifact rf-fspl=./dist/isomorphic/module.wasm:module --json
  space-data-module parity-gate --gate-manifest ./parity/negative-control.json --expect-fail   (prove the gate can fail)
  space-data-module conformance propagator --artifact ./dist/isomorphic/module.wasm             (official-harness conformance: WASM artifacts only)
  space-data-module conformance propagator --artifact ./dist/isomorphic/module.wasm --vectors ./vectors/vectors.json --json
  space-data-module conformance propagator --self-test                                          (must exit 0 BY failing: planted defects all caught)
  space-data-module conformance estimation --evidence ./conformance/estimation-evidence.json    (evaluates Tier 0/A/B/C evidence and exact edit sets)
  space-data-module conformance estimation --evidence ./conformance/estimation-evidence.json --json
  space-data-module conformance estimation --self-test                                          (proves EKF/UKF alias, runtime divergence, and placeholder OCM are caught)
  space-data-module flow check ./flows/my.flow.json --deps ./modules-root
  space-data-module flow compile ./flows/my.flow.json --deps ./modules-root [--out ./flows/my/dist] [--stack-size <bytes>] [--allow-test-signer]
  space-data-module graph search "solar array" --root ./modules [--root ./more-modules] [--limit 20] [--json]   (offline: reads plugin-manifest.json files only)
  space-data-module graph explain <module|family:<id>|schema> --root ./modules        (e.g. analysis/reentry, family:dynamics, OEM.fbs)
  space-data-module graph producers <schema> --root ./modules                         (OEM.fbs, OEM or '$OEM'; also: graph consumers <schema>)
  space-data-module graph compose <module> <module>... --root ./modules               (typed port links, open inputs, mismatches)
  space-data-module graph path <from-schema> <to-schema> --root ./modules [--depth 6] (shortest module chain)
  space-data-module graph impact <module|schema> --root ./modules [--depth 3]         (downstream consumers by hop)
  space-data-module graph coverage --root ./modules                                   (exit 1 unless every module's family has a page)
  space-data-module protect --manifest ./manifest.json --wasm ./dist/module.wasm --json
  space-data-module protect --manifest ./manifest.json --wasm ./dist/module.wasm --recipient-public-key <1216-byte X25519+ML-KEM-768 hex> --out ./dist/module.wasm.enc
  space-data-module protect --manifest ./manifest.json --wasm ./dist/module.wasm --single-file-bundle --out ./dist/module.bundle.wasm
  space-data-module sign --wasm ./dist/module.wasm --key ./test/support/dev-module-signing-keypair.json [--out ./dist/module.signed.wasm]
  space-data-module verify --wasm ./dist/module.wasm --trusted <pubKeyHex[,pubKeyHex...]> [--require-signature]
  space-data-module verify --wasm ./dist/module.wasm --key ./test/support/dev-module-signing-keypair.json
`);
}

async function printInitUsage() {
  const { listScaffoldFamilies } = await import("../src/scaffold/index.js");
  console.log(`Usage:
  space-data-module init --family <family> --name <module-name> [--out <dir>] [--plugin-id <id>] [--force] [--json]

Scaffolds a module from templates/<family>-module/ in this SDK.

  --family     one of: ${listScaffoldFamilies().join(", ")} (an unknown family fails; there is no generic template)
  --name       lowercase kebab-case module name, e.g. dsn-now-source
  --out        output directory (default ./<name>); it must be empty unless --force
  --plugin-id  default com.digitalarsenal.<family>.<name>, the space-data-network-modules
               convention for a module at <family>/<name>/
  --force      scaffold into a non-empty directory
  --json       print the result as JSON

The data-source, data-proxy and rf-decoder templates name their package
@digitalarsenal/sdn-module-<family>-<name> and pin exact versions (this SDK, and the
spacedatastandards.org and flatbuffers releases current when this SDK was released). data-source
and data-proxy carry their flows: data-source its ingest flow (flows/<name>-ingest.flow.json),
data-proxy its pass-through flow (flows/<name>-proxy.flow.json, mounted at
/api/v1/source/<name>/records) and its probe-timer flow (flows/<name>-probe.flow.json). An external
third-party source is a data-proxy unless its records must be held on the node (docs/data-proxy.md).
The rf-decoder template declares zero ambient I/O capabilities, accepts canonical $IQC / $TMF
records with typed ModuleConfig (MCFG), emits $RFO / $TMF / $XTC records, and ships a deterministic
SigMF + CCSDS 132.0-B-2 browser/WasmEdge fixture harness (tests/e2e_sigmf_fixture.mjs).
`);
}

function printReport(report) {
  console.log(`${report.ok ? "PASS" : "FAIL"} ${report.sourceName}`);
  for (const issue of report.issues) {
    console.log(
      `  ${issue.severity.toUpperCase()} ${issue.code}: ${issue.message}`,
    );
  }
  if (report.issues.length === 0) {
    console.log("  No issues found.");
  }
}

// space-data-module graph <subcommand> [args] [--root <dir>...] [--depth N] [--limit N] [--json]
// (docs/capability-graph.md)
const GRAPH_ARGUMENTS = {
  search: "<words>",
  explain: "<module|family:<id>|schema>",
  producers: "<schema>",
  consumers: "<schema>",
  compose: "<module> <module>...",
  path: "<from-schema> <to-schema>",
  impact: "<module|schema>",
  coverage: "",
};

function parseGraphArgs(argv) {
  const options = { roots: [], positionals: [], json: false };
  const wholeNumber = (value, flag) => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1) {
      throw new Error(`${flag} expects a whole number of 1 or more, got "${value}".`);
    }
    return number;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--json") options.json = true;
    else if (value === "--root") options.roots.push(requireValue(argv, ++index, value));
    else if (value === "--depth") options.depth = wholeNumber(requireValue(argv, ++index, value), value);
    else if (value === "--limit") options.limit = wholeNumber(requireValue(argv, ++index, value), value);
    else if (value.startsWith("--")) throw new Error(`Unknown argument: ${value}`);
    else options.positionals.push(value);
  }
  if (options.roots.length === 0) options.roots.push(process.cwd());
  return options;
}

async function runGraph(argv) {
  const [subcommand, ...rest] = argv;
  if (!Object.hasOwn(GRAPH_ARGUMENTS, subcommand ?? "")) {
    printUsage();
    return 1;
  }
  const { roots, positionals, json, depth, limit } = parseGraphArgs(rest);
  const wanted = { compose: positionals.length >= 2, coverage: positionals.length === 0, path: positionals.length === 2, search: positionals.length >= 1 };
  if (!(wanted[subcommand] ?? positionals.length === 1)) {
    throw new Error(`Usage: space-data-module graph ${subcommand} ${GRAPH_ARGUMENTS[subcommand]} [--root <dir>...]`);
  }

  const api = await import("../src/graph/capabilityGraph.js");
  const graph = api.buildCapabilityGraph({ roots });
  const print = (result, lines) =>
    console.log(json ? JSON.stringify(result, null, 2) : lines().join("\n"));
  const at = ({ module, method, port }) => `${module}:${method}.${port}`;
  const first = positionals[0];

  switch (subcommand) {
    case "search": {
      const results = api.searchGraph(graph, positionals.join(" "), { limit });
      print(results, () =>
        results.length
          ? results.map((node) => `${node.kind.padEnd(7)} ${node.id}  ${node.title}`)
          : ["No match."],
      );
      return results.length ? 0 : 1;
    }
    case "explain": {
      const node = api.explainNode(graph, first);
      if (!node) throw new Error(`"${first}" is not a module, family or schema in the graph.`);
      // The contract is nested: one readable form serves both outputs.
      console.log(JSON.stringify(node, null, 2));
      return 0;
    }
    case "producers":
    case "consumers": {
      const find = subcommand === "producers" ? api.findSchemaProducers : api.findSchemaConsumers;
      const ports = find(graph, first);
      print(ports, () => (ports.length ? ports.map(at) : [`No ${subcommand} of ${first}.`]));
      return ports.length ? 0 : 1;
    }
    case "compose": {
      const result = api.composeModules(graph, positionals);
      print(result, () => [
        `${result.ok ? "PASS" : "FAIL"} ${result.modules.length} module(s), ${result.links.length} link(s)`,
        ...result.missing.map((id) => `  missing ${id}`),
        ...result.isolated.map((id) => `  isolated ${id}`),
        ...result.incompatible.map((entry) => `  incompatible ${entry.schema} ${at(entry.from)} -> ${at(entry.to)}: ${entry.reason}`),
        ...result.links.map((link) => `  link ${link.schema} ${at(link.from)} -> ${at(link.to)}`),
        ...result.openInputs.map((input) => `  open ${input.required ? "required" : "optional"} ${at(input)} [${input.acceptsAny ? "any" : input.schemas.join(", ")}]`),
      ]);
      return result.ok ? 0 : 1;
    }
    case "path": {
      const result = api.findSchemaPath(graph, first, positionals[1], { maxDepth: depth });
      print(result, () =>
        result.found
          ? [
              `${result.from} -> ${result.to}: ${result.steps.length} module(s)`,
              ...result.steps.map((step) => {
                const needs = step.otherRequiredInputs.map((input) => `${input.port} [${input.schemas.join(", ")}]`);
                return `  ${step.consumes} -> ${step.module}:${step.method} -> ${step.produces}${needs.length ? `  (also needs ${needs.join(", ")})` : ""}`;
              }),
            ]
          : [`${result.from} -> ${result.to}: ${result.reason}`],
      );
      return result.found ? 0 : 1;
    }
    case "impact": {
      const result = api.findImpact(graph, first, { depth });
      print(result, () => [
        `${result.target.id}: ${result.total} module(s) within ${result.depth} hop(s)`,
        ...result.hops.flatMap(({ hop, modules }) => modules.map((module) => `  ${hop} ${module.id}  via ${module.via.join(", ")}`)),
      ]);
      return 0;
    }
    default: {
      const audit = api.auditCoverage(graph);
      const counts = (title, record) => [`${title}:`, ...Object.entries(record).map(([key, count]) => `  ${String(count).padStart(4)} ${key}`)];
      const ok = audit.totalModules > 0 && audit.unaccountedModules.length === 0;
      print(audit, () => [
        `${ok ? "PASS" : "FAIL"} ${audit.accountedModules} of ${audit.totalModules} module(s) accounted for, ${audit.unaccountedModules.length} unaccounted`,
        ...audit.unaccountedModules.map((entry) => `  unaccounted ${entry.id ?? entry.path}: ${entry.reason}`),
        ...counts("By pluginFamily", audit.byFamily),
        ...counts("By harness family", audit.byHarnessFamily),
        ...counts("By $CCT capability class", audit.byCapabilityClass),
        ...audit.deprecatedModules.map((id) => `NOTE ${id} still declares the deprecated basilisk family; use dynamics`),
      ]);
      return ok ? 0 : 1;
    }
  }
}

// space-data-module flow check|compile <flow.json> [--deps <path>] [--out <dir>]
async function runFlow(argv) {
  const [subcommand, ...rest] = argv;
  if (subcommand !== "check" && subcommand !== "compile") {
    printUsage();
    return 1;
  }
  const positionals = rest.filter((value) => !value.startsWith("--"));
  const flags = [];
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index];
    if (!value.startsWith("--")) continue;
    flags.push(value);
    if (value !== "--json" && rest[index + 1] !== undefined) {
      flags.push(rest[++index]);
    }
  }
  const flowPath = positionals[0] ? path.resolve(positionals[0]) : null;
  if (!flowPath) {
    throw new Error(`flow ${subcommand} requires a <flow.json> path.`);
  }
  const options = parseArgs(flags);

  const flow = await loadFlowDocument(flowPath);
  const dependencies = await resolveFlowDependencies({
    depsPath: options.depsPath ?? path.dirname(flowPath),
  });

  if (subcommand === "check") {
    const check = checkFlowProgram({ flow, dependencies });
    if (options.json) {
      console.log(JSON.stringify(check, null, 2));
    } else {
      console.log(`${check.ok ? "PASS" : "FAIL"} ${flowPath}`);
      for (const issue of check.issues) {
        console.log(`  ${issue.severity.toUpperCase()} ${issue.code}: ${issue.message}`);
      }
      console.log(`  capabilities: [${check.capabilities.join(", ")}]`);
      console.log(`  runtimeTargets: [${(check.runtimeTargets ?? []).join(", ")}]`);
      for (const node of check.nodes) {
        console.log(`  node ${node.nodeId}: ${node.pluginId}:${node.methodId} (${node.dispatchModel})`);
      }
      for (const component of check.componentDependencies) {
        console.log(
          `  component ${component.pluginId}${component.minVersion ? `@${component.minVersion}` : ""}` +
            `${component.resolved ? "" : " (unresolved)"}`,
        );
      }
    }
    return check.ok ? 0 : 1;
  }

  const outDir =
    options.outputPath ??
    path.join(
      path.dirname(flowPath),
      path.basename(flowPath).replace(/\.flow\.json$/, "").replace(/\.json$/, ""),
      "dist",
    );
  const result = await compileFlowProgram({
    flow,
    dependencies,
    outDir,
    flowSourcePath: flowPath,
    allowTestSigner: options.allowTestSigner === true,
    ...(options.stackSize !== undefined ? { stackSize: options.stackSize } : {}),
  });
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          outDir,
          outputs: result.outputs,
          capabilities: result.check.capabilities,
          artifact: result.artifact,
          report: result.report,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Wrote ${result.outputs.moduleWasmPath}`);
    console.log(`  capabilities: [${result.check.capabilities.join(", ")}]`);
    console.log(
      `  runtimeTargets: [${(result.manifest?.runtimeTargets ?? result.check.runtimeTargets ?? []).join(", ")}]`,
    );
    for (const node of result.check.nodes) {
      console.log(`  node ${node.nodeId}: ${node.pluginId}:${node.methodId} (${node.dispatchModel})`);
    }
    for (const issue of result.check.warnings) {
      console.log(`  WARNING ${issue.code}: ${issue.message}`);
    }
    printReport(result.report);
  }
  return result.report.ok ? 0 : 1;
}

// space-data-module parity --wasm <module.wasm> --fixture <fixture.json>
//   [--lanes browser,wasmedge,docker-wasmedge] [--json] [--timeout-sec N]
//   [--self-test-divergence <lane>] [--chrome-binary|--wasmedge-binary <bin>]
//   [--docker-platform <p>] [--allow-single-lane]
//
// ONE module.wasm, three runtimes, byte-identical behavior. Exit 0 only when
// every lane × thread-count run matches; any divergence, missing lane, or
// WasmEdge pin drift exits non-zero with a per-case mismatch report.
async function runParity(argv) {
  const options = parseArgs(argv);
  if (!options.wasmPath || !options.fixturePath) {
    throw new Error("parity requires --wasm and --fixture.");
  }
  const { runParityHarness, formatParityReport } = await import(
    "../src/testing/parityHarness.js"
  );
  const report = await runParityHarness({
    wasmPath: options.wasmPath,
    fixturePath: options.fixturePath,
    lanes: options.lanes,
    timeoutMs: options.timeoutMs,
    injectDivergence: options.injectDivergence,
    chromeBinary: options.chromeBinary,
    wasmedgeBinary: options.wasmedgeBinary,
    dockerPlatform: options.dockerPlatform,
    allowSingleLane: options.allowSingleLane === true,
    log: (line) => console.error(line),
  });
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const text = formatParityReport(report);
    if (report.ok) {
      console.log(text);
    } else {
      console.error(text);
    }
  }
  return report.ok ? 0 : 2;
}

// space-data-module conformance <family> --artifact ./dist/isomorphic/module.wasm
//   [--vectors ./vectors/vectors.json] [--json]
//   [--leak-warmup N] [--leak-cycles N] [--leak-entities N]
// space-data-module conformance <family> --self-test    (must exit 0 BY failing)
//
// The official-harness conformance runner (finding
// graph/findings/official-harness-shapes.md §5): WASM artifacts ONLY, family-
// dispatched, shipped with its own negative control. PASS / PASS-WITH-GAPS
// exit 0 (gaps are named); FAIL exits 1. The self-test runs the suite against
// mock propagators with planted defects — one per real defect class the
// finding documented — and exits 0 only when every defect is CAUGHT.
async function runConformanceCommand(argv) {
  const [family, ...rest] = argv;
  if (!family || family.startsWith("--")) {
    throw new Error(
      "conformance requires a family argument, e.g. `space-data-module conformance propagator ...`",
    );
  }
  const options = { json: false, selfTest: false, leak: {} };
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index];
    switch (value) {
      case "--artifact":
      case "--wasm":
        options.artifactPath = path.resolve(requireValue(rest, ++index, value));
        break;
      case "--vectors":
        options.vectorsPath = path.resolve(requireValue(rest, ++index, value));
        break;
      case "--evidence":
        options.evidencePath = path.resolve(requireValue(rest, ++index, value));
        break;
      case "--json":
        options.json = true;
        break;
      case "--self-test":
        options.selfTest = true;
        break;
      case "--leak-warmup":
        options.leak.warmupCycles = Number(requireValue(rest, ++index, value));
        break;
      case "--leak-cycles":
        options.leak.measureCycles = Number(requireValue(rest, ++index, value));
        break;
      case "--leak-entities":
        options.leak.entities = Number(requireValue(rest, ++index, value));
        break;
      default:
        throw new Error(`conformance: unknown flag ${value}`);
    }
  }

  const conformance = await import("../src/conformance/index.js");

  if (options.selfTest) {
    const outcome = family === "propagator"
      ? await conformance.runPropagatorSelfTest()
      : family === "estimation"
        ? await conformance.runEstimationSelfTest()
        : (() => { throw new conformance.UnknownConformanceFamilyError(family); })();
    if (options.json) {
      console.log(JSON.stringify(outcome, null, 2));
    } else {
      if (family === "propagator") {
        console.log(conformance.formatSelfTestReport(outcome));
      } else {
        console.log(`estimation conformance self-test — ${outcome.ok ? "PASS" : "FAIL"}`);
        for (const control of outcome.controls) {
          console.log(`  [${control.caught ? "PASS" : "FAIL"}] ${control.id}`);
        }
      }
    }
    return outcome.ok ? 0 : 1;
  }

  if (family === "estimation" && !options.evidencePath) {
    throw new Error("estimation conformance requires --evidence <receipt.json>.");
  }
  if (family !== "estimation" && !options.artifactPath) {
    throw new Error("conformance requires --artifact <module.wasm> (or --self-test).");
  }
  const report = await conformance.runConformance({
    family,
    artifactPath: options.artifactPath,
    vectorsPath: options.vectorsPath,
    evidencePath: options.evidencePath,
    leak: options.leak,
  });
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const text = conformance.formatConformanceReport(report);
    if (report.verdict === "FAIL") {
      console.error(text);
    } else {
      console.log(text);
    }
  }
  return report.verdict === "FAIL" ? 1 : 0;
}

// space-data-module parity-gate [--gate-manifest ./parity/gate.json]
//   [--artifact <id>=<path>[:<surface>]] [--lanes ...] [--json]
//   [--require-native-wasmedge] [--expect-fail] [--timeout-sec N]
//
// THE acceptance gate for tri-runtime isomorphism: every artifact in the
// certified set is really instantiated under the pinned WasmEdge AND in a real
// headless Chrome behind COOP/COEP, its import set is classified against the
// declared host contract, and command-profile artifacts are additionally
// byte-diffed across lanes and thread counts.
//
// Exit 0 only when every artifact satisfies the contract in every lane and no
// behavioral divergence is found. `--expect-fail` inverts the verdict: it is
// how the negative control (a known-bad artifact) proves the gate can fail.
async function runParityGateCommand(argv) {
  const options = parseArgs(argv);
  const { runParityGate, formatGateReport, gateReceiptDigest } = await import(
    "../src/testing/parityGate.js"
  );
  const report = await runParityGate({
    manifestPath: options.gateManifestPath,
    extraArtifacts: (options.extraArtifacts ?? []).map((artifact) => ({
      ...artifact,
      ...(options.expectedLanesById?.[artifact.id]
        ? { expectedLanes: options.expectedLanesById[artifact.id] }
        : {}),
    })),
    expectedLanesById: options.expectedLanesById,
    lanes: options.lanes,
    timeoutMs: options.timeoutMs,
    chromeBinary: options.chromeBinary,
    wasmedgeBinary: options.wasmedgeBinary,
    dockerPlatform: options.dockerPlatform,
    requireNativeWasmEdge: options.requireNativeWasmEdge === true,
    log: (line) => console.error(line),
  });
  if (options.json) {
    console.log(
      JSON.stringify({ ...report, receiptDigest: gateReceiptDigest(report) }, null, 2),
    );
  } else {
    const text = formatGateReport(report);
    if (report.ok) console.log(text);
    else console.error(text);
  }

  if (options.expectFailure) {
    if (report.ok) {
      console.error(
        "NEGATIVE CONTROL BROKEN: --expect-fail was set and the gate PASSED. " +
          "A gate that cannot fail on a known-bad artifact is not a gate.",
      );
      return 3;
    }
    console.error(
      `negative control OK: gate failed as required (${report.failures.length} failure(s), kinds: ${[...new Set(report.failures.map((f) => f.kind))].join(", ")}).`,
    );
    return 0;
  }
  return report.ok ? 0 : 2;
}

async function runCheck(argv) {
  const options = parseArgs(argv);
  if (options.manifestPath) {
    const manifest = await loadManifestFromFile(options.manifestPath);
    const report = options.wasmPath
      ? await validateArtifactWithStandards({
          manifest,
          manifestPath: options.manifestPath,
          wasmPath: options.wasmPath,
        })
      : await validateManifestWithStandards(manifest, {
          sourceName: options.manifestPath,
        });
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printReport(report);
    }
    return report.ok ? 0 : 1;
  }

  const manifestPaths = await resolveManifestFiles(options.repoRoot);
  if (manifestPaths.length === 0) {
    const loadedConfig = await loadComplianceConfig(options.repoRoot);
    if (loadedConfig?.config?.allowEmpty === true) {
      if (!options.json) {
        console.log(
          `No manifests configured under ${options.repoRoot}; allowEmpty=true so the check passes.`,
        );
      }
      return 0;
    }
    console.error(`No manifest.json files found under ${options.repoRoot}`);
    return 1;
  }
  const reports = [];
  for (const manifestPath of manifestPaths) {
    const manifest = await loadManifestFromFile(manifestPath);
    reports.push(
      await validateManifestWithStandards(manifest, { sourceName: manifestPath }),
    );
  }
  if (options.json) {
    console.log(JSON.stringify(reports, null, 2));
  } else {
    reports.forEach(printReport);
  }
  return reports.every((report) => report.ok) ? 0 : 1;
}

async function runCompile(argv) {
  const options = parseArgs(argv);
  if (!options.manifestPath || !options.sourcePath || !options.outputPath) {
    throw new Error("compile requires --manifest, --source, and --out.");
  }
  const manifest = await loadManifestFromFile(options.manifestPath);
  const sourceCode = await readFile(options.sourcePath, "utf8");
  const prebuiltLibraries = options.prebuiltLibrariesPath
    ? await readGuestLinkLibraries({
        guestLinkDir: path.dirname(options.prebuiltLibrariesPath),
        metadata: JSON.parse(await readFile(options.prebuiltLibrariesPath, "utf8")),
      }, manifest.pluginId)
    : undefined;
  const result = await compileModuleFromSource({
    manifest,
    prebuiltLibraries,
    threadModel: options.threadModel,
    sourceCode,
    language: options.language,
    outputPath: options.outputPath,
  });
  await writeFile(options.outputPath, result.wasmBytes);
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          outputPath: options.outputPath,
          manifestWarnings: result.manifestWarnings,
          report: result.report,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Wrote ${options.outputPath}`);
    result.manifestWarnings.forEach((warning) =>
      console.log(`  WARNING ${warning}`),
    );
    printReport(result.report);
  }
  return result.report.ok ? 0 : 1;
}

// space-data-module init --family <propagator|data-source|data-proxy|rf-decoder|...> --name <module-name>
//   [--out <dir>] [--plugin-id <id>] [--force] [--json]
//
// Scaffolds a new SDN WASM module skeleton from templates/<family>-module/.
// An unrecognized --family FAILS LOUDLY (see src/scaffold/index.js) — there
// is no generic fallback template.
async function runInit(argv) {
  const options = parseArgs(argv);
  if (!options.family) {
    throw new Error("init requires --family <family> (e.g. --family propagator).");
  }
  if (!options.name) {
    throw new Error("init requires --name <module-name>.");
  }
  const { scaffoldModule } = await import("../src/scaffold/index.js");
  const result = await scaffoldModule({
    family: options.family,
    name: options.name,
    outDir: options.outputPath ?? undefined,
    pluginId: options.pluginId,
    force: options.force === true,
  });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `Scaffolded ${result.family} module "${result.name}" into ${result.outDir}`,
    );
    console.log(`  pluginId=${result.pluginId}`);
    for (const file of result.files) {
      console.log(`  created ${file}`);
    }
  }
  return result.ok ? 0 : 1;
}

async function runProtect(argv) {
  const options = parseArgs(argv);
  if (!options.manifestPath || !options.wasmPath) {
    throw new Error("protect requires --manifest and --wasm.");
  }
  const manifest = await loadManifestFromFile(options.manifestPath);
  const wasmBytes = new Uint8Array(await readFile(options.wasmPath));
  const result = await protectModuleArtifact({
    manifest,
    wasmBytes,
    recipientPublicKeyHex: options.recipientPublicKeyHex,
    mnemonic: options.mnemonic,
    singleFileBundle: options.singleFileBundle,
  });
  if (options.outputPath) {
    await writeFile(
      options.outputPath,
      result.bundledWasmBytes ?? result.protectedArtifactBytes,
    );
  }
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`artifactId=${result.payload.artifactId}`);
    console.log(`signingPublicKeyHex=${result.signingPublicKeyHex}`);
    console.log(`encrypted=${result.encrypted}`);
    console.log(`wasmBase64Length=${bytesToBase64(wasmBytes).length}`);
    console.log(`protectedArtifactBytes=${result.protectedArtifactBytes.length}`);
    if (options.singleFileBundle && result.bundledWasmBytes) {
      console.log(`singleFileBundle=true`);
      console.log(`bundledWasmBytes=${result.bundledWasmBytes.length}`);
    }
    if (options.outputPath) {
      console.log(`outputPath=${options.outputPath}`);
    }
  }
  return 0;
}

async function runSign(argv) {
  const options = parseArgs(argv);
  if (!options.wasmPath || !options.keyPath) {
    throw new Error("sign requires --wasm and --key <keypair.json>.");
  }
  const keypair = JSON.parse(await readFile(options.keyPath, "utf8"));
  if (!keypair.privateKeySeedHex) {
    throw new Error("key file must contain privateKeySeedHex.");
  }
  const wasmBytes = new Uint8Array(await readFile(options.wasmPath));
  const result = await signModuleArtifact(wasmBytes, {
    privateKeySeedHex: keypair.privateKeySeedHex,
    ...(keypair.algorithm ? { algorithm: keypair.algorithm } : {}),
    keyId: keypair.keyId ?? null,
    ...(options.signatureScope ? { signatureScope: options.signatureScope } : {}),
  });
  const outputPath = options.outputPath ?? options.wasmPath;
  await writeFile(outputPath, result.wasmBytes);
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          outputPath,
          keyId: result.signature.keyId,
          publicKeyHex: result.signature.publicKeyHex,
          signatureScope: result.signatureScope,
          statementDomain: result.signature.statementDomain ?? null,
          signedHashHex: result.signedHashHex,
          canonicalModuleHashHex: result.canonicalModuleHashHex,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`signed=${outputPath}`);
    console.log(`keyId=${result.signature.keyId}`);
    console.log(`publicKeyHex=${result.signature.publicKeyHex}`);
    console.log(`signatureScope=${result.signatureScope}`);
    if (result.signature.statementDomain) console.log(`statementDomain=${result.signature.statementDomain}`);
    console.log(`signedHashHex=${result.signedHashHex}`);
    console.log(`canonicalModuleHashHex=${result.canonicalModuleHashHex}`);
  }
  return 0;
}

async function runVerify(argv) {
  const options = parseArgs(argv);
  if (!options.wasmPath) {
    throw new Error("verify requires --wasm.");
  }
  let trustedPublicKeys = options.trustedKeys;
  if (!trustedPublicKeys && options.keyPath) {
    const keypair = JSON.parse(await readFile(options.keyPath, "utf8"));
    trustedPublicKeys = keypair.publicKeyHex;
  }
  const wasmBytes = new Uint8Array(await readFile(options.wasmPath));
  const result = await verifyModuleArtifact(wasmBytes, {
    trustedPublicKeys,
    requireSignature: options.requireSignature ?? true,
  });
  // The form verified is named by its statement domain. The result's
  // signatureScope ("module", the node's status label, kept for the shared
  // vectors) is not printed: it reads like the removed bare-digest form.
  const { signatureScope: _nodeStatusLabel, ...printed } = result;
  if (options.json) {
    console.log(JSON.stringify(printed, null, 2));
  } else {
    console.log(`verified=${printed.verified}`);
    console.log(`signed=${printed.signed}`);
    // The signer's role comes from the verified KEY. The entry's keyId is an
    // unsigned label the file carries about itself, printed as such.
    if (printed.verified) console.log(`signer=${printed.testSigner ? "test" : "other"}`);
    if (printed.publicKeyHex) console.log(`publicKeyHex=${printed.publicKeyHex}`);
    if (printed.keyId) console.log(`unsignedKeyId=${printed.keyId}`);
    if (printed.statementDomain) console.log(`statementDomain=${printed.statementDomain}`);
  }
  return result.verified ? 0 : 1;
}

main(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
