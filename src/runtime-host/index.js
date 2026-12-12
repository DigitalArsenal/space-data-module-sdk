import { bindStorageOperations, callServiceAdapter, storageService, STORAGE_GRANTS, STORAGE_ROUTES } from "../host/adapterOperations.js";
import { createFlatSqlRuntimeStore } from "./flatsqlRuntimeStore.js";
import { createFlatBufferStreamIngestor } from "./flatbufferStreamIngestor.js";
import {
  createArenaBuffer,
  createRuntimeRegionStore,
  isSharedBuffer,
} from "./runtimeRegionStore.js";
import { createModuleRegistry } from "./moduleRegistry.js";
import {
  SDN_GPU_ABI_VERSION,
  SDN_GPU_CAPABILITY_ID,
  SDN_GPU_CAPABILITY_SCOPE_V1,
  SDN_GPU_CAPABILITY_SCOPE_V2,
  SDN_GPU_STATUS,
  SDN_GPU_BACKEND,
  SDN_GPU_BUFFER_ROLE,
  SDN_GPU_SCALAR_FORMAT,
  packF64Bits,
  unpackF64Bits,
  f64ArrayToU32Pairs,
  u32PairsToF64Array,
  detectWebGpu,
  createSharedGpuContext,
  createGpuCapabilityAdapter,
} from "./gpuComputeContext.js";
import {
  SCR_GRID_STATE_FLOATS,
  SCR_GRID_STATE_BYTES,
  SCR_RADIUS_BAND_FLOATS,
  SCR_RADIUS_BAND_BYTES,
  SCR_ROLE,
  SCR_ROLE_MASK_ALL,
  SCR_GRID_LAYOUT_ID,
  DEFAULT_PROPAGATOR_ID,
  SUPPORTED_PROPAGATOR_IDS,
  DECLARED_ORBIT_THEORIES,
  TheoryMismatchError,
  StaleGridLeaseError,
  resolvePropagatorId,
  normalizeDeclaredTheory,
  createPropagatorRegistry,
  routeCatalogRecordsByTheory,
  gridCacheKey,
  encodeScrGridFlatBuffer,
  decodeScrGridFlatBuffer,
  createSharedEphemerisGridManager,
} from "./ephemerisGridStore.js";

function normalizeCapabilityId(capability) {
  const normalized = String(capability ?? "").trim();
  if (!normalized) {
    throw new TypeError("Capability id is required.");
  }
  return normalized;
}

function createCapabilityRegistry(capabilities = {}) {
  const entries =
    capabilities instanceof Map
      ? capabilities.entries()
      : Object.entries(capabilities ?? {});
  const registry = new Map();
  for (const [capability, adapter] of entries) {
    registry.set(normalizeCapabilityId(capability), adapter);
  }
  return registry;
}

function listCapabilityOperations(capabilities) {
  const operations = new Set();
  for (const [op, route] of Object.entries(STORAGE_ROUTES)) {
    const service = storageService(route, (id) => capabilities.get(id));
    if (service?.[route.method] !== undefined || typeof service?.invoke === "function") operations.add(op);
  }
  for (const [capabilityId, adapter] of capabilities.entries()) {
    if (capabilityId === "storage" || STORAGE_GRANTS.includes(capabilityId)) continue;
    if (!adapter || typeof adapter !== "object") {
      continue;
    }
    const methodIds = Object.keys(adapter).filter(
      (methodId) => typeof adapter[methodId] === "function" && methodId !== "invoke",
    );
    if (methodIds.length > 0) {
      for (const methodId of methodIds) {
        operations.add(`${capabilityId}.${methodId}`);
      }
      continue;
    }
    if (typeof adapter.invoke === "function") {
      operations.add(`${capabilityId}.invoke`);
    }
  }
  return Array.from(operations).sort();
}

