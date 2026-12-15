/**
 * The data_proxy family contract: one external source behind an SDN node, as a metadata store ($DSR) and a
 * pass-through proxy ($QRP in, SDS records streamed out and never stored). Owner ruling 2026-12-14 (stack
 * #2360); the family, its methods and ports: stack #2364, docs/data-proxy.md.
 *
 *   describe        tick? config?            -> source   ($DSR: identity, terms, served types, cadence, limits)
 *   probe_requests  tick config?             -> requests (HttpRequest: cheap upstream probes, CONTEXT = $DSR target)
 *   fold_probe      response source config?  -> source   ($DSR folded with the probe responses)
 *   plan_request    http|query config?       -> upstream (HttpRequest, CONTEXT = the $QRP) | refusal ($QRP Error)
 *   translate       response config?         -> decision ($QRP request or Error) + page ($QRP header + records)
 *
 * The module is pure: host flow nodes do the I/O. A data_proxy never produces an IngestRequest, never takes
 * an IngestResult and never holds storage_ingest; its flows may use http, timers, clock, and storage_write
 * for the $DSR only, and its one HTTP surface is the records route /api/v1/source/<id>/records. This file is
 * the one home of those rules: validatePluginManifest applies the manifest half, checkFlowProgram (flow
 * check / flow compile) the flow half.
 */
import { normalizePluginFamily } from "../manifest/normalize.js";
import { PluginFamily } from "../generated/orbpro/manifest/plugin-family.js";
import { proxyRecordsSourceId } from "../proxy/index.js";

export const DATA_PROXY_FAMILY = "data_proxy";

const T = Object.freeze({
  TICK: { schemaName: "TimerTick.fbs", fileIdentifier: "TICK" },
  MCFG: { schemaName: "ModuleConfig.fbs", fileIdentifier: "MCFG" },
  HREQ: { schemaName: "HttpRequest.fbs", fileIdentifier: "HREQ" },
  HRSP: { schemaName: "HttpResponse.fbs", fileIdentifier: "HRSP" },
  HTQ: { schemaName: "HttpRequestAbi.fbs", fileIdentifier: "$HTQ" },
  QRP: { schemaName: "QRP.fbs", fileIdentifier: "$QRP" },
  DSR: { schemaName: "DSR.fbs", fileIdentifier: "$DSR" },
});

const port = (portId, type, required) => Object.freeze({ portId, type, required });

/** Methods every data_proxy declares, with the exact type of each port the family fixes. */
export const DATA_PROXY_METHODS = Object.freeze({
  describe: {
    inputs: [port("tick", T.TICK, false), port("config", T.MCFG, false)],
    outputs: [port("source", T.DSR)],
  },
  probe_requests: {
    inputs: [port("tick", T.TICK, true), port("config", T.MCFG, false)],
    outputs: [port("requests", T.HREQ)],
  },
  fold_probe: {
    inputs: [port("response", T.HRSP, true), port("source", T.DSR, true), port("config", T.MCFG, false)],
    outputs: [port("source", T.DSR)],
  },
  plan_request: {
    inputs: [port("http", T.HTQ, false), port("query", T.QRP, false), port("config", T.MCFG, false)],
    outputs: [port("upstream", T.HREQ), port("refusal", T.QRP)],
  },
  translate: {
    inputs: [port("response", T.HRSP, true), port("config", T.MCFG, false)],
    outputs: [port("decision", T.QRP), port("page", T.QRP)],
  },
});

/** Record types a data_proxy never declares: they are the ingest lane. */
export const DATA_PROXY_FORBIDDEN_TYPES = Object.freeze(["INGQ", "INGR"]);
/** Capabilities a data_proxy's module and flows may hold. storage_write only ever writes the $DSR. */
export const DATA_PROXY_ALLOWED_CAPABILITIES = Object.freeze(["http", "timers", "clock", "storage_write"]);

function familyOf(manifest) {
  try {
    return normalizePluginFamily(manifest?.pluginFamily);
  } catch {
    return null;
  }
}

export function isDataProxyManifest(manifest) {
  return familyOf(manifest) === PluginFamily.DATA_PROXY;
}

function portTypes(portEntry) {
  const out = [];
  for (const set of portEntry?.acceptedTypeSets ?? []) {
    if (set?.acceptsAnyFlatbuffer === true) out.push("*");
    for (const type of set?.allowedTypes ?? []) out.push(type?.fileIdentifier ?? "");
  }
  return out;
}

