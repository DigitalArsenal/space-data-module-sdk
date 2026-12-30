/**
 * The offline capability graph: which modules exist, what each one takes and
 * gives, and how they connect. It is read from `plugin-manifest.json` files on
 * disk and nothing else: no network, no module is loaded or run.
 *
 * An edge is a typed port. A link between two modules exists only when
 * `payloadTypeRefsMatch` admits the producer's type on the consumer's port. A
 * port that accepts any FlatBuffer is never a link: it states no contract to
 * match. `flow check` applies more rules and decides a real composition.
 *
 * Output is deterministic: every list is sorted by code point, and paths are
 * relative to their root, so the same manifests give the same graph on every
 * machine.
 *
 * docs/capability-graph.md is the contract of this file and of
 * `space-data-module graph`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PluginFamily } from "../generated/orbpro/manifest/plugin-family.js";
import {
  HARNESS_FAMILIES,
  getHarnessFamily,
  harnessFamilyForPluginFamily,
} from "../manifest/families.js";
import {
  normalizePluginFamily,
  sdsCapabilityClassByFamily,
  sdsPluginCategoryByFamily,
} from "../manifest/normalize.js";
import {
  clonePayloadTypeRef,
  getPayloadTypeWireFormat,
  payloadTypeRefsMatch,
} from "../manifest/typeRefs.js";

const MANIFEST_FILE = "plugin-manifest.json";
const DOCS_ROOT = fileURLToPath(new URL("../../docs/", import.meta.url));

/** Directories that hold copies, dependencies or test inputs, not modules. */
const SKIPPED_DIRECTORIES = new Set([
  ".git",
  "dist",
  "fixtures",
  "node_modules",
  "test",
  "tests",
]);

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const compareBy =
  (...keys) =>
  (left, right) => {
    for (const key of keys) {
      const order = compare(key(left), key(right));
      if (order !== 0) return order;
    }
    return 0;
  };
const sortedUnique = (values) => [...new Set(values)].sort(compare);
const toPosix = (value) => value.split(path.sep).join("/");
const familyName = (ordinal) => PluginFamily[ordinal].toLowerCase();

/* ----------------------------------------------------------------- build */

function findManifests(directory, found = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) findManifests(full, found);
    } else if (entry.isFile() && entry.name === MANIFEST_FILE) {
      found.push(full);
    }
  }
  return found;
}

/** The type ref with only the fields its manifest states. */
function readType(value) {
  return Object.fromEntries(
    Object.entries(clonePayloadTypeRef(value)).filter(
      ([, field]) => field !== null && field !== undefined && field !== false,
    ),
  );
}

function readPort(port) {
  const types = (port?.acceptedTypeSets ?? [])
    .flatMap((set) => set?.allowedTypes ?? [])
    .map(readType);
  return {
    portId: String(port?.portId ?? ""),
    required: port?.required !== false,
    acceptsAny: types.some((type) => type.acceptsAnyFlatbuffer === true),
    types: types.filter((type) => type.fileIdentifier || type.schemaName),
  };
}

function readMethod(method) {
  // A legacy manifest may list a method by name only: it has no typed ports.
  if (typeof method === "string") {
    return { methodId: method, inputPorts: [], outputPorts: [] };
  }
  return {
    methodId: String(method?.methodId ?? ""),
    ...(method?.description ? { description: String(method.description) } : {}),
    inputPorts: (method?.inputPorts ?? []).map(readPort),
    outputPorts: (method?.outputPorts ?? []).map(readPort),
  };
}

function classify(pluginFamily) {
  try {
    const ordinal = normalizePluginFamily(pluginFamily);
    return {
      pluginFamily: familyName(ordinal),
      harnessFamily: harnessFamilyForPluginFamily(ordinal)?.id ?? null,
      capabilityClass: sdsCapabilityClassByFamily[ordinal],
      legacyPluginCategory: sdsPluginCategoryByFamily[ordinal],
    };
  } catch (error) {
    if (error?.code !== "unknown-plugin-family") throw error;
    return {
      pluginFamily: pluginFamily === undefined ? null : String(pluginFamily),
      harnessFamily: null,
      capabilityClass: null,
      legacyPluginCategory: null,
      familyError: error.message,
    };
  }
}

