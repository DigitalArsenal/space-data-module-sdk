// Browser-safe flow-tier barrel: compiled-artifact V8 wasm host (Go-parity ABI),
// pure-JS FlowProgram interpreter, flow/StreamInvoke/PMAN codecs, and
// dependency stream bridge. Node-only WasmEdge native flow host lives on
// `./wasmedgeFlowHost.js` and is re-exported by `./index.js` (default Node entry).
export { FLOW_INVALID_INDEX, createFlowRuntimeHost } from "./flowRuntimeHost.js";
export { createIsomorphicFlowRuntimeHost } from "./isomorphicFlowHost.js";
export { FlowRuntime } from "./jsFlowRuntime.js";
export {
  decodeFlowProgram,
  encodeFlowProgram,
  decodePluginManifestPman,
  encodePluginManifestPman,
  decodeStreamInvokeRequest,
  encodeStreamInvokeRequest,
  decodeStreamInvokeResponse,
  encodeStreamInvokeResponse,
} from "./flowCodec.js";
export { createDependencyStreamBridge } from "./dependencyStreamBridge.js";
export {
  FLATSQL_LINK_SHIM_WASM,
  FLATSQL_ENGINE_IMPORT_MODULE,
  FLATSQL_LINK_IMPORT_MODULE,
  ENGINE_BODY_REF_TOKEN_MAGIC,
  ENGINE_REF_ENTRY_SIZE,
  buildFlatsqlLinkShimWasm,
  instantiateFlatsqlLinkShim,
  isEngineBodyRefToken,
  readEngineRefEntry,
  FLATSQL_LINK_SHIM_V2_WASM,
  buildFlatsqlLinkShimV2Wasm,
  instantiateFlatsqlLinkShimV2,
  FLATSQL_LINK_MAILBOX,
  FLATSQL_LINK_MAILBOX_BYTES,
  FLATSQL_LINK_STATE,
  FLATSQL_LINK_PENDING,
  FLATSQL_LINK_BUSY,
} from "./flatsqlLinkShim.js";
