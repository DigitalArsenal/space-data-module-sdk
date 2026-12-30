# AGENTS

Apply the root `AGENTS.md` first. This directory is the verification cookbook
module authors can borrow from.

## Verification Recipes

Everything here is end to end: a built module, through the public API, in a
real runtime (browser, WasmEdge, Docker, or the Node host). Unit tests were
removed (DigitalArsenal/spacedatanetwork-stack#2922).

- Always run:
  - `npm test` (the pre-publish guard)
  - `npm run check:compliance`
- Module families, the taxonomy, the family pages or the capability graph:
  - `node --test test/plugin-family-coverage.test.js test/capability-graph.test.js`
- Browser and WasmEdge harnesses, isomorphic loading:
  - `node --test test/browser-harness.test.js test/isomorphic-loader.test.js test/isomorphic-wasmedge-hostcall.test.js`
- Runtime-host or binary stream changes:
  - `npm run test:module-stream`
- Parity across runtimes:
  - `npm run test:parity-tri-lane`, `npm run test:parity-gate-lanes`,
    `npm run test:runtime-matrix`

## Env-Gated Suites

- `SPACE_DATA_MODULE_SDK_ENABLE_1GB_MODULE_STREAM_TEST=1` enables the resident-
  module 1 GiB stream benchmark.
- `SPACE_DATA_MODULE_SDK_ENABLE_WASMEDGE_PARITY=1` enables browser/WasmEdge
  same-artifact parity checks.
- `SPACE_DATA_MODULE_SDK_ENABLE_WASMEDGE_PLUGIN_PARITY=1` enables sibling-plugin
  WasmEdge parity checks.
- `SPACE_DATA_NETWORK_PLUGINS_ROOT=/path/to/space-data-network-plugins` points
  real-plugin loading tests at a sibling plugin workspace.
- `SPACE_DATA_MODULE_SDK_ENABLE_RUNTIME_MATRIX=1` enables the broader runtime
  matrix suite.
- `SPACE_DATA_MODULE_SDK_ENABLE_BROWSER_IO=1` enables the real-browser FlatSQL
  I/O suite (`test/opfs-io-worker.browser.test.js`: headless Chromium, Firefox
  and WebKit through Playwright; `SPACE_DATA_MODULE_SDK_BROWSERS` narrows the
  set). A browser that cannot launch fails the suite.

## Note

- Skip cleanly when external dependencies such as WasmEdge or sibling plugin
  artifacts are unavailable.
- If you are only authoring a module, use these tests as patterns and recipes.
- Only change this directory when you are intentionally changing the SDK
  verification contract.