function readModule(manifest, modulePath) {
  return {
    id: manifest.pluginId,
    pluginId: manifest.pluginId,
    path: modulePath,
    name: String(manifest.name ?? manifest.pluginId),
    version: manifest.version === undefined ? null : String(manifest.version),
    ...(manifest.description ? { description: String(manifest.description) } : {}),
    ...classify(manifest.pluginFamily),
    threadModel: manifest.threadModel ?? null,
    capabilities: manifest.capabilities ?? [],
    methods: (Array.isArray(manifest.methods) ? manifest.methods : []).map(readMethod),
  };
}

const schemaId = (type) => type.fileIdentifier ?? type.schemaName;
const portTypes = (module, side) =>
  module.methods.flatMap((method) => method[side].flatMap((port) => port.types));

function collectSchemas(modules) {
  const schemas = new Map();
  const add = (module, side, role) => {
    for (const type of portTypes(module, side)) {
      const id = schemaId(type);
      if (!schemas.has(id)) {
        schemas.set(id, { schemaNames: [], rootTypeNames: [], producers: [], consumers: [] });
      }
      const schema = schemas.get(id);
      if (type.schemaName) schema.schemaNames.push(type.schemaName);
      if (type.rootTypeName) schema.rootTypeNames.push(type.rootTypeName);
      schema[role].push(module.id);
    }
  };
  for (const module of modules) {
    add(module, "outputPorts", "producers");
    add(module, "inputPorts", "consumers");
  }
  return [...schemas]
    .map(([id, lists]) => ({
      id,
      ...Object.fromEntries(
        Object.entries(lists).map(([key, values]) => [key, sortedUnique(values)]),
      ),
    }))
    .sort(compareBy((schema) => schema.id));
}

/**
 * Read every `plugin-manifest.json` under `roots` into one graph.
 *
 * A module's `id` is its `pluginId`; when several manifests share one, each id
 * is `<pluginId>@<path>`. A manifest that cannot be read is kept in
 * `unreadable`, never dropped.
 *
 * @param {{roots: string[]}} options - module repositories, or single modules
 */
export function buildCapabilityGraph({ roots } = {}) {
  if (!Array.isArray(roots) || roots.length === 0) {
    throw new TypeError("buildCapabilityGraph requires at least one root directory.");
  }
  const seen = new Set();
  const labels = new Map();
  const modules = [];
  const unreadable = [];
  for (const root of roots) {
    const directory = fs.realpathSync(path.resolve(root));
    const base = path.basename(directory);
    const count = (labels.get(base) ?? 0) + 1;
    labels.set(base, count);
    const label = count === 1 ? base : `${base}~${count}`;
    for (const file of findManifests(directory)) {
      if (seen.has(file)) continue; // overlapping roots
      seen.add(file);
      const modulePath = toPosix(
        path.join(label, path.relative(directory, path.dirname(file))),
      );
      try {
        const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
        if (typeof manifest?.pluginId !== "string" || !manifest.pluginId) {
          throw new Error("the manifest has no pluginId");
        }
        modules.push(readModule(manifest, modulePath));
      } catch (error) {
        unreadable.push({ path: modulePath, reason: error.message });
      }
    }
  }

  const uses = new Map();
  for (const { pluginId } of modules) uses.set(pluginId, (uses.get(pluginId) ?? 0) + 1);
  for (const module of modules) {
    if (uses.get(module.pluginId) > 1) module.id = `${module.pluginId}@${module.path}`;
  }
  modules.sort(compareBy((module) => module.id));
  unreadable.sort(compareBy((entry) => entry.path));

  return {
    modules,
    unreadable,
    families: HARNESS_FAMILIES.map((family) => ({
      id: family.id,
      status: family.status,
      modules: modules
        .filter((module) => module.harnessFamily === family.id)
        .map((module) => module.id),
    })),
    schemas: collectSchemas(modules),
  };
}

/* ---------------------------------------------------------------- lookup */

const without = (prefix, value) =>
  value.startsWith(prefix) ? value.slice(prefix.length) : value;

/**
 * One module by id, `pluginId` or path (with or without the root's name), or
 * `null`. A reference that fits several modules is refused, naming them.
 */