function capabilityName(entry) {
  return typeof entry === "string" ? entry : entry?.capability ?? entry?.name ?? "";
}

function push(issues, code, message, location) {
  issues.push({ severity: "error", code, message, location });
}

/**
 * The manifest half of the contract; appends errors to `issues`. Applied by validatePluginManifest to
 * every manifest whose pluginFamily is data_proxy.
 */
export function validateDataProxyManifest(manifest, issues, sourceName = "manifest") {
  const methods = Array.isArray(manifest?.methods) ? manifest.methods : [];
  for (const [methodId, contract] of Object.entries(DATA_PROXY_METHODS)) {
    const index = methods.findIndex((method) => method?.methodId === methodId);
    const location = `${sourceName}.methods[${index < 0 ? methodId : index}]`;
    if (index < 0) {
      push(issues, "data-proxy-missing-method", `A data_proxy declares method "${methodId}" (docs/data-proxy.md).`, `${sourceName}.methods`);
      continue;
    }
    const method = methods[index];
    for (const [direction, key, list] of [["input", "inputPorts", contract.inputs], ["output", "outputPorts", contract.outputs]]) {
      const declared = Array.isArray(method[key]) ? method[key] : [];
      for (const want of list) {
        const got = declared.find((p) => p?.portId === want.portId);
        if (!got) {
          push(issues, "data-proxy-port", `${methodId} declares ${direction} port "${want.portId}" (${want.type.fileIdentifier}).`, `${location}.${key}`);
          continue;
        }
        const types = portTypes(got);
        if (types.length !== 1 || types[0] !== want.type.fileIdentifier) {
          push(issues, "data-proxy-port-type",
            `${methodId}.${want.portId} carries exactly ${want.type.fileIdentifier} (${want.type.schemaName}), not ${types.join(", ") || "nothing"}.`,
            `${location}.${key}`);
        }
        if (direction === "input" && (got.required === true) !== want.required) {
          push(issues, "data-proxy-port-required",
            `${methodId}.${want.portId} is ${want.required ? "required" : "optional"} in the data_proxy contract.`, `${location}.${key}`);
        }
      }
      for (const extra of declared) {
        if (!list.some((want) => want.portId === extra?.portId)) {
          push(issues, "data-proxy-port", `${methodId} has no port "${extra?.portId}" in the data_proxy contract.`, `${location}.${key}`);
        }
      }
    }
  }
  methods.forEach((method, index) => {
    for (const key of ["inputPorts", "outputPorts"]) {
      for (const p of Array.isArray(method?.[key]) ? method[key] : []) {
        const forbidden = portTypes(p).filter((id) => DATA_PROXY_FORBIDDEN_TYPES.includes(id) || id === "*");
        if (forbidden.length) {
          push(issues, "data-proxy-ingest-type",
            `${method.methodId}.${p.portId} carries ${forbidden.join(", ")}: a data_proxy never ingests or stores records and every port is one SDS type.`,
            `${sourceName}.methods[${index}].${key}`);
        }
      }
    }
  });
  for (const type of Array.isArray(manifest?.schemasUsed) ? manifest.schemasUsed : []) {
    if (DATA_PROXY_FORBIDDEN_TYPES.includes(type?.fileIdentifier)) {
      push(issues, "data-proxy-ingest-type", `schemasUsed names ${type.fileIdentifier}: a data_proxy never ingests.`, `${sourceName}.schemasUsed`);
    }
  }
  for (const capability of Array.isArray(manifest?.capabilities) ? manifest.capabilities : []) {
    const name = capabilityName(capability);
    if (!DATA_PROXY_ALLOWED_CAPABILITIES.includes(name)) {
      push(issues, "data-proxy-capability",
        `capability "${name}" is not open to a data_proxy (${DATA_PROXY_ALLOWED_CAPABILITIES.join(", ")}; never storage_ingest).`,
        `${sourceName}.capabilities`);
    }
  }
}