export function createRuntimeHost(options = {}) {
  const rows = options.rows ?? createFlatSqlRuntimeStore(options.rowStore);
  const regions = options.regions ?? createRuntimeRegionStore();
  const moduleRegistry = options.moduleRegistry ?? createModuleRegistry();
  const propagators =
    options.propagators ?? createPropagatorRegistry(options.propagatorAdapters);
  const ephemerisGrids =
    options.ephemerisGrids ??
    createSharedEphemerisGridManager({ regions, propagators });
  const capabilities = createCapabilityRegistry(options.capabilities);

  const host = {
    storage: bindStorageOperations((op, params) => host.invoke(op, params)),
    rows,
    regions,
    moduleRegistry,
    propagators,
    ephemerisGrids,
    registerPropagator(id, adapter) {
      return propagators.registerPropagator(id, adapter);
    },
    listPropagators() {
      return propagators.listPropagators();
    },
    populateEphemerisGrid(spec) {
      return ephemerisGrids.populateGrid(spec);
    },
    getEphemerisGrid(regionId) {
      return ephemerisGrids.getGrid(regionId);
    },
    attachEphemerisGrid(regionId, opts) {
      return ephemerisGrids.attachGridModule(regionId, opts);
    },
    detachEphemerisGrid(lease) {
      if (!lease || typeof lease.detach !== "function") {
        return false;
      }
      return lease.detach();
    },
    spliceEphemerisGrid(spec) {
      return ephemerisGrids.spliceGridObjects(spec);
    },
    invalidateEphemerisGrid(filter) {
      return ephemerisGrids.invalidateGrid(filter);
    },
    listCapabilities() {
      return Array.from(capabilities.keys()).sort();
    },
    listSupportedCapabilities() {
      return Array.from(capabilities.keys()).sort();
    },
    listOperations() {
      return listCapabilityOperations(capabilities);
    },
    hasCapability(capability) {
      return capabilities.has(normalizeCapabilityId(capability));
    },
    getCapability(capability) {
      return capabilities.get(normalizeCapabilityId(capability)) ?? null;
    },
    registerCapability(capability, adapter) {
      const normalized = normalizeCapabilityId(capability);
      capabilities.set(normalized, adapter);
      return adapter;
    },
    unregisterCapability(capability) {
      return capabilities.delete(normalizeCapabilityId(capability));
    },
    async invokeCapability(operation, params = {}) {
      const normalized = normalizeCapabilityId(operation);
      const separator = normalized.indexOf(".");
      const capabilityId =
        separator >= 0 ? normalized.slice(0, separator) : normalized;
      const methodId =
        separator >= 0 ? normalized.slice(separator + 1) : "invoke";
      // The registry combines grants and implementations. Use the same
      // operation names as typed guests, including after a rebind.
      if (capabilityId === "storage" || STORAGE_GRANTS.includes(capabilityId)) {
        const route = STORAGE_ROUTES[normalized];
        if (!route) throw new Error(`Unknown storage operation "${operation}".`);
        const service = storageService(route, (id) => capabilities.get(id));
        if (!service) throw Object.assign(new Error(`Missing ${route.capability} adapter.`), { code: "host-capability-denied" });
        return callServiceAdapter(service, route.adapter, route.method, params);
      }
      const adapter = capabilities.get(capabilityId);
      if (!adapter || typeof adapter !== "object") {
        throw new Error(`Runtime host capability "${capabilityId}" is not registered.`);
      }
      if (typeof adapter[methodId] === "function") {
        return adapter[methodId](params);
      }
      if (typeof adapter.invoke === "function") {
        return adapter.invoke(methodId, params);
      }
      throw new Error(
        `Runtime host capability "${capabilityId}" does not implement "${methodId}" or invoke().`,
      );
    },
    async invoke(operation, params = {}) {
      return this.invokeCapability(operation, params);
    },
  };
  return host;
}

export {
  createArenaBuffer,
  createFlatBufferStreamIngestor,
  createFlatSqlRuntimeStore,
  createModuleRegistry,
  createRuntimeRegionStore,
  isSharedBuffer,
  SCR_GRID_STATE_FLOATS,
  SCR_GRID_STATE_BYTES,
  SCR_RADIUS_BAND_FLOATS,
  SCR_RADIUS_BAND_BYTES,
  SCR_ROLE,
  SCR_ROLE_MASK_ALL,
  SCR_GRID_LAYOUT_ID,
  DEFAULT_PROPAGATOR_ID,
  SUPPORTED_PROPAGATOR_IDS,
  DECLARED_ORBIT_THEORIES,
  TheoryMismatchError,
  StaleGridLeaseError,
  resolvePropagatorId,
  normalizeDeclaredTheory,
  createPropagatorRegistry,
  routeCatalogRecordsByTheory,
  gridCacheKey,
  encodeScrGridFlatBuffer,
  decodeScrGridFlatBuffer,
  createSharedEphemerisGridManager,
  SDN_GPU_ABI_VERSION,
  SDN_GPU_CAPABILITY_ID,
  SDN_GPU_CAPABILITY_SCOPE_V1,
  SDN_GPU_CAPABILITY_SCOPE_V2,
  SDN_GPU_STATUS,
  SDN_GPU_BACKEND,
  SDN_GPU_BUFFER_ROLE,
  SDN_GPU_SCALAR_FORMAT,
  packF64Bits,
  unpackF64Bits,
  f64ArrayToU32Pairs,
  u32PairsToF64Array,
  detectWebGpu,
  createSharedGpuContext,
  createGpuCapabilityAdapter,
};
// Flow-tier validating method registry (vendored sdn-flow semantics; distinct
// from createModuleRegistry's module-lifecycle registry).
export { MethodRegistry } from "./methodRegistry.js";

export { encodeFlatSqlQuery, decodeFlatSqlResult } from "./flatsqlQueryProtocol.js";