function findModule(graph, reference) {
  const wanted = without("module:", String(reference)).replace(/^\.\//, "").replace(/\/+$/, "");
  const exact = graph.modules.find((module) => module.id === wanted);
  if (exact) return exact;
  const matches = graph.modules.filter(
    (module) =>
      module.pluginId === wanted ||
      module.path === wanted ||
      module.path.slice(module.path.indexOf("/") + 1) === wanted,
  );
  if (matches.length > 1) {
    const error = new Error(
      `"${reference}" is ${matches.length} modules; name one: ` +
        matches.map((module) => module.id).join(", "),
    );
    error.code = "ambiguous-module";
    throw error;
  }
  return matches[0] ?? null;
}

/**
 * Whether a type is the schema `reference` names: exactly its file identifier
 * (`$OEM`) or its schema name (`OEM.fbs`). `OEM` is read as `$OEM`, because a
 * shell expands an unquoted `$OEM`. Nothing is matched by likeness.
 */
function schemaMatcher(reference) {
  const wanted = without("schema:", String(reference));
  return (type) =>
    type.fileIdentifier === wanted ||
    type.schemaName === wanted ||
    type.fileIdentifier === `$${wanted}`;
}

function findSchema(graph, reference) {
  const wanted = without("schema:", String(reference));
  return (
    graph.schemas.find((schema) => schema.id === wanted) ??
    graph.schemas.find((schema) => schema.schemaNames.includes(wanted)) ??
    graph.schemas.find((schema) => schema.id === `$${wanted}`) ??
    null
  );
}

function findFamily(reference) {
  const wanted = String(reference).toLowerCase();
  const byId = getHarnessFamily(wanted);
  if (byId) return byId;
  try {
    return harnessFamilyForPluginFamily(wanted.replace(/-/g, "_"));
  } catch {
    return null;
  }
}

function portsMatching(graph, side, matches) {
  return graph.modules.flatMap((module) =>
    module.methods.flatMap((method) =>
      method[side].flatMap((port) =>
        port.types.filter(matches).map((type) => ({
          module: module.id,
          path: module.path,
          method: method.methodId,
          port: port.portId,
          ...(side === "inputPorts" ? { required: port.required } : {}),
          type,
        })),
      ),
    ),
  );
}

/** Every output port that gives exactly this schema. */
export function findSchemaProducers(graph, schema) {
  return portsMatching(graph, "outputPorts", schemaMatcher(schema));
}

/** Every input port that takes exactly this schema. */
export function findSchemaConsumers(graph, schema) {
  return portsMatching(graph, "inputPorts", schemaMatcher(schema));
}

/**
 * Everything the graph knows about one node: `family:<id>` (a harness family
 * or a `pluginFamily` name), a module, or a schema. `null` when there is none.
 */
export function explainNode(graph, id) {
  const reference = String(id);
  if (reference.startsWith("family:")) {
    const family = findFamily(without("family:", reference));
    if (!family) return null;
    return {
      kind: "family",
      ...family,
      pluginFamilies: family.pluginFamilies.map((ordinal) => ({
        name: familyName(ordinal),
        ordinal,
        capabilityClass: sdsCapabilityClassByFamily[ordinal],
        legacyPluginCategory: sdsPluginCategoryByFamily[ordinal],
      })),
      modules: graph.families.find((entry) => entry.id === family.id).modules,
    };
  }
  const module = reference.startsWith("schema:") ? null : findModule(graph, reference);
  if (module) {
    const family = module.harnessFamily ? getHarnessFamily(module.harnessFamily) : null;
    return {
      kind: "module",
      ...module,
      harnessStatus: family?.status ?? null,
      docs: family?.docOut ?? null,
      consumes: sortedUnique(portTypes(module, "inputPorts").map(schemaId)),
      produces: sortedUnique(portTypes(module, "outputPorts").map(schemaId)),
    };
  }
  const schema = findSchema(graph, reference);
  if (!schema) return null;
  return {
    kind: "schema",
    ...schema,
    producers: findSchemaProducers(graph, schema.id),
    consumers: findSchemaConsumers(graph, schema.id),
  };
}

/* ---------------------------------------------------------------- search */

const KIND_ORDER = ["schema", "family", "module", "method"];

/** [weight, text] fields of every searchable node, strongest first. */
function* searchableNodes(graph) {
  for (const schema of graph.schemas) {
    yield {
      kind: "schema",
      id: schema.id,
      title: schema.schemaNames.join(", "),
      fields: [[8, schema.id], [6, schema.schemaNames.join(" ")], [4, schema.rootTypeNames.join(" ")]],
    };
  }
  for (const family of HARNESS_FAMILIES) {
    yield {
      kind: "family",
      id: `family:${family.id}`,
      title: `${family.title} (${family.status})`,
      fields: [
        [8, `${family.id} ${family.pluginFamilies.map(familyName).join(" ")}`],
        [4, family.capabilityClasses.join(" ")],
        [2, family.blurb],
      ],
    };
  }
  for (const module of graph.modules) {
    yield {
      kind: "module",
      id: module.id,
      title: module.name,
      fields: [
        [8, `${module.pluginId} ${module.path}`],
        [6, module.name],
        [3, `${module.pluginFamily ?? ""} ${module.harnessFamily ?? ""}`],
        [2, module.methods.map((method) => method.methodId).join(" ")],
        [1, module.description ?? ""],
      ],
    };
    for (const method of module.methods) {
      yield {
        kind: "method",
        id: `${module.id}:${method.methodId}`,
        title: module.name,
        fields: [[7, method.methodId], [1, method.description ?? ""]],
      };
    }
  }
}

/**
 * Rank modules, methods, families and schemas against the words of `query`.
 * Nodes that hold more of the words come first, then by where they hold them.
 */
export function searchGraph(graph, query, { limit = 20 } = {}) {
  const words = sortedUnique(
    String(query).toLowerCase().split(/[^a-z0-9$]+/).filter(Boolean),
  );
  if (words.length === 0) return [];
  const results = [];
  for (const { fields, ...node } of searchableNodes(graph)) {
    const texts = fields.map(([weight, text]) => {
      const lower = text.toLowerCase();
      return { weight, lower, words: new Set(lower.split(/[^a-z0-9$]+/)) };
    });
    let matched = 0;
    let score = 0;
    for (const word of words) {
      const best = Math.max(
        ...texts.map((text) =>
          text.words.has(word) ? text.weight * 2 : text.lower.includes(word) ? text.weight : 0,
        ),
      );
      if (best > 0) matched += 1;
      score += best;
    }
    if (matched > 0) results.push({ ...node, matched, score });
  }
  return results
    .sort(
      compareBy(
        (node) => -node.matched,
        (node) => -node.score,
        (node) => KIND_ORDER.indexOf(node.kind),
        (node) => node.id,
      ),
    )
    .slice(0, limit);
}

/* ----------------------------------------------------------------- links */

/** `payloadTypeRefsMatch`, remembered: a graph holds few distinct types. */
function createTypeMatcher() {
  const known = new Map();
  return (input, output) => {
    const key = `${JSON.stringify(input)}|${JSON.stringify(output)}`;
    if (!known.has(key)) known.set(key, payloadTypeRefsMatch(input, output));
    return known.get(key);
  };
}

function describeMismatch(input, output) {
  const differences = [];
  if (getPayloadTypeWireFormat(input) !== getPayloadTypeWireFormat(output)) {
    differences.push(
      `wire format ${getPayloadTypeWireFormat(output)} is not ${getPayloadTypeWireFormat(input)}`,
    );
  }
  for (const field of [
    "schemaName",
    "rootTypeName",
    "schemaVersion",
    "requiredAlignment",
    "byteLength",
    "fixedStringLength",
  ]) {
    if (input[field] !== undefined && input[field] !== output[field]) {
      differences.push(`${field} ${output[field] ?? "(none)"} is not ${input[field]}`);
    }
  }
  return differences.join("; ") || "schema hash differs";
}

/**
 * How the selected modules fit together.
 *
 * - `links`: an output of one module that an input of another admits.
 * - `openInputs`: inputs no other selected module supplies.
 * - `incompatible`: ports that carry the same schema but do not match.
 * - `isolated`: selected modules with no link at all.
 * - `missing`: references that are not in the graph.
 *
 * `ok` is true when nothing is missing, incompatible or isolated. Open inputs
 * are the composition's own inputs, not a fault.
 */
export function composeModules(graph, ids) {
  const missing = [];
  const selected = new Map();
  for (const reference of ids) {
    const module = findModule(graph, reference);
    if (module) selected.set(module.id, module);
    else missing.push(String(reference));
  }
  const modules = [...selected.values()];
  const matches = createTypeMatcher();
  const links = [];
  const openInputs = [];
  const incompatible = [];

  for (const consumer of modules) {
    for (const method of consumer.methods) {
      for (const input of method.inputPorts) {
        const to = { module: consumer.id, method: method.methodId, port: input.portId };
        let linked = false;
        for (const producer of modules) {
          if (producer === consumer) continue;
          for (const source of producer.methods) {
            for (const output of source.outputPorts) {
              const from = { module: producer.id, method: source.methodId, port: output.portId };
              const admitted = output.types.filter((given) =>
                input.types.some((taken) => matches(taken, given)),
              );
              for (const schema of sortedUnique(admitted.map(schemaId))) {
                links.push({ schema, from, to });
                linked = true;
              }
              if (admitted.length > 0) continue;
              for (const taken of input.types) {
                const given = output.types.find((type) => schemaId(type) === schemaId(taken));
                if (given) {
                  incompatible.push({
                    schema: schemaId(taken),
                    from,
                    to,
                    reason: describeMismatch(taken, given),
                  });
                }
              }
            }
          }
        }
        if (!linked) {
          openInputs.push({
            ...to,
            required: input.required,
            schemas: sortedUnique(input.types.map(schemaId)),
            ...(input.acceptsAny ? { acceptsAny: true } : {}),
          });
        }
      }
    }
  }

  const linkedIds = new Set(links.flatMap((link) => [link.from.module, link.to.module]));
  const isolated =
    modules.length > 1
      ? modules.map((module) => module.id).filter((id) => !linkedIds.has(id))
      : [];
  return {
    ok: missing.length === 0 && incompatible.length === 0 && isolated.length === 0,
    modules: modules.map((module) => module.id),
    missing,
    links,
    openInputs,
    incompatible,
    isolated,
  };
}

/**
 * The shortest chain of module methods that turns `fromSchema` into
 * `toSchema`. Each step goes in and out of ONE method, so it can really run;
 * `otherRequiredInputs` names what that method needs besides. Among equally
 * short chains the first by module, method and port is given.
 */
export function findSchemaPath(graph, fromSchema, toSchema, { maxDepth = 6 } = {}) {
  const from = findSchema(graph, fromSchema);
  const to = findSchema(graph, toSchema);
  const result = {
    found: false,
    from: from?.id ?? String(fromSchema),
    to: to?.id ?? String(toSchema),
    steps: [],
  };
  if (!from || !to) {
    const unknown = [!from && result.from, !to && result.to].filter(Boolean);
    return { ...result, reason: `no port in the graph carries ${unknown.join(" or ")}` };
  }
  const isStart = schemaMatcher(fromSchema);
  const isGoal = schemaMatcher(toSchema);
  if (from === to) return { ...result, found: true };

  const matches = createTypeMatcher();
  const reached = new Set();
  let frontier = [{ type: null, steps: [] }];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
    const next = [];
    for (const { type: held, steps } of frontier) {
      const admits = held ? (type) => matches(type, held) : isStart;
      for (const module of graph.modules) {
        for (const method of module.methods) {
          const input = method.inputPorts.find((port) => port.types.some(admits));
          if (!input) continue;
          for (const output of method.outputPorts) {
            for (const type of output.types) {
              const key = JSON.stringify(type);
              const goal = isGoal(type);
              if (!goal && reached.has(key)) continue;
              reached.add(key);
              const step = {
                module: module.id,
                path: module.path,
                method: method.methodId,
                inputPort: input.portId,
                consumes: held ? schemaId(held) : from.id,
                outputPort: output.portId,
                produces: schemaId(type),
                otherRequiredInputs: method.inputPorts
                  .filter((port) => port !== input && port.required)
                  .map((port) => ({
                    port: port.portId,
                    schemas: sortedUnique(port.types.map(schemaId)),
                  })),
              };
              if (goal) return { ...result, found: true, steps: [...steps, step] };
              next.push({ type, steps: [...steps, step] });
            }
          }
        }
      }
    }
    frontier = next;
  }
  return { ...result, reason: `no chain of ${maxDepth} or fewer modules` };
}