// The host joins a route to its mount as the SDN gateway does (gateway.JoinMountPath): "" and "/" are the
// mount itself, any other path a segment below it.
function joinMountPath(mount, routePath) {
  const base = String(mount).replace(/\/$/, "");
  const route = String(routePath).trim().replace(/^\//, "");
  return route === "" ? base || "/" : `${base}/${route}`;
}

/**
 * A flow that serves a data_proxy over HTTP (it runs plan_request, or declares an api) serves exactly the
 * records route. SDN mounts it at /api/v1/source/<id>/records (/<id> is the host's $DSR route) and builds
 * the anonymous and CORS policy from each declared route joined to that mount, so api.basePath is the
 * records route and every route's path is "": a route "/records" would be served at .../records/records,
 * with no anonymous access and no CORS on the real one. The <id> is the source's $DSR SOURCE_ID, which only
 * describe knows; the template's E2E binds the two.
 */
function recordsRouteIssues(flow, resolved, issues) {
  const servesHttp = flow?.api != null || resolved.some((entry) =>
    isDataProxyManifest(entry.dependency?.manifest) && entry.node.methodId === "plan_request");
  if (!servesHttp) return;
  const basePath = flow?.api?.basePath;
  const want = "/api/v1/source/<id>/records";
  if (typeof basePath !== "string" || proxyRecordsSourceId(basePath) === null) {
    push(issues, "data-proxy-flow-route",
      `A data_proxy flow serves the records route: api.basePath is ${want} (<id> its $DSR SOURCE_ID, lowercase kebab-case), ` +
        `not ${basePath === undefined ? "absent" : JSON.stringify(basePath)}.`,
      "flow.api.basePath");
    return;
  }
  const routes = Array.isArray(flow.api.routes) ? flow.api.routes : [];
  if (routes.length === 0) {
    push(issues, "data-proxy-flow-route", `A data_proxy flow declares its records route ${basePath} (routes with path "").`, "flow.api.routes");
  }
  routes.forEach((route, index) => {
    const resolvedPath = typeof route?.path === "string" ? joinMountPath(basePath, route.path) : null;
    if (resolvedPath !== basePath) {
      push(issues, "data-proxy-flow-route",
        `Route ${route?.method ?? "GET"} ${JSON.stringify(route?.path)} resolves to ${resolvedPath ?? "nothing"}, not the records route ` +
          `${basePath}: declare path "".`,
        `flow.api.routes[${index}]`);
    }
  });
}

/**
 * The flow half: a flow that runs a data_proxy node holds no ingest lane. Every node's capabilities are in
 * DATA_PROXY_ALLOWED_CAPABILITIES (no storage_ingest), no edge carries an IngestRequest or IngestResult, a
 * storage_write node is fed $DSR and nothing else, and a flow that serves HTTP serves exactly the records
 * route (recordsRouteIssues). `resolved` is checkFlowProgram's [{ node, dependency, method }]; returns the
 * issues.
 */
export function dataProxyFlowIssues(flow, resolved) {
  const issues = [];
  if (!resolved.some((entry) => isDataProxyManifest(entry.dependency?.manifest))) return issues;
  const byNodeId = new Map(resolved.map((entry) => [entry.node.nodeId, entry]));
  const capabilitiesOf = (entry) => new Set([
    ...(entry.node.capabilities ?? []).map(capabilityName),
    ...(entry.dependency?.manifest?.capabilities ?? []).map(capabilityName),
  ]);
  for (const entry of resolved) {
    for (const name of capabilitiesOf(entry)) {
      if (!DATA_PROXY_ALLOWED_CAPABILITIES.includes(name)) {
        push(issues, "data-proxy-flow-capability",
          `Node "${entry.node.nodeId}" holds "${name}"; a flow that runs a data_proxy holds only ${DATA_PROXY_ALLOWED_CAPABILITIES.join(", ")} (never storage_ingest).`,
          `flow.nodes[${entry.index}]`);
      }
    }
  }
  (flow?.edges ?? []).forEach((edge, index) => {
    const from = byNodeId.get(edge?.fromNodeId);
    const to = byNodeId.get(edge?.toNodeId);
    const fromPort = from?.method?.outputPorts?.find((p) => p.portId === edge.fromPortId);
    const types = portTypes(fromPort);
    const forbidden = types.filter((id) => DATA_PROXY_FORBIDDEN_TYPES.includes(id));
    if (forbidden.length) {
      push(issues, "data-proxy-flow-ingest", `Edge "${edge.edgeId}" carries ${forbidden.join(", ")}: a proxy flow stores no records.`, `flow.edges[${index}]`);
    }
    if (to && capabilitiesOf(to).has("storage_write") && (types.length !== 1 || types[0] !== T.DSR.fileIdentifier)) {
      push(issues, "data-proxy-flow-storage-write",
        `Edge "${edge.edgeId}" feeds storage_write node "${to.node.nodeId}" ${types.join(", ") || "an untyped frame"}; a proxy flow writes only its $DSR.`,
        `flow.edges[${index}]`);
    }
  });
  recordsRouteIssues(flow, resolved, issues);
  return issues;
}
