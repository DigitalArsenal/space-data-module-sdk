// Flow-tier barrel: compiled-artifact wasm hosts (V8 + native WasmEdge),
// pure-JS FlowProgram interpreter, flow/StreamInvoke/PMAN codecs, and
// dependency stream bridge. Browser bundles resolve `./browser.js` via
// package.json's `"browser"` condition so Node builtins stay excluded.
export * from "./browser.js";
export {
  createWasmEdgeFlowRuntimeHost,
  detectWasmEdgeRuntime,
  isWasmEdgeAvailable,
  resolveWasmEdgeFlowHostBridge,
} from "./wasmedgeFlowHost.js";
// The flow compiler (flow check/compile) is node-only (emception + fs) and
// ships on the dedicated "./flow/compiler" subpath.