/**
 * Every module that a change to `target` (a module or a schema) can reach,
 * by hop. A reached module passes on everything it gives, whichever method
 * gives it, because a module may keep state between methods: this is the
 * upper bound of what to check, not a claim that each one breaks.
 */
export function findImpact(graph, target, { depth = 3 } = {}) {
  const reference = String(target);
  const module = reference.startsWith("schema:") ? null : findModule(graph, reference);
  const schema = module ? null : findSchema(graph, reference);
  if (!module && !schema) {
    const error = new Error(`"${target}" is not a module or schema in the graph.`);
    error.code = "unknown-node";
    throw error;
  }
  const matches = createTypeMatcher();
  const isTarget = schemaMatcher(reference);
  const reached = new Set(module ? [module.id] : []);
  const carried = new Set();
  const newTypes = (types) =>
    types.filter((type) => {
      const key = JSON.stringify(type);
      return !carried.has(key) && carried.add(key);
    });
  const admitAny = (given) => (taken) => given.some((type) => matches(taken, type));
  let admits = module ? admitAny(newTypes(portTypes(module, "outputPorts"))) : isTarget;

  const hops = [];
  for (let hop = 1; hop <= depth; hop += 1) {
    const found = [];
    for (const consumer of graph.modules) {
      if (reached.has(consumer.id)) continue;
      const via = portTypes(consumer, "inputPorts").filter(admits);
      if (via.length === 0) continue;
      found.push({
        id: consumer.id,
        path: consumer.path,
        harnessFamily: consumer.harnessFamily,
        via: sortedUnique(via.map(schemaId)),
        consumer,
      });
    }
    if (found.length === 0) break;
    for (const { id } of found) reached.add(id);
    admits = admitAny(
      newTypes(found.flatMap(({ consumer }) => portTypes(consumer, "outputPorts"))),
    );
    hops.push({ hop, modules: found.map(({ consumer, ...entry }) => entry) });
  }
  return {
    target: module ? { kind: "module", id: module.id } : { kind: "schema", id: schema.id },
    depth,
    total: hops.reduce((sum, { modules }) => sum + modules.length, 0),
    hops,
  };
}

/* ----------------------------------------------------------------- audit */

function countBy(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Object.fromEntries(
    [...counts].sort(compareBy(([, count]) => -count, ([key]) => key)),
  );
}

/**
 * Whether every manifest found is accounted for: its `pluginFamily` is in the
 * SDK vocabulary, and that family has a page on the documentation site. An
 * unreadable manifest is unaccounted.
 *
 * `deprecatedModules` still declare `basilisk`, which `dynamics` replaces.
 * They are accounted for, by the dynamics page.
 */
export function auditCoverage(graph) {
  const documented = new Set(
    HARNESS_FAMILIES.filter((family) =>
      fs.existsSync(path.join(DOCS_ROOT, family.docOut)),
    ).map((family) => family.id),
  );
  const accounted = [];
  const unaccountedModules = graph.unreadable.map((entry) => ({ ...entry }));
  for (const module of graph.modules) {
    if (documented.has(module.harnessFamily)) {
      accounted.push(module);
      continue;
    }
    unaccountedModules.push({
      id: module.id,
      path: module.path,
      reason:
        module.familyError ??
        `pluginFamily "${module.pluginFamily}" has no page on the documentation site`,
    });
  }
  return {
    totalModules: graph.modules.length + graph.unreadable.length,
    accountedModules: accounted.length,
    unaccountedModules: unaccountedModules.sort(compareBy((entry) => entry.path)),
    byFamily: countBy(accounted.map((module) => module.pluginFamily)),
    byHarnessFamily: countBy(accounted.map((module) => module.harnessFamily)),
    byCapabilityClass: countBy(accounted.map((module) => module.capabilityClass)),
    deprecatedModules: accounted
      .filter((module) => module.pluginFamily === familyName(PluginFamily.BASILISK))
      .map((module) => module.id),
  };
}
