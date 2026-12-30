# Changelog

## 0.30.0 — 2026-12-30

- Every kind of module on the network has a family of its own (stack `#4503`). `PluginFamily` gains 18 members, `DYNAMICS = 21` to `CATALOG = 38`; `0` to `20` are unchanged. `BASILISK` is deprecated in favor of `DYNAMICS`.
- New registry `src/manifest/families.js`: 35 harness families in 7 groups, exported as `HARNESS_FAMILIES`, `HARNESS_FAMILY_GROUPS`, `HARNESS_FAMILY_STATUSES`, `getHarnessFamily` and `harnessFamilyForPluginFamily`. It replaces the nineteen-family list of August 2026. New `sdsCapabilityClassByFamily` maps every member to its `$CCT` capability class. `normalizePluginFamily`, `pluginFamilyByName`, `sdsPluginCategoryByFamily` and `UnknownPluginFamilyError` are exported too.
- New command `space-data-module graph <search|explain|producers|consumers|compose|path|impact|coverage>` and the same functions as an API: an offline graph of modules, methods and the Space Data Standards records on their ports (`docs/capability-graph.md`).
- The documentation site has a page for every family, a coverage table for every `PluginFamily` member, and lists the modules that already ship under families whose ABI is still planned.
- `npm run check:generated-bindings` now also checks the `PluginFamily` bindings against `schemas/PluginManifest.fbs`. `node scripts/generate-orbpro-bindings.mjs --plugin-family` regenerates them alone.
- The bytes of the `$PLG` record embedded in an artifact do not change for any family that existed before.

## 0.25.0 — 2026-12-29

- Pin `spacedatastandards.org` to `1.395.0` (stack `#4426` / `#4193`) in the SDK and scaffolded module templates (`templates/pins.json`): adds wide standards `$VAS` (Vehicle Assembly Specification, ordinal `363`) and `$WLD` (World / Surface Outpost State, ordinal `364`), plus additive launch/recovery/orbital extensions on `$ROC`, `$SPC`, `$SIT` (`LAUNCH_PAD_SPEC`), `$VAM` (attach sockets, nozzle exits, RCS ports, chute anchors, leg pivots, stations), `$PVD`, and `$PVS` (`STAGE_SEPARATION_EVENTS`, lightweight `BREAKUP_EVENTS`, `PARACHUTE_STATES`, `BUOYANCY_STATE`, `CATCH_STATE`, `PVSOceanState`, `CLAMPS_LOCKED`, and WASM-computed navball body vectors).
- Includes prior `spacedatastandards.org` `1.377.0`–`1.394.0` additions (`$OXC`, `$PFT`, `$GDI`, `$ROC` extensions, and `NaN` unknown-value handling on `$PCF`/`$PRW`).

## 0.24.0 — 2026-12-22

- Unify storage adapter resolution and typed storage dispatch across browser and Node SDK hosts (`#2097`, `#67`, verified by `scripts/e2e/storage-adapter-substitutability.mjs`).
- Pin `spacedatastandards.org` to `1.372.0` (additive SDS fields for `$DPM` published row windows & full batch count `#2111`, typed FlatSQL selection `#2151`, mission-indexed `$PPE` trajectory sources `#2090`, `$VAM` deployable assembly activation milestones `#2173`, and Walker centers / geometric relay design evidence `#2195`) in the SDK and scaffolded module templates (`templates/pins.json`).

## 0.23.5 — 2026-12-21

- Pin `spacedatastandards.org` to `1.369.0` (`$CQR` `CQRScreeningControls.OMIT_EVENT_DETAILS` #3502/#1392 in `1.368.0`; `$OCM` 2.1.14 derived SAR inspection geometry #3512/#1715/#855 and `$MNV` 0.0.5 Gates 4-term burn execution errors #1339 in `1.369.0`) in the SDK and scaffolded module templates (`templates/pins.json`).
- Exercise published `$XMT` causal records end to end (`scripts/e2e/xmt-causal-records.mjs`, #2042, #65).

## 0.23.4 — 2026-12-21

- Pin `spacedatastandards.org` to `1.367.0` (`$DTT` polar grid tiles #1549, `$LDM` launch status #91, `$SCN` `SHOW_ARTIFICIAL_SATELLITES` #2063, `$PLG` `pluginCategory.DataProxy` #2386, `$OEM`/`$CQR` `COVARIANCE_PROVENANCE` #106) and regenerate `PLG` bindings.
- Map `PluginFamily.DATA_PROXY` to canonical `pluginCategory.DataProxy` in `normalize.js` and `plgCodec.js` (#2386).
- Fix `listScaffoldFamilies()` so non-family reference templates such as `estimation-module` are not advertised as `init --family` targets (#2321).
- Propagate linked guest `stackSize` and flow-level `stackSize` override in `flowCompiler.js` (#3458, #63).

## 0.23.3

### Space Data Standards 1.366.0 (`$OCM` 2.1.13 integrator & drag options) & data-source literal `THREAD_MODEL` (stack #3446, #2419)

- Pin `spacedatastandards.org` to `1.366.0` in the SDK and scaffolded module templates (`templates/pins.json`).
- Data-source template `templates/data-source-module/build.mjs` declares `const THREAD_MODEL = "wasi-sequential"` as a literal, validates it against `plugin-manifest.json`, and passes it to `compileModuleFromSource` (`#61`, stack `#2419`).

## 0.23.2

### Space Data Standards 1.365.0 (`$SCN` entity axes reference frame, `$WXF` weather layer descriptors) & `hd-wallet-wasm` 2.6.1 (stack #2941, #3221)

- Pin `spacedatastandards.org` to `1.365.0` in the SDK and scaffolded module templates (`templates/pins.json`).
- Pin `hd-wallet-wasm` to `2.6.1`.

## 0.23.1

### Space Data Standards 1.364.0 (`$GNC` binding languages, `$RFB` RX power, `$EPM` 1.0.15) (stack #3285, #3150, #3233)

- Pin `spacedatastandards.org` to `1.364.0` in the SDK and scaffolded module templates (`templates/pins.json`).
- Verify all five `$GNC` `gncBindingLanguage` values (`PYTHON_3`, `JAVASCRIPT`, `TYPESCRIPT`, `C`, `CPP`) round-trip byte-for-byte through the language bridge (`scripts/e2e/language-bridge.mjs`).

## 0.23.0

### Language bridge: user code in any language calls a module through the invoke ABI (stack #3280, #3283)

- **`space-data-module-sdk/host/language-bridge`** (also from the browser entry): `describeModuleSurface(manifest)` lists a module's methods with their ports and SDS type refs as plain data; `createLanguageBridge(harness)` gives `call(methodId, {portId: bytes})` and `callSync(...)`, returning `{statusCode, errorCode, errorMessage, outputs: {portId: [bytes]}}`. Only SDS FlatBuffer bytes cross.
- **`harness.invokeDirectSync(request)`** on the browser harness: the direct surface never suspends, so runtimes that cannot await (Python in Pyodide, no JSPI on WebKit) call a module synchronously.
- Additive. E2E: `npm run e2e:language-bridge`.

## 0.22.2

Use Space Data Standards 1.346.0 for the SDK and newly generated modules (stack #2901). `$LAM` 1.100.4 places hazard areas per polygon (`lamHazardArea.POLYGONS`). The space-data-network node and sdn-js can move to the same standards (stack #2898).

## 0.22.1

Use Space Data Standards 1.344.0 for the SDK and newly generated modules. The SRG resource queue can carry a CPF 2 prediction agency, ILRS identifier and sequence numbers. The installed FlatSQL check verifies ordinary resources alongside CPF predictions and distinguishes a daily sequence of zero from an absent value.

## 0.22.0

### `ModuleThreadModel.WASI_THREADS`: threading modules stop declaring Emscripten (stack #2463)

The threaded model has always been built by clang `--target=wasm32-wasip1-threads` over a shared imported
memory. That is the wasi-threads contract (`wasi_thread_start`, `thread-spawn`). Yet the only name a module
could declare for it was `emscripten-pthreads`, so sdn-ap and the catalog-builder chain had to declare an
Emscripten model they never use.

- **`ModuleThreadModel.WASI_THREADS = "wasi-threads"`**, additive. `compileModuleFromSource` and the CLI
  `--thread-model` option accept it. It is the name the compile
  reports (`result.threadModel`, `guestLink.threadModel`, `compiler` "wasm32-wasi-clang++ (wasi-threads)").
  `runtimeTargets: ["wasmedge"]` now infers it.
- **`emscripten-pthreads` is a deprecated alias** through 0.22.x. It compiles to the same bytes and is
  reported as `wasi-threads`. Its first use emits one `DeprecationWarning` (`SDM_THREAD_MODEL_ALIAS`).
  The flag and artifact guards hold the alias to the same contract. The flow compiler already read both
  names as `wasi-threads`. A build script that compares `result.threadModel` with a manifest that
  still says `emscripten-pthreads` must move the manifest to `wasi-threads`, or normalize before comparing.
- A threaded build's guest-link `metadata.json` now records `"threadModel": "wasi-threads"`. Every flow
  compiler since 0.10 reads that value as the threaded model, so older flow builds link the new objects.
- No ABI change. A module that moves from the alias to `wasi-threads` gets the same exports, imports,
  memory and table. `test/pthreads-artifact-guardrail.test.js` asserts that module.wasm and the
  guest-link object are byte-identical under both names. `scripts/e2e/simd128-option.mjs` asserts that a
  `wasi-threads` build is byte-identical to the 0.10-era baseline's `emscripten-pthreads` build.

## 0.21.1

### Flow ingress `queued_frames` counts what is still queued (stack #2458)

The compiled flow runtime's `FlowIngressRuntimeState.queued_frames` was only ever incremented. Nothing
decremented it when an invocation took a trigger's frame. So after every run it was non-zero. The SDN host
reads it to find residue, and it logged `trigger "<id>" left N unconsumed ingress frame(s) — resetting instance
state` and reset the instance after every timer and HTTP run.

- Each queued trigger frame now carries its trigger. `queued_frames` counts the frames a trigger put in
  node queues (one per binding) until an invocation takes them. A drained run leaves 0. A frame that no node
  could take (a required port still empty) stays counted until `reset_state`. `total_received` is
  unchanged (one per fire). No ABI change: the struct, the exports and their layout are the same.
- Flows pick this up when they are next compiled. The runtime is compiled into each flow from
  `src/flow/runtime-src/flow_runtime.cpp`.
- `scripts/e2e/flow-ingress-queued.mjs` runs one signed flow on three hosts and checks that every step's
  node, ingress and routing state and the sink bytes are byte-identical:
  - browser (Chromium, `createFlowRuntimeHost`);
  - V8;
  - native WasmEdge.
  It covers four cases: a fan-out frame (2 → 0), a frameless fire (2 → 0), a stalled frame (1 → 1), and
  `resetState` (0). `test/wasmedge-flow-host.e2e.mjs` and `test/flow-compiler.test.js` assert the same.

## 0.21.0

### http.request_batch: parallel bounded upstream fetches (stack #2391)

A data proxy's page that needs N upstream files fetched them one `http.request` at a time: a Skydex page of
25 findings waited for 25 round trips in turn.

- **`http.request_batch`** (`HOST_OPERATIONS`, capability `http`), additive: list `requests` of `HttpParams`
  and raw `url` / `headers` / `body` as N size-prefixed frames each in; list `responses` of the new aligned
  `HttpBatchResult` (`STATUS`, `RETRIEVED_MS`, `ERROR_CODE`) and raw `url` / `headers` / `body` / `error`
  frames out, in request order. The host starts the requests in request order, at most `httpBatchConcurrency`
  at a time (default 8), each `TIMEOUT_MS` from its own start. A failed request is answered in place with
  its error code (`timeout`, `too-large`, `not-authorized`, `invalid-params`, `failed`). The NodeHost and the
  BrowserHost serve it (`src/host/httpBatch.js`); an `http.request` that times out is now the `timeout`
  error code, not `failed`.
- **`space_data_module_http.hpp`** (`sdm_http::fetch`): HttpRequest frames in, HttpResponse frames out, in
  request order, `CONTEXT` echoed. It makes one `http.request_batch` call when there are two or more requests
  and the host lists the operation (`sdm_piv::host_serves`, `host.listOperations`); otherwise one
  `http.request` each. It builds every `HttpResponse` itself, so the bytes are the same either way and on
  every host. A failure is `STATUS` 0 and `ERROR` `<code>: <message>`.
- **The WasmEdge runner relays typed hostcalls** to a live host (`--sdm-hostcall-fd`; `loadModule({
  serveHostcalls: true, host | hostcallDispatch })`). Before this it only replayed staged answers, so
  WasmEdge could not run a module whose hostcalls need a real host.
- **SAB hostcall answers of any size.** The browser worker's hostcall channel sends an answer larger than its
  buffer (4 MiB by default) in chunks; such an answer used to be refused. Without this, a batch of large
  bodies would have diverged between the browser and WasmEdge.
- `scripts/e2e/http-request-batch.mjs` (`npm run e2e:http-request-batch`) compiles one fetch module and runs it
  against a fake upstream whose answers finish out of order. The run covers browser and WasmEdge, threads 1 and
  4, batched and sequential fallback, with a 503, a timeout and a 5 MiB body in the batch. It checks:
  - the responses come back in request order;
  - the bound is honoured: 4 requests in flight at the peak when batched, 1 when sequential;
  - every run's bytes are identical;
  - the batched wall time is below the sequential one.

### data_proxy validators and cache policy (stack #2446)

- **If-None-Match compares weakly.** Cloudflare weakens a strong ETag when it compresses an answer, so a
  revalidation sent `W/"x"` and never got its 304. `sdm::proxy::queryFromHttp` now gives the `$QRP` `ETAG`
  through `sdm::proxy::ifNoneMatch`: `*`, or the field's entity-tags with `W/` dropped, joined by `", "`. A
  member that is not an entity-tag is left out. `foundation/http-respond` 0.5.0 compares the same way
  (space-data-network-modules #378).
- **The page ETag is weak.** The new `sdm::proxy::pageEtag(bytes, size)` gives `W/"<sha256>"`. A page's
  `$QRP` header carries `AS_OF_MS` and `GENERATED_AT_MS`, which move with every fetch while the records do not.
  A strong ETag promises identical bytes (RFC 9110 8.8.1). Covering every byte would mean a page never
  revalidates; dropping the timestamps would lose the page's provenance. The template uses `pageEtag`.
- **Refusals and errors state their Cache-Control.** `foundation/http-respond` 0.5.0 sets `max-age=60` on
  400, 404, 405, 406, 410 and 414, and `no-store` on every other error. A Skydex 400 had carried the source's
  `public, max-age=3600, stale-if-error=86400`, and a 502 could have displaced a good cached page. Pages and
  304s keep the node's source policy.
- The template E2E checks the weak, list and `*` If-None-Match forms in `plan_request`. It runs
  `foundation/http-respond`'s own `module.wasm` on the module's outputs, browser == WasmEdge: a 200 page,
  three 304s and each Cache-Control. `scripts/e2e/data-proxy-template.mjs` supplies the responder from the
  modules repository's main.

## 0.20.0

### TimerTick INTERVAL_MS: a data proxy states the cadence the node runs it at (stack #2426)

A proxy's `$DSR` `REFRESH_CADENCE_S` came from a constant compiled into the module. The node may run the probe
at another cadence: host-01 runs DSN Now's probe every 60 s while its `$DSR` said 5. The node uses the value
for `Cache-Control` `max-age` on `/api/v1/source` routes, so the record must state the cadence the node runs.

- `schemas/runtime/TimerTick.fbs` (`TICK`) gains `INTERVAL_MS: uint64`, appended. It is the cadence the node
  runs the trigger at, in milliseconds; 0 means the trigger is not on a schedule. The host stamps it on every
  fire of the trigger, evaluated at that fire. The value is the interval its scheduler resolved, or the base
  window of the service's retrieval gate when that is longer. Failure backoff is excluded. The change is
  additive: no ABI break and no new capability. The JS/TS and C++ bindings are regenerated, and
  `encodeTimerTick`/`decodeTimerTick` (`space-data-module-sdk/runtime-contracts`) carry `intervalMs`.
- `sdm::proxy::refreshCadenceS(intervalMs)` (`space_data_module_proxy.hpp`) converts the value in one place:
  whole seconds, rounded up, saturating at UINT32_MAX. 0 means "not scheduled".
- The data_proxy template's `describe` writes `REFRESH_CADENCE_S` from the tick, and writes 0 without one.
  The template's `kRefreshCadenceS` is gone: the probe trigger's `defaultIntervalMs` is the only place a
  default cadence lives. The template E2E checks a 60 s tick against the flow's 3 h default, 1.5 s -> 2, and
  no tick -> 0, with browser == WasmEdge byte parity.
- `docs/data-proxy.md`: "The cadence is the node's."

## 0.19.0

### The data_proxy template: five fixes from its first three proxies (stack #2390)

DSN Now, Skydex and FAA NOTAM (space-data-network-modules #365, #367, #372) found these in the 0.18 template.

- **The records route.** The node mounts a proxy flow at `/api/v1/source/<id>/records` and joins each
  declared route to that mount, so the template's `basePath` `/api/v1/source/<id>` with route `/records` was
  served at `.../records/records`. The records route had no anonymous access and no CORS, so no browser
  could read it. The template now declares `basePath` `/api/v1/source/<id>/records` with route path `""`.
  `flow check` and `flow compile` refuse a data_proxy flow that serves HTTP anywhere else
  (`data-proxy-flow-route`). The template E2E checks that basePath + route path is
  `proxyRecordsPath(SOURCE_ID)`, with `SOURCE_ID` taken from `describe`'s `$DSR`.
  `proxyRecordsSourceId(path)` (`space-data-module-sdk/proxy`) is the inverse of `proxyRecordsPath`.
- **Validators are the module's.** The node sends the upstream exactly the module's headers (sdn #409). The
  docs and the template say the client's `If-None-Match` stays in the `$QRP`, for `respond_query`, and is
  never sent upstream. The template E2E checks that the upstream request carries no validator, that a
  second identical request plans the same upstream bytes and returns the same records, and that an empty
  upstream 304 is a 502, never an empty page.
- **Unique edge ids.** The template repeated `translate-respond`; its edges are now
  `translate-respond-decision` and `translate-respond-page`. `flow check` refuses a repeated `edgeId` in
  any flow (`duplicate-edge-id`).
- **A literal thread model.** The template's `build.mjs` declares `const THREAD_MODEL = "wasi-sequential"`,
  checks it against the manifest and passes it to the compiler. The modules repository's thread-model ledger
  counts only a literal.
- **One egress.** `docs/data-proxy.md` says a proxy flow has one `$HTR` egress, with each page naming its
  `SCHEMA_NAME` and `FILE_IDENTIFIER`. The data-source rule of an egress port per record type (#2366, #2374)
  does not apply to it. The template README documents the chained `plan_fetch` round for sources read
  through an index.

## 0.18.1

The SDK now uses the same spacedatastandards.org 1.340.0 as its templates.
An orbit record can cite several retrievals from one source. The packed SDK
check reopens FlatSQL and verifies the OMM and OCM receipts and the catalog
links to each size-prefixed SGP4, SGP4-XP and AP record (stack #2373).

## 0.18.0

### The data_proxy family: a metadata store and a pass-through proxy (stack #2364)

Owner ruling 2026-12-14 (stack #2360): an external source gets "a metadata store and a proxy, where
information about the data source is available (last updated, number of records, etc) but requests are pass
through", as a standard module type. `docs/data-proxy.md` holds the contract, the request grammar and when a
source is a proxy (the default for an external third-party source) or a `data_source` ingest.

- **`PluginFamily.DATA_PROXY = 19`**, appended (`schemas/PluginManifest.fbs`; ordinals 0 to 18 unchanged);
  manifests spell it `data_proxy`. SDS has no `pluginCategory` for it, so the signed `$PLG` projects it onto
  `DataSource` (stack #2386, like `ORBIT_DETERMINATION` onto `Analysis`).
- **The family contract** (`src/compliance/dataProxyFamily.js`): `describe` -> `$DSR`; `probe_requests`
  TimerTick -> HttpRequest; `fold_probe` HttpResponse + `$DSR` -> `$DSR`; `plan_request` `$HTQ` or `$QRP` ->
  HttpRequest (`CONTEXT` = the `$QRP`) or a `$QRP` Error; `translate` HttpResponse -> `$QRP` decision + page
  (`$QRP` header and size-prefixed SDS records). `validatePluginManifest` refuses a data_proxy missing a
  method or port, with a port of another type, any `IngestRequest`/`IngestResult` port, or a capability
  outside `http`, `timers`, `clock`, `storage_write`. `flow check` and `flow compile` refuse a flow that runs
  a data_proxy beside a `storage_ingest` node, an `IngestRequest` edge, or a `storage_write` node fed anything
  but `$DSR`.
- **The request grammar, decoded in WASM**: `space_data_module_proxy.hpp` (`sdm::proxy::queryFromHttp`,
  `queryFromUrl`, `queryFromBody`, `errorFrame`, `httpDateMs`) turns the flow HTTP mount's `$HTQ` for
  `GET|HEAD|POST /api/v1/source/<id>/records` into the `$QRP` it means, or a refusal with its HTTP status. It
  is staged in every compile, with the `$HTQ`/`$HTR` headers (`HttpRequestAbi_generated.h`,
  `HttpResponseAbi_generated.h`). Its canonical encoder is `encodeProxyQuery` in the new
  `space-data-module-sdk/proxy` export.
- **`space-data-module init --family data-proxy`**: `templates/data-proxy-module/`, derived from the
  data-source template: the GFZ Kp/ap/Ap/F10.7 nowcast served as `$SPW`, its proxy flow (mounted at
  `/api/v1/source/<name>/records` through `foundation/http-respond`) and its probe-timer flow, and an E2E
  that runs describe, probe and plan, then fold and translate against their own outputs, browser == WasmEdge
  at threads 1 and 4. `scripts/e2e/data-proxy-template.mjs` is the family's E2E.
- **Scaffold token `__FLOW_ID_PREFIX__`** (`<org>.flows.<name>`) replaces `__FLOW_PROGRAM_ID__`; a template
  names each flow `__FLOW_ID_PREFIX__-<role>` (`-ingest`, `-proxy`, `-probe`).
- `templates/pins.json`: `spacedatastandards.org` 1.340.0 (`$DSR` arrived in 1.339.0). This SDK's own
  `spacedatastandards.org` pin is unchanged.

## 0.17.0

### The data-source template, after its first real use (stack #2366)

DSN Now (`data-source/dsn-now-source`, stack #2301) was the first module scaffolded from the
0.16.1 template. Its ten findings, fixed here and each asserted by
`scripts/e2e/data-source-template.mjs`:

1. **Names follow space-data-network-modules.** The default `--plugin-id` is
   `com.digitalarsenal.<family>.<name>` (it was `com.orbpro.<name-with-dots>`), for every
   family; the data-source package is `@digitalarsenal/sdn-module-<family>-<name>`. A module
   published elsewhere passes `--plugin-id`.
2. **Exact, current pins.** The scaffold pins this SDK, `spacedatastandards.org` 1.338.0 and
   `flatbuffers` 25.9.23 exactly (`templates/pins.json`, the npm latest at release; the E2E
   refuses a range or a stale pin). This SDK's own `spacedatastandards.org` pin is unchanged.
3. **`build.mjs` writes `dist/guest-link`** (`module-link.o`, `metadata.json`) through
   `writeGuestLinkFiles`, and `dist/build-provenance.json` through the new
   `writeBuildProvenance` (`space-data-module-sdk/compiler`). It holds no `JSON.stringify`.
4. **`generateSdsCppHeaders` generates each family once.** Every family named and every family
   it includes is generated on its own, in dependency order, so a shared include (RFM through
   SIT and TDM) is no longer defined twice. The output is byte-identical to the modules
   repository's `scripts/lib/sds-cpp-headers.mjs`: C++17, so **SDS enums are scoped**
   (`pvnSourceKind::Observation`; was `pvnSourceKind_Observation`). `families` is in
   dependency order.
5. **Every generated `Pack` call passes `nullptr`** (the rehasher), and records are appended by
   a generic `appendRecord<Table>(...)`: called through a template or a pointer, a function has
   no default arguments.
6. **One SHA-256.** `space_data_module_sha256.hpp` (`sdm::sha256_hex`, `sdm::Sha256`) is staged
   in every compile beside `typedHostcall.hpp`; the template's inline copy is gone.
7. **Typed configuration that grows.** Each method reads its `ModuleConfig` through one key
   table (`readConfig`: String, bounded Number, Bool; unknown, repeated, mistyped or
   out-of-range keys refused). `plan_requests` now takes `timeout_ms` beside `source_url`. The
   E2E runs the stack's `typed-config` measurement on the scaffold: 0 findings.
8. **esbuild is a dependency of this SDK** (exact 0.28.2), not a devDependency: the parity
   harness's browser lane imports it, so every consumer gets it (stack #2320). The scaffold no
   longer pins it; the `__ESBUILD_VERSION__` token is gone.
9. **`space-data-module init --help`** (and `-h`) prints the init page; `<command> --help`
   exits 0 for every command.
10. **The scaffold carries its flow**, `flows/<name>-ingest.flow.json`: timer,
    `hostcap/http-request`, `hostcap/storage-ingest`, and one record type per egress port
    (`egress.notice` FlowNotice, `egress.result` IngestResult). `flow check` is right to refuse
    two record types on one egress port: each becomes an output port of the compiled flow, and a
    module output port carries exactly one type (`invalid-accepted-type-set-count`). Its message
    now says so and how to split the port.

New scaffold tokens: `__MODULE_FAMILY__`, `__PACKAGE_NAME__`, `__FLOW_PROGRAM_ID__`.

## 0.16.1

### The data-source template installs what its E2E runs (stack #2295)

- A module scaffolded from 0.16.0 and installed from npm failed its own E2E: the parity harness's
  browser lane imports `esbuild`, which this SDK keeps as a devDependency, and the scaffolded
  `package.json` did not declare it. The template now pins it with a new scaffold token,
  `__ESBUILD_VERSION__` (this SDK's own `devDependencies.esbuild`).
- `scripts/e2e/data-source-template.mjs` installs this checkout as npm publishes it (`npm pack`)
  plus only the scaffold's declared pins, instead of linking this checkout, so a dependency the
  scaffold leaves out fails the E2E.

## 0.16.0

### `space-data-module init --family data-source` (stack #2295)

- **New init template `templates/data-source-module/`** for the most common module family. It
  encodes the shape the data-source modules use: `plan_requests` (TimerTick + optional
  ModuleConfig) emits one `HttpRequest` for `hostcap/http-request`; `parse_records` parses the
  source's own wire format from `HttpResponse.BODY` inside WASM (status and declared media type
  checked; the example is the GFZ Kp/ap/Ap/F10.7 table, `text/plain`) into size-prefixed SDS
  `$SPW` records with `$PVN` provenance, one `IngestRequest` for `hostcap/storage-ingest` and one
  `FlowNotice`. Typed `ModuleConfig` (unknown keys refused), no JSON at any port, no host calls,
  `wasi-sequential` on the clang `wasm32-wasip1-threads` lane, ML-DSA-65 signing from
  `SDM_MODULE_SIGNING_KEYPAIR_PATH` (or an explicit `--unsigned`). The template carries its own
  E2E: `validateArtifactWithStandards`, signature, browser == WasmEdge byte parity at thread
  counts 1 and 4 through the parity harness, outputs against published GFZ rows.
  `scripts/e2e/data-source-template.mjs` runs init, build and that E2E.
- **`--family` takes the CLI's kebab-case spelling.** `data-source` is read as the manifest's
  `data_source` for the vocabulary check; templates are found by their kebab-case directory
  name. An unknown family still throws `UnknownPluginFamilyError` naming the value typed.
- **Scaffold tokens `__SDK_VERSION__`, `__SDS_VERSION__`, `__FLATBUFFERS_VERSION__`** come from
  this SDK's own `package.json`, so a scaffolded `package.json` pins the SDK that wrote it and
  that SDK's `spacedatastandards.org` and `flatbuffers`.
- **`generateSdsCppHeaders(codes, { standardsRoot })`** (`space-data-module-sdk/compiler`): one
  C++ object-API header for the SDS families a module uses and every family they include,
  generated from the module's own `spacedatastandards.org` pin and wrapped in an anonymous
  namespace, ready to inline into the single translation unit `compileModuleFromSource` takes.

### Also released here (merged since 0.15.1)

- Zero-union REC wire envelope codec for bundle tree-shaking (stack #2287, PR #39).
- Native WasmEdge compiled-flow runtime host, `space-data-module-sdk/flow/wasmedge` (PR #38).
- Flow/APP: trigger fan-out and collision validation, egress port dedupe, APP
  `runtimeClass`/categories round trip (stack #2215, PR #37).
- `bindings/fsw`: zero-heap static-memory flight-software target (PR #36).
- `bindings/`: native C++17 C ABI, C#/.NET, Java FFM, MATLAB MEX, Python wheels (stack #760, PR #35).

## 0.15.1

### Fixes from the spaceaware.io post-quantum shadow rehearsal (stack #1652)

- **Bundles that never call ML-DSA no longer carry hd-wallet-wasm.** `utils/wasmCrypto.js` built its ML-DSA
  helpers with module-scope calls (`const MLDSA65 = mlDsa(65)`) and exported property reads of them. Bundlers
  cannot prove those side-effect free, so every bundle that reached the module (OrbPro's SDN delivery compile
  worker among them) kept the wallet loader and its embedded wasm. The helpers are now plain functions and
  arrow-function exports, so esbuild and Rollup drop the wallet when nothing calls them. Same API, same bytes.
  OrbPro's `sdkWasmCryptoPureForDeliveryWorkerPlugin` (OrbPro#233) throws when it finds no module-scope
  `mlDsa()` call, so remove it when moving to 0.15.1.
- **`keyslot.sign` takes ML-DSA-65 on the typed path.** HostOps `cryptoAlgorithm` gains `MlDsa65` (ordinal 9,
  appended, so the existing ordinals keep their values). It is the value licensing/core sends for its grant
  slot, and the Go node's modulert already reads it. The typed dispatch maps it to `"ml-dsa-65"`. An ordinal
  the SDK cannot name now fails with `unsupported`, as it does in the Go node. Before this change it was
  silently signed with the host default (ed25519). Bindings and the host worker bundles are regenerated.
- hd-wallet-wasm 2.4.0.
- `test/support/dev-module-signing-keypair.json` is unchanged: it has been the ML-DSA-65 `sdm-dev-test-pqc-2026`
  key since 0.14.0. The Ed25519 `sdm-dev-test-2026` key the rehearsal found came from a checkout pinned before
  0.14.0.

## 0.15.0

### Post-quantum licensing records (stack #1652); no classical fallback

Breaking for every `$LCH` / `$LPF` / `$LGR` exchange: classical licensing material is refused by name.

- **Requester keys**: `$LCH` / `$LPF` `REQUESTER_EPHEMERAL_PUBKEY` is the 1216-byte hybrid X25519 || ML-KEM-768
  public key and `REQUESTER_SIGNING_PUBKEY` / `SIGNING_PUBKEY` the 1952-byte ML-DSA-65 key, checked when encoding
  and when decoding. A 32-byte X25519 key is `classical_key_exchange_refused`; a 32-byte Ed25519 key is
  `classical_signature_refused`.
- **Signatures are pure ML-DSA-65** (FIPS 204, empty context, 3309 bytes): the `$LPF` proof over the provider's
  `$LCH` response (`signLicensingChallenge`, `verifyLicensingProofSignature`) and the `$LGR` provider signature
  over the grant with its signature zeroed (`signLicensingGrant`, `verifyLicensingGrantProviderSignature`, which
  now verifies with hd-wallet-wasm 2.3.0 by default; `verify` remains an override). `GRANT_VERIFIER_PUBKEY` is
  1952 bytes. 64-byte Ed25519 signatures and 32-byte verifier keys are `classical_signature_refused`.
  `validateLicensingGrant` drops `grantVerifierPublicKeyLength`.
- **Wrapped content key**: the `$LGR` `WRAPPED_CONTENT_KEY_HEADER` must be `$ENC` `X25519_MLKEM768` +
  `HKDF_SHA256` + `AES_256_GCM` with a 32 B X25519 ephemeral key, 1088 B `KEM_CIPHERTEXT`, 12 B `NONCE_START`
  and 16 B `AUTH_TAG`; `WRAPPED_CONTENT_KEY_PAYLOAD` is the GCM ciphertext of a `$KMF` frame carrying the 96-byte
  `HybridX25519MlKem768Seed` content key, AAD = `encRecordAad(header)`. `wrapLicensingContentKey` /
  `unwrapLicensingContentKey` implement it. `X25519` or `AES_256_CTR` headers are `classical_delivery_refused`.
  The wrapping algorithm name is `x25519-mlkem768-hkdf-sha256-aes-256-gcm-rec`.
- **Transport**: `encRecordAad`, `encryptBytesToEncRecord` and `decryptBytesWithEncRecord` are exported: the
  one `$ENC` AAD rule `licensing/core`, `licensing/client-decrypt` and sdn-js must reproduce byte for byte.
- `$KMF` algorithm names cover every member, including `MlDsa65Seed` and `HybridX25519MlKem768Seed`
  (`$KRF keyReferenceAlgorithm` carries the same names, SDS 1.320.0).
- spacedatastandards.org 1.320.0.

## 0.14.0

### Post-quantum module signing and delivery (stack #1628); no classical fallback

Breaking for every signed or encrypted artifact: what 0.13.x signed or encrypted is refused, by name, and must
be signed or encrypted again.

- **Module signatures are pure ML-DSA-65** (FIPS 204, empty context, deterministic; 1952-byte public key,
  3309-byte signature) through hd-wallet-wasm 2.3.0 (`wallet.pqc`). `signModuleArtifact` signs the same
  `SDN-MODULE-PUBLICATION-V1 || 0x00 || sha256(portable)` statement with a 32-byte ML-DSA-65 seed and writes
  entry `algorithm` `ml-dsa-65`. `verifyModuleArtifact` dispatches on the entry's algorithm: `ml-dsa-65`,
  `ml-dsa-87` (2592 / 4627 B) and `slh-dsa-sha2-256s` (64 / 29792 B). An `ed25519` entry, a request to sign
  with `ed25519`, and a 64-character (32-byte Ed25519) trusted key are refused with
  `classical_signature_refused`. Trusted keys are 3904 (ML-DSA-65), 5184 (ML-DSA-87) or 128 (SLH-DSA)
  hex characters; anything else is `invalid_trusted_key`.
- **Update manifests and update signals**: `signUpdateStatement` / `verifyUpdateStatement` sign and verify
  `SDN-UPDATE-MANIFEST-V1` and `SDN-UPDATE-SIGNAL-V1` statements with ML-DSA-65; neither crosses into the other
  or into a module signature.
- **PLG `SIGNATURE_ALGORITHM`** (PLG 1.0.19): a signed manifest is encoded with `SIGNATURE_ALGORITHM`
  `ml-dsa-65` unless it names another; `decodePluginManifest` returns `signatureAlgorithm`.
- **Test key**: `test/support/dev-module-signing-keypair.json` is now `sdm-dev-test-pqc-2026`, ML-DSA-65, seed
  `sha256("sdm-dev-test-pqc-2026")` (public test material; no PEM). `SDK_TEST_SIGNER_PUBLIC_KEY_HEX` is its
  1952-byte key; `SDK_TEST_SIGNER_KEY_ID` is new.
- **Protected delivery is hybrid only**: `x25519-mlkem768-hkdf-aes-256-gcm-rec`. X25519 + ML-KEM-768 combined
  as X-Wing (byte-for-byte Go 1.26 `crypto/hpke.MLKEM768X25519()`), HKDF-SHA256, AES-256-GCM, in an SDS `$ENC`
  1.0.3 record: `KEY_EXCHANGE` `X25519_MLKEM768`, `EPHEMERAL_PUBLIC_KEY` (32 B), `KEM_CIPHERTEXT` (1088 B),
  `AUTH_TAG` (16 B); the payload is the ciphertext alone and the record without its tag is the GCM AAD.
  Recipient keys are 1216 bytes (X25519 || ML-KEM-768), private keys 96-byte seeds
  (`generateX25519Mlkem768Keypair`, `createRecipientKeypairHex`). A 32-byte X25519 recipient key, a classical
  `X25519` `$ENC` record, the `x25519-hkdf-aes-256-gcm[-rec]` envelope schemes and the salt-based legacy envelope
  are refused with `classical_delivery_refused`. `keyAgreement` providers become `keyDecapsulation` providers
  (`{ keyExchange, x25519EphemeralPublicKey, kemCiphertext, context }` -> 32-byte shared secret);
  `senderKeyPair` / `providerWrapKeyPair` are removed (`encapsulationSeed` for known-answer tests).
- **Marketplace key wraps** use `X25519-MLKEM768-HKDF-SHA256-AES-256-GCM-KMF` (wraps carry `kemCiphertext`);
  the classical wrap algorithm is refused.
- **`$KMF` 1.82.3 public keys**: `encodePublicKeyMaterial` / `decodePublicKeyMaterial` for
  `HybridX25519MlKem768Public` (recipient) and `MlDsa65Public` (signer); an `X25519Public` key is refused.
- **Hosts**: `keyslot.sign` takes `algorithm: "ml-dsa-65"` (32-byte seed slot) and `keyslot.unwrap` takes
  `algorithm: "x25519-ml-kem-768"` (96-byte seed slot, plus `kemCiphertext`), the same bytes in `NodeHost` and
  `BrowserHost`, under the existing `wallet_sign` capability. No new capability kind.
- **Base64 in the browser**: `bytesToBase64` / `base64ToBytes` no longer use Node's `Buffer`, which a browser
  does not have; `BrowserHost` `keyslot.*` threw in a real browser before.
- The `$ENC` codec drops the unpublished `AES_256_GCM = 1` workaround and uses SDS 1.318.0's
  `SymmetricAlgo.AES_256_GCM`, `KeyExchange.X25519_MLKEM768`, `KDF.HKDF_SHA384`; an unknown key exchange or KDF
  name is refused instead of silently becoming X25519 / HKDF-SHA256.
- The shared statement-domain vectors are regenerated with ML-DSA-65 over the same preimages
  (`test/support/statement-domain-vectors-pqc.mjs`) and gain `classical-ed25519-signature-is-refused`; the
  node's copies must be replaced byte-identically when the node verifies ML-DSA-65.
- Dependencies: spacedatastandards.org 1.318.0, flatc-wasm 26.2.0, hd-wallet-wasm 2.3.0.

### Provider access: a spacing is resolved to a level on a stated body

- `providerLevelForSpacing(spacing, options)` takes `options.circumference`, the equatorial circumference in metres
  of the body the tiles are on (`providerCircumference(equatorialRadiusMeters)`), and refuses with
  `INVALID_REQUEST` when none is stated. The rule had Earth's circumference built in, so on the Moon (3.67 times
  smaller) a 20 m spacing resolved to level 14 and a 5 m spacing to level 16, two levels deeper than the spacing
  asks for and deeper than the Moon's relief is published. With the Moon stated they are 13 and 15. Earth's
  levels are unchanged.
- `createTileStoreTerrainProvider` and the fixture providers take `circumference` and pass it to the rule. A
  provider that states no body answers a named level and refuses a spacing request.
- `PROVIDER_EARTH_CIRCUMFERENCE_METERS` is removed. Breaking for a caller of `providerLevelForSpacing` or of a
  spacing request that states no body.
- The engine's `ProviderAccessPort.levelForSpacing` changes the same way in the same step (OrbPro, stack #1548).

## 0.13.1

### spacedatastandards.org 1.312.0 -> 1.314.0: $CDS constellation design

- The SDK pins spacedatastandards.org 1.314.0 (0.13.0 shipped 1.312.0), so its standards catalog and SDS bindings
  know `$CDS` (wide record type 308): the constellation design request (EVALUATE one circular-orbit pattern or
  DESIGN a search; body, coverage goal, sensor binding, Walker Delta, Walker Star or explicit RAAN and
  argument-of-latitude lists, search ranges, minimum separation, tolerance) and its result (RMAX,n certified over
  time, the worst time and place, DMin, the lowest altitude, the proven satellite-count bound and the gap, and per
  satellite count the best design with the certified search lower bound). A module manifest that declares `$CDS`
  ports now validates against the SDK's own catalog, with no `SPACE_DATA_STANDARDS_ROOT` checkout.
- 1.314.0 also carries `$AGP` (antenna gain pattern, wide type 307, released in 1.313.0).
- The SDS `PLG` mirror in `src/generated/spacedatastandards/plg` is regenerated from the pinned release
  (`npm run check:generated-bindings`).

## 0.13.0

### spacedatastandards.org 1.294.1 -> 1.312.0: $SCV pattern members

- The SDK pins spacedatastandards.org 1.312.0 (0.12.0 shipped 1.294.1), so a module built against the SDK can read
  and write `$SCV` 1.101.9: `SCVPatternMember` (`SENSOR_ID`, `REFERENCE_SENSOR_ID`, `TIME_SHIFT_SEC`,
  `LONGITUDE_SHIFT_DEG`) and `SCVCoverageRequest.PATTERN_MEMBERS`. A member sees cell (lat, lon) at time t when its
  reference sees (lat, lon - `LONGITUDE_SHIFT_DEG`) at t + `TIME_SHIFT_SEC`, and carries no state samples of its own.
  A sender declares members only when its propagator is time-shift and polar-rotation invariant for those satellites,
  and the reference's state samples must span the request window widened by the members' shifts.
- The SDS `PLG` mirror in `src/generated/spacedatastandards/plg` is regenerated from the pinned release
  (`npm run check:generated-bindings`).
- 0.13.0 also carries the GPU module ABI v2 (pull request #27, `docs/gpu-module-abi.md`). Release 0.12.0 has no entry
  in this file.

## 0.11.0

### Breaking: one signature form, the publication statement domain; every module signed by 0.10.x must be signed again

**What a signature binds, and what it does not.** A module signature now covers exactly one thing: the bytes of the
file before its publication trailer (the code, its data, and any custom section still in it), under the statement
`"SDN-MODULE-PUBLICATION-V1" || 0x00 || sha256(those bytes)`. It does not bind a name, a version or an expiry: a
file signed once by a trusted key verifies for as long as that key is trusted, and swapping one signed file for
another signed file, or an older one for a newer one, is caught only by a hash pin (a flow document's
`artifact.sha256`, a ledger, a page's `data-sha256`), never by the signature. It binds nothing in the trailer: not
the trailer's manifest copy, not the guest-link objects, not the deployment plan, not any other bundle entry, not the
bundle's recorded hashes, not the ENC or PNM records. The SDK's readers no longer trust the trailer's manifest copy
(below). For an encrypted file it binds the ciphertext, not the cipher suite, the key context or the plaintext.

**What breaks for a caller.**
- Every module signed by 0.10.x or earlier in the two forms without a statement domain (the default of
  `signModuleArtifact` and the CLI `sign` through 0.10.4, and `signatureScope: "bundle"`) is refused by every verifier
  in this SDK, with or without `requireSignature`. **Every module must be signed again** with 0.11.0 before a host
  on 0.11.0 loads it under a signature policy. The loadable wasm does not change; the file's sha256 does.
- Options removed: `signModuleArtifact`'s `signatureScope: "module"` and `"bundle"` (refused,
  `legacy_signature_scope`). A policy that names trusted keys with `requireSignature: false` now requires a signature.
  The flow compiler refuses a test-key child unless `allowTestSigner: true`.
- Result fields: `verifyModuleArtifact` still returns `signatureScope`, with the value `"module"`: the node's status
  label for the publication form, pinned by the shared vectors. It is NOT a `signModuleArtifact` scope (that one
  returns `"publication"`, and `"module"` as a signing option is the removed bare-digest form). A caller checks
  `statementDomain === DOMAIN_MODULE_PUBLICATION_V1`, and never compares the verify result's `signatureScope` with
  the sign result's or feeds it back into `signModuleArtifact`. The result adds `testSigner`. The CLI `verify` prints
  `unsignedKeyId=` where it printed `keyId=`, prints `statementDomain=`, and no longer prints `signatureScope=`
  (in text or `--json`).
- Exports removed: `computeModuleBundleSignatureHash`, and `LEGACY_MODULE_SIGNATURE_HASH_ALGORITHM` (now
  `PUBLICATION_SIGNED_HASH_ALGORITHM`, the same string; no alias). `BUNDLE_SIGNATURE_HASH_ALGORITHM` stays, to name
  the refusal. Exports added: `PUBLICATION_SIGNED_HASH_ALGORITHM`, `MODULE_SIGNATURE_SCOPES`,
  `DEFAULT_MODULE_SIGNATURE_SCOPE`, `SDK_TEST_SIGNER_PUBLIC_KEY_HEX`, `isSdkTestSigner`, `readBoundManifestBytes`,
  `readSignedCodeManifest`, `readTrailerManifestBytes`, `readInstanceManifestBytes`, `readStaticManifestBytes`,
  `rewriteProtectedEnvelopeTrailer` and `locateBoundPlgManifest`.
- New refusals a caller can meet: `legacy_module_signature`, `legacy_bundle_signature`, `missing_signed_hash`,
  `unsupported_hash_algorithm`, `trailer_manifest_mismatch`, `trailer_manifest_unbound`, `missing_signature` for
  a file whose trailer was removed under a key-naming policy, and `invalid_trusted_key` for a malformed trusted key
  (it was dropped without a word).

- **One form remains:** Ed25519 over `"SDN-MODULE-PUBLICATION-V1" || 0x00 || sha256(portable)`, where `portable` is
  every byte before the publication trailer. `signModuleArtifact` writes it (`signatureScope: "publication"`, the
  default and the only value), with a signature entry that has the same fields and values as the node's signing
  endpoint writes. The bytes of the entry differ: the SDK sorts the keys and writes `keyId: null` when there is
  none, the node writes its own field order and `keyId: ""`; both verify on both sides. Through 0.10.4 the SDK could verify this form but not write it.
- **The two forms without a statement domain are refused by name.** `verifyModuleArtifact` refuses the bare module
  digest (`signedHashAlgorithm` `sha256-canonical-module-hash` or absent; `signModuleArtifact`'s default and the CLI
  `sign`'s only form through 0.10.4) with `legacy_module_signature`, and the whole-bundle digest
  (`sha256-sdn-module-bundle-v1`; `signatureScope: "bundle"` through 0.10.4) with `legacy_bundle_signature`. Both are
  refused before the signer is asked about, with or without `requireSignature`: a present signature in a removed form
  is never treated as unsigned. Everything that calls the verifier refuses them: the Node loader and the browser
  harness under a signature policy, the isomorphic flow host's parent check, the flow compiler's hash-bound children
  (its message names the node), and the CLI `verify`.
- **`signatureScope: "module"` and `"bundle"` are refused** with `legacy_signature_scope`.
  `computeModuleBundleSignatureHash` is removed.
- **The flow compiler admits a hash-bound child only in the publication form.**
- **Every module signed by 0.10.x must be signed again** with 0.11.0. Signing again replaces the signature entry and
  keeps the loadable wasm byte for byte: a file that already has a trailer is signed over the bytes before it as they
  stand, and they are kept unchanged, also when they still carry `sds.*` sections (a node-signed file keeps its
  `sds.manifest` section there, and it stays bound); the file's sha256 changes, so every list that pins a signed file by hash must
  be regenerated. A module signed in the publication form by 0.11.0 still verifies under earlier SDKs, which accept
  that form.
- The CLI `sign` takes `--scope` (only `publication`) and reports the form (`signatureScope`, `statementDomain`,
  `signedHashHex`); `verify` reports the `statementDomain` it verified. `signModuleArtifact` returns `signatureScope` and asserts that writing the
  signature leaves the bytes before the trailer unchanged.
- The shared statement-domain vector file is unchanged and stays byte-identical to the node's copy. The node's
  verifier still admits the four vectors without a statement domain (`legacy-bare-digest-no-domain`,
  `bundle-scope-signed-ok`, and, with other reasons, `bundle-scope-untrusted-signer` and
  `bundle-scope-recorded-digest-tampered`); this SDK refuses them by the form's name, and
  `test/statement-domain-parity.test.js` and `test/flow-compiler.test.js` state those differences by name.
  `test/module-bundle-signing.test.js` and the bundle-vector generator `test/support/statement-domain-vectors-bundle.mjs`
  are removed with the form; regenerating the bundle vectors needs the 0.10.4 tree.
- `test/module-signature-forms.test.js` covers the one form, the refusal by name in the verifier, the Node loader, the
  flow compiler and the CLI, and the publication entry against the shared vector (the same fields and values).
- **The entry must say what it covers.** On the publication form `signedHashHex` is REQUIRED and equal to sha256 of
  the bytes before the trailer (empty or absent: `missing_signed_hash`; another value: `hash_mismatch`), and
  `signedHashAlgorithm` is REQUIRED and is the node's fixed label `sha256-canonical-module-hash`
  (`unsupported_hash_algorithm` otherwise). Through 0.10.4 both could be empty. The node's signer and this SDK's
  always write both; no shared vector carries an empty `signedHashHex`. The label is a fixed string, not a
  description of the hash; the JavaScript constant is now `PUBLICATION_SIGNED_HASH_ALGORITHM` (was
  `LEGACY_MODULE_SIGNATURE_HASH_ALGORITHM`; no alias), and the wire string is unchanged.
- **The SDK's test key is known by its public half.** `SDK_TEST_SIGNER_PUBLIC_KEY_HEX` (`cf4625...fe78`, keyId
  `sdm-dev-test-2026`) and `isSdkTestSigner()` are exported; its private half is committed in
  `test/support/dev-module-signing-keypair.json`, so its signature shows only that a file was not damaged by
  accident. `verifyModuleArtifact` returns `testSigner: true` when the verified key is that key. The CLI `verify` prints
  `signer=test` or `signer=other` from the verified key and prints the entry's keyId as `unsignedKeyId=` (it was
  `keyId=`): the keyId is not signed. The flow compiler treats a child whose publisher key is the test key as a
  development signer, whatever its publisher record says about itself, and admits it only with
  `compileFlowProgram({ allowTestSigner: true })` (CLI `flow compile --allow-test-signer`). Only the test KEY is
  gated by that option: a publisher whose own record says `developmentOnly: true` stays refused, with or without
  `allowTestSigner`, as in 0.10.4.
- **Naming a trusted key requires a signature.** `resolveModuleSignaturePolicy` (the Node loader, the browser harness,
  the flow host) sets `requireSignature` whenever the policy, `SDM_TRUSTED_MODULE_SIGNERS` or
  `__SDM_TRUSTED_MODULE_SIGNERS__` names any trusted key, even if it says `requireSignature: false`. The signature does
  not cover its own trailer, so through 0.10.4 a file with its trailer (or only its signature entry) removed loaded as
  "unsigned" under a policy that trusted key X; it is now refused with `missing_signature`. With no key named and no
  requirement there is still no policy, and such a load is not judged at all.
- **The signature entry is found and read as the node reads it** (`publication_signature.go`). Every known key of
  the entry is a string (`keyId` may also be null); an array, a number, an object, a boolean, or null for another
  key is refused with `invalid_signature_payload` (through 0.10.4 a one-element array was read as its string and
  admitted, which the node refuses). For null the node reads an empty string, and the verdicts differ: a null
  `keyId` is admitted on both sides; for a null or empty `signedHashHex` or `signedHashAlgorithm` the node admits
  what this SDK refuses (this SDK requires both, above); for a null `statementDomain` the node takes the legacy path
  without a domain, which this SDK refuses. `signatureHex` and `publicKeyHex` are trimmed as
  Go's `strings.TrimSpace` trims (U+0085 trimmed, U+FEFF not), not as JavaScript's `trim`. The entry is matched by
  `entryId` or `sectionName` after a Go trim and lowercase (`"Signature"`, `"SDS.Signature"`), as the node matches
  it. `test/signature-entry-parsing.test.js`; the shared vector file is unchanged.
- **A malformed trusted key is refused, never dropped.** Any non-empty entry of a policy's `trustedPublicKeys`,
  `SDM_TRUSTED_MODULE_SIGNERS`, `__SDM_TRUSTED_MODULE_SIGNERS__` or `verifyModuleArtifact`'s `trustedPublicKeys` that
  is not exactly 64 hex characters after trim and lowercase (a `0x` prefix, a 63-character typo, a non-hex character)
  throws `ModuleSignatureError("invalid_trusted_key")` before any artifact is read. Through 0.10.4 such an entry was
  dropped without a word, so a policy that named only a mistyped key verified nothing at all and any file loaded. A
  trusted-key list that is not undefined, null, an array or a string (a Set, an object, a number) throws
  `invalid_trusted_key` too; through 0.10.4 it was read as no keys. A policy's `trustedPublicKeys` that was given (a
  non-empty array, a non-blank string) but yields no key, for example `[process.env.KEY]` with `KEY` unset, throws
  `invalid_trusted_key`; an explicit empty array still names no key and adds no requirement. An
  `SDM_TRUSTED_MODULE_SIGNERS` that yields no key (unset, empty, blanks or commas only) no longer hides
  `__SDM_TRUSTED_MODULE_SIGNERS__`.
  `verifySignature: true` still takes its trust from the environment or the global, and now always requires a
  signature: with no trust configured there, every load is refused by name (`missing_signature` or
  `untrusted_signer`) instead of being let through unverified. `test/signature-policy-keys.test.js`.
- **The trailer's manifest copy is never trusted.** The publication form covers the bytes before the trailer; the
  bundle writer moves the `sds.manifest` section into the trailer's `manifest` entry, which the signature does not
  cover. Every reader takes the manifest from the SIGNED code instead (an `sds.manifest` section left in the signed
  bytes, else what the code's `plugin_get_manifest_flatbuffer` export returns), through the new
  `readBoundManifestBytes` (`src/bundle/codeManifest.js`): the isomorphic flow host's node list and signed node
  CONFIG (read from the parent's running instance), and the WasmEdge leg of `loadModule` (its runtime-target gate).
  Without a running instance the two manifest exports are answered from the bytes alone when their bodies are
  constants (`readStaticManifestBytes`: an `i32.const` body read over the data the module places, active segments and
  the passive ones its start function copies); the code is instantiated, with stand-in imports, only when its
  signature was already verified under a policy that requires one (`verifiedSignature: true`). Code nobody verified
  is never run in the caller's process: on `check` and on a load with no policy, a start function that loops or a
  declared memory of 65,536 pages would otherwise hang it or allocate 4 GiB. Such code is reported as not asked
  (`trailer_manifest_unbound` with `error.codeNotRun` true). On the 239 signed files of the modules repository all
  239 are answered from the bytes alone, each equal to what the running code returns. Refused by name: `trailer_manifest_mismatch` (the
  trailer copy is not byte for byte the code's copy, that is, it was changed after signing) and
  `trailer_manifest_unbound` (the trailer carries a manifest and the code carries none). A module with a manifest in
  neither place declares nothing, as before. Through 0.10.4 both readers took the trailer's copy first: a file whose
  trailer manifest was changed after signing still verified, and the flow host ran its nodes with the changed CONFIG.
  `test/signed-code-manifest.test.js` and `test/isomorphic-flow-host.test.js` cover both readers;
  `test/code-manifest-not-run.test.js` covers the code that is not run.
- **What `signModuleArtifact` hashes is what its output holds before the trailer.** For a raw module (no trailer
  yet) that is the module with its `sds.*` custom sections removed, so a raw build that still carries `sds.manifest`
  is signed in one pass; a file that already has a trailer is signed over the bytes before it as they stand. **An encrypted artifact is signed without being parsed.** When the trailer carries an ENC record, the
  payload is ciphertext: it is hashed as stored, never read as wasm, and the trailer is written again with the new
  signature entry, every other bundle entry, and the ENC and PNM records unchanged. Through 0.10.4 signing an encrypted
  artifact threw (`WASM magic header mismatch`). For an envelope with only an ENC record the output is byte for byte
  what the engine's envelope signer writes. That signature binds the ciphertext only: not the ENC record, not the
  plaintext; a host that decrypts checks the plaintext's own signature. New export from `src/bundle/wasm.js`:
  `rewriteProtectedEnvelopeTrailer`. `test/module-signature-writer.test.js` covers both.
- **The Node loader runs the bytes it verified.** Under a signature policy, `loadModule` on the server writes the
  bytes it verified to a private temporary file (owner-only, removed by the harness's `destroy()`, or at once when
  the load is refused) and the WasmEdge leg, the runtime host and a process runtime's default arguments read that
  file, never the caller's path. Through 0.10.4 it verified one read of the file and then handed the path to the
  harness, which read it again, so a file replaced in between ran unverified. The harness reports the copy as
  `verifiedArtifactPath`. Not covered: a process runtime's caller-given `args` (the loader cannot know what they read)
  and the runtime host's `modules` definitions, which name their own paths and are not verified by `loadModule`.
  Without a policy nothing is verified and the caller's path is used, as before. `test/loader-verified-bytes.test.js`.
- **`locateEmbeddedPlgManifest` looks in the code first.** Through 0.10.4 it returned the trailer's manifest copy
  first. Now, when the trailer carries one, it is returned with `fromCode: true` only if its exact bytes appear in the
  code (an `sds.manifest` section, the data segments or their memory image); it is refused with an Error whose `code`
  is `trailer_manifest_mismatch` when the code keeps an `sds.manifest` section that differs; otherwise it is returned
  with `fromCode: false`, because a byte scan cannot find the code's copy of most compiled modules (it sits where only
  running the `plugin_get_manifest_flatbuffer` export finds it, and a scan of data can land on bytes that only look
  like a manifest, so a scan never refuses). Every result now says `fromCode`. The new async
  `locateBoundPlgManifest` asks the code (`readBoundManifestBytes`) and refuses a different or unbound trailer copy by
  name; the compliance validator (`validatePluginArtifact`, `check`) uses it and reports `trailer-manifest-mismatch`
  or `trailer-manifest-unbound` as errors. The parity gate reads only the loadable bytes, which carry no trailer.
  On the modules repository's 239 signed files at 83289e693: no refusal; for 11 the trailer copy is found in the
  code, for 218 it is returned with `fromCode: false`, and `readBoundManifestBytes` binds all 239.
- **The publish gate runs the signing tests.** `npm test` (which `prepublishOnly`, CI and the publish workflow run)
  now also runs `npm run test:signatures`: the signature forms, the writer, module signing, the signed-code manifest,
  the statement-domain parity, the loader's verified bytes, the flow compiler and the isomorphic flow host. Through
  0.10.4 no signing test ran before a publish.
- The signing and verifying functions have no type declarations in `src/index.d.ts`, as in 0.10.4, so a TypeScript
  caller declares them itself.

## 0.10.4

- The browser module harness accepts `wasiThreadProbeTimeoutMs` (positive finite milliseconds, default 1500) and exposes read-only `wasiThreadPoolReport` counts for requested and armed pool workers. Explicit pools retain workers that arm; workers that miss the deadline are terminated, and the host decides how to handle reduced capacity.

## 0.10.3

- MODULE compilation accepts hash-verified prebuilt WebAssembly objects and static archives through `prebuiltLibraries`. Input order and producer symbols are preserved; input bytes participate in the link cache.
- Guest-link output carries prebuilt libraries into FLOW compilation. Identical names and hashes link once; conflicting content for a name or namespace is refused.
- The compile CLI accepts guest-link metadata with `--prebuilt-libraries`. Artifact guards retain their checks and include library names in failures.
- The host ABI has its own entry, `space-data-module-sdk/host/abi` (`createHostcallBridge` and the host dispatchers). A browser bundle that needs the hostcall bridge alone no longer has to import the package root, whose browser entry brings the runtime host and the FlatSQL runtime store with it.

## 0.10.2

### The browser host instantiates the owning instance before it warms the thread pool

- **Every release through 0.10.1 could return wrong results in a browser with the thread option on**
  (`enableBrowserWasiThreads`, or the `__SDM_ENABLE_BROWSER_WASI_THREADS__` global). The browser host
  (`src/host/browserModuleHarness.js`) awaited its warm pool before it instantiated the owner. A wasi-threads module with
  the stack-first layout sets an instance's thread-local base only in the instance that wins the shared-memory
  initialization, so with a pool instance first the owner's thread-local base stayed at zero and its thread-local block
  lay on top of its own main stack. Stack writes then changed thread-local data, with no error. Node was not affected (it
  creates pool instances after the owner), nor was a browser host with the thread option off (it has no pool).
- Whether a module shows it depends on two sizes, its main stack and its thread-local block. A module with a 64 KiB stack
  and a 343,988-byte block returned different results at 2, 4 and 8 threads than on one thread; a module with a 2 MiB
  stack and a 1,160-byte block returned identical bytes, because its stack never came near the bottom of its allowance.
- The owner is now instantiated first, then the pool is created, then constructors run. The `wasi.thread-spawn` import
  closes over the thread host, so constructors can still spawn threads. No option, signature, pool size, Node path or
  WasmEdge path changes. Compiled modules need no rebuild; a consumer that bundles or vendors the SDK's host JavaScript
  rebuilds and redeploys that bundle.
- `test/browser-owner-tls.test.js` (part of `test:host-surfaces`) compiles a small fixture through the SDK and requires,
  in Node, Chromium, Firefox and WebKit, that the owner's thread-local data lies outside its stack, that a canary survives
  stack writes and a child thread, and that a constructor can spawn. The pool-first order in Node is the negative control
  and must corrupt the canary.

### spacedatastandards.org 1.261.0 -> 1.279.0

- The SDK pins spacedatastandards.org 1.279.0 (0.10.1 shipped 1.261.0). `test/sds-1-273.e2e.mjs` asserts the pinned
  version and what the newer standards carry: the propagator theory values AP = 5 and UNSPECIFIED = 6 and the OCM
  mean-element tables, OMM BTERM and AGOM, PRW OUTGASSING_ACCELERATION = 16, the $SNR sensor definition, the CQR verified
  covariance producers and CQREvent.PROBABILITY.

Releases 0.10.0 and 0.10.1 have no entry in this file. They replaced the FlatSQL runtime store with the unified binary
store; `docs/flatsql-host-contract.md` is its description.

## 0.9.16

### hd-wallet-wasm 2.1.0 -> 2.2.2: off both published advisories

- The SDK pins hd-wallet-wasm 2.2.2 (was 2.1.0). GHSA-gvwv-r86g-4q35 (fixed in 2.1.1) and GHSA-wp9p-ffrh-ccwm (fixed in
  2.1.2) cover every release before 2.1.2; 2.2.2 is the newest published release and the SDK's use is compatible with
  it (2.2.x added wallet sign-in and sealed-field features the SDK does not call). `node scripts/e2e/hd-wallet-advisory.mjs`
  asserts the pin and runs known vectors through the SDK's wallet paths in Node, headless Chromium (the browser host's
  crypto operations) and native WasmEdge 0.16.4 (a module signed with an RFC 8032 key loads under a signature policy).
- One call needed code: from 2.1.2 `curves.publicKeyFromPrivate` takes its curve (it defaulted to secp256k1), so
  `src/utils/wasmCrypto.js` and the browser host pass `SECP256K1_CURVE` (`src/utils/walletCurves.js`). Naming the curve
  works on 2.1.0 too.
- Where the SDK uses the wallet: Ed25519 sign and verify (module signatures in `src/bundle/signing.js`; publication
  notices and records in `src/transport/records.js`; the node host's `crypto.ed25519`); secp256k1 ECDSA over
  sha256(message) and over a 32-byte digest, the digest verified by public-key recovery (the node and browser hosts'
  `crypto.secp256k1`); deployment-authorization signing with an HD-wallet key - BIP-39 mnemonic, BIP-32 derivation,
  `getSigningKey`, secp256k1 `signRecoverable` - in `protectModuleArtifact` (`src/compiler/compileModule.js`); X25519,
  HKDF and AES-GCM for encrypted publication envelopes (`src/transport/pki.js`) and the hosts' crypto operations;
  SHA-256, SHA-512 and random bytes. No SDK path uses P-384, P-256, Ethereum, Bitcoin, Solana, Cosmos, Polkadot, X.509,
  ECIES or libp2p.
- Whether any SDK release exposed the advisory paths: no release exposed the P-384 key leak (nothing signs with P-384) or
  the Ethereum and Bitcoin defects. Every release through 0.9.15 pinned an affected hd-wallet-wasm (2.0.x to 2.1.0), and
  four effects were reachable through SDK functions, each reproduced on 0.9.15's own code and absent on 0.9.16:
  `secp256k1VerifyDigest` (verification by public-key recovery, releases 0.9.5 through 0.9.15, behind the node host's
  `crypto.secp256k1.verifyDigest`) accepted a signature that recovers to no key right after a genuine verification by the
  same key, because a failed recovery returned the previous key; Ed25519 verification (module signatures, records) accepted
  a second encoding (S + L) of a valid signature, which is malleability, not forgery; `secp256k1SignMessage` and
  `secp256k1SignDigest` with a zero private key returned bytes from the wallet's heap instead of an error, reachable by a
  module holding `crypto_sign`; and `protectModuleArtifact` accepted a mnemonic that continued after a NUL, deriving the
  wallet from the text before it. GHSA-wp9p's lying-length inputs need a `Uint8Array` subclass or an own `length` property,
  which parsed wire data and wasm guest memory do not produce; the SDK's DER signatures are converted to raw form in the SDK
  before the wallet sees them (the wallet's DER reader, which over-read, was not reached).
- Follow-up, not in this release: `flatc-wasm` 26.1.38 pins hd-wallet-wasm 2.0.28 exactly, so every install of the SDK
  carries that copy under `node_modules/flatc-wasm/node_modules`. The SDK imports only `FlatcRunner` from flatc-wasm (code
  generation) and never its HD-key or pipeline APIs, so no SDK path reaches it, but flatc-wasm needs a release on a patched
  hd-wallet-wasm.

## 0.9.15

### An opt-in WebAssembly SIMD build option

- `compileModuleFromSource({ simd128: true })` compiles the module's own code and its `libraries` with
  `-msimd128` (`__wasm_simd128__` defined; clang vector types and `wasm_simd128.h` lower to `v128`). It needs
  `threadModel` `"wasi-sequential"` or `"emscripten-pthreads"`; the legacy `"single-thread"` model and a non-boolean
  value are refused. The SDK's generated manifest exports and invoke bridge keep their flags.
- A module that does not pass the option is compiled with exactly the flags it always was: the `module.wasm` and
  guest-link object of a module that carries no SIMD are byte-identical to 0.9.14's on both thread models (measured by
  the E2E).
- The artifact guard (`src/compiler/simdArtifactGuard.js`) holds the emitted wasm to the declaration. An opted-in build
  must declare `simd128` in `target_features`. Relaxed-SIMD is always refused, because its results are
  implementation-defined and would differ between the browser and WasmEdge. An artifact with a function body the
  scanner cannot decode is refused, because SIMD inside that body would go uncounted.
- SIMD without the option is NOT refused yet. Modules built by their own clang driver with `-msimd128` (a driver named
  by `SDN_WASI_CLANGXX`: modules `propagator/ffm` and `analysis/density-calibration`), or with a per-function
  `target("simd128")` attribute, keep building. Their SIMD is recorded as if the module had declared it
  (`result.simd128.undeclared: true`, `result.guestLink.simd128`, `metadata.json`), and a warning tells the module to
  pass `simd128: true`: it is added to `result.warnings` (a new array, empty for every other module) and emitted as the
  process warning `SDM_SIMD128_UNDECLARED`. **Undeclared SIMD will become an error in a later release.**
- The use is recorded on the compile result (`result.simd128`: `requested`, `undeclared`, `declared`, `used`,
  `instructionCount`, ...), in `result.guestLink.simd128`, in the guest-link bundle metadata and in
  `writeGuestLinkFiles`' `metadata.json` (`simd128: true`, present only for a module that uses SIMD). The plugin
  manifest FlatBuffer has no field for build features and is unchanged.
- Runtimes: headless Chromium and native WasmEdge 0.16.4 (interpreter and AOT, `wasmedge compile`) answer
  byte-identical responses from a SIMD artifact, at 1, 2 and 4 threads for the wasi-threads model, and equal to the
  scalar build's. No exception handling is involved. `node scripts/e2e/simd128-option.mjs`.
- The wasm instruction scanner moves to `src/compiler/wasmCodeScan.js` and the target_features reader to
  `src/compiler/wasmTargetFeatures.js`. The scanner now also counts exception-handling and SIMD instructions and tracks
  block depth, so a body it cannot decode is reported (`undecodableFunctions`) instead of miscounted. It matches
  wasm-objdump exactly on a module with 23,788 SIMD, 741 atomic and 2,301 exception-handling instructions and decodes
  400 of 400 wasm files from the stack. An unknown 0xFC sub-opcode makes a body undecodable, like an unknown opcode.
- The compiler subpath's typings declare the artifact guards: `analyzeWasmSimdFeatures`, `assertSimdArtifact`,
  `SIMD128_COMPILE_FLAG`, `SIMD128_UNDECLARED_WARNING_CODE`, and the pthread guard's `analyzeWasmThreadFeatures`,
  `assertPthreadArtifact`, `assertSequentialArtifact`, `assertPthreadFlagsPresent`, `assertSequentialFlagsAbsent`,
  `PTHREAD_FINAL_LINK_FLAGS`, `SANCTIONED_WASI_TARGET`.

Follow-ups, not in this release:

- The flow compiler (`src/flow/flowCompiler.js`, the wasi link of a composed flow) neither guards nor records SIMD for
  a flow that links a SIMD module: wasm-ld merges the feature into the composed artifact and nothing says the flow needs
  SIMD.
- The plugin manifest FlatBuffer (the SDS PLG schema) has no build-feature field, so a module's SIMD declaration lives
  in the compile result, the guest-link metadata and `target_features`, not in its manifest. A field is an SDS change.

## 0.9.14

### The compile cache keeps its keys and entries in binary, with no JSON

- 0.9.12's compile cache built its keys from a JSON rendering and stored each entry's metadata as a JSON header. That
  added 10 JSON call sites under src/compiler, which the stack's JSON-boundary ratchet (module-sdk root, baseline 41)
  forbids; 0.9.12's library error messages added 3 more.
- Keys: each field is fed into the sha256 as a type tag and length-prefixed bytes (object keys sorted), no JSON.
- Entries: a fixed little-endian layout (magic `SDMCC2`, the 32-byte key, the external header dependencies as path +
  size + mtime + sha256, then each blob's name, size and sha256, then the blobs). The format tag is
  `sdm-compile-cache-v2`; 0.9.12 entries have another key and magic, so they are misses and are rewritten.
- `writeGuestLinkFiles` writes `metadata.json` through the SDK's canonical writer (`canonicalBytes`, the encoding the
  guest-link bundle entry already used): the same fields, sorted keys, no whitespace. Its readers (the flow compiler,
  the stack's flow-link-models gate) parse it as before.
- Measured: `node graph/checks/json-boundary.mjs --root module-sdk` on this tree reports 41 hits against the
  baseline of 41 (it reported 54 on 0.9.13). Outputs are byte-identical to 0.9.12's, a 0.9.12-warm cache misses
  and then hits under 0.9.14, and a wasi entry with 550 header dependencies round-trips.

## 0.9.13

### The standards catalog carries $DCL: spacedatastandards.org 1.206.0 -> 1.261.0

- The SDK's `spacedatastandards.org` dependency is 1.261.0 (was 1.206.0). The standards catalog is built from the
  package's `dist/manifest.json`, so `validateManifestWithStandards` and `compileModuleFromSource` now accept a port
  typed `$DCL` (`DCL.fbs`, with the PVN provenance of SDS 1.259.0) and the other schemas added since 1.206.0, among
  them the CVR empirical-history-shrinkage rule of 1.261.0. At 1.206.0 the catalog had no `$DCL` entry and a manifest
  naming one was refused.
- `src/generated/spacedatastandards/plg` is the mirror of the 1.261.0 PLG bindings (`npm run check:generated-bindings`
  passes). Its only change is `hostCapabilityKind`: `STORAGE_INGEST = 36`, which `plgCodec.js` already named and which
  the 1.206.0 mirror did not define.

## 0.9.12

- The release of the 0.9.11 changes below. The v0.9.11 tag's publish job failed and 0.9.11 never reached npm:
  `npm publish` runs `npm test` again (prepublishOnly), and on that second run, with the compile cache warm from the
  first, compile-invoke-bridge-optimization saw no compile commands (it records emception's commands). That test now
  compiles with `compileCache: false`. The whole suite passes twice in a row on one cache (cold 364 s, warm 125 s).

## 0.9.11

### The WasmEdge test harness enables threads when the artifact needs them

- `createStandaloneHarness("wasmedge", ...)` (`space-data-module-sdk/testing/isomorphic`) used to default
  `enableThreads` to false, so every wasi-sequential or wasi-threads module (a shared memory on
  wasm32-wasip1-threads) had to pass `enableThreads: true` or WasmEdge refused it. Unset, it now follows the artifact:
  on for a shared memory or a `wasi.thread-spawn` import, off otherwise. An explicit `enableThreads` still wins.
- Measured on analysis/maneuver (wasi-sequential) with its `enableThreads: true` lines removed: 17/17 tests pass on
  this SDK, 4 fail on 0.9.10.

### A module source is compiled once

- `compileModuleFromSource` compiles the module source ONCE. The guest-link object (`guestLink.objectBytes`,
  `dist/guest-link/module-link.o`) is that module.o with its guest-link symbols renamed in the object's symbol table
  (src/compiler/wasmObjectSymbols.js), instead of a second compile of the same source with one
  `-D<name>=<prefix><name>` per symbol. The renamed set is unchanged: every strong, global symbol module.o defines
  with a C identifier for a name, plus the manifest's method ids.
- Byte-level effect, measured on real modules: storage-ingest's module-link.o and every module.wasm are byte-identical
  to 0.9.10's. Where the old macros also reached the names of function-local statics (`_ZZ<fn>E...`) and private
  labels (`.L...`) that embed a renamed function's name, those LOCAL symbols now keep the unprefixed name; they never
  link across objects, and the imager-observation-ingest flow artifact linked from the new objects is byte-identical to
  the one linked from 0.9.10's.
- One fewer compile per module (the module source was the largest TU of the build): storage-ingest 10.9 s -> 9.2 s,
  imager-observation-parser 20.7 s -> 15.7 s, maneuver-detection 60.1 s -> 46.6 s, gp-error-model (wasi) 74.6 s ->
  40.8 s.
- `deriveGuestLinkObject({ objectBytes, pluginId, methodIds })` (`space-data-module-sdk/compiler`) derives a guest-link
  object from any module.o.
- The three toolchain paths (emception, system Emscripten, wasi) run one shared step pipeline.

### A content-hash compile cache: an unchanged module is not compiled

- Every compile step (module source, embedded manifest, invoke bridge) and the link has a content key: the step's
  input bytes (its source and every header the SDK stages beside it), every other header the compiler read (native
  toolchains record them from a depfile; a lookup re-checks each one's size and mtime, and its sha256 when the stat
  changed), the exact command and flags, the toolchain identity (wasi clang: `--version`, driver and clang binary
  stats, sysroot and resource-dir library stats, CPATH-style env; system Emscripten: `--version` and `EMCC_CFLAGS`;
  emception: the sdn-emception package files and the SDK's patch of them) and the SDK identity (package version and
  the bytes of src/compiler/*.js). A step whose key is stored is not run; when every step hits, no toolchain starts.
- Location: `SPACE_DATA_MODULE_SDK_CACHE_DIR`, else `$XDG_CACHE_HOME/space-data-module-sdk`, else
  `~/.cache/space-data-module-sdk`. Off: `SPACE_DATA_MODULE_SDK_COMPILE_CACHE=0` (or `off`/`false`/`no`), or the
  compile option `compileCache: false`; `compileCache: { dir }` names another directory.
- Safe under concurrent builds: an entry is one file written under a temp name and renamed into place, and every
  blob in it is checked against its sha256 before use (a damaged entry is a miss). A cache that cannot be written
  never fails a build.
- Size: after its first store each process prunes least-recently-used entries above
  `SPACE_DATA_MODULE_SDK_CACHE_MAX_BYTES` (default 4 GiB). `pruneCompileCache({ dir, maxBytes })` and
  `resolveCompileCacheRoot()` are exported from `space-data-module-sdk/compiler`.
- The result carries `compileCache: { enabled, dir, hits, misses }` (step names).
- Measured no-change rebuilds (whole `node build.mjs`, Node start included): storage-ingest 10.9 s -> 0.96 s,
  imager-observation-parser 20.7 s -> 0.98 s, imager-observation-source 14.0 s -> 1.3 s, http-request 11.8 s ->
  0.63 s, maneuver-detection 60.1 s -> 0.81 s, gp-error-model 74.6 s -> 1.1 s. A source-only edit of storage-ingest
  rebuilds in 3.9 s (manifest and invoke objects from the cache).
- `space-data-module flow compile` links through the same cache: the key covers every generated source, every
  dependency and library object, the link mode, the toolchain and SDK identities and src/flow/flowCompiler.js. An
  unchanged flow is not relinked: imager-observation-ingest 12.4 s -> 0.92 s, runtime.wasm byte-identical.
- Fix: emception's tools set `process.exitCode` when they exit non-zero, so a build that caught a failed emception
  compile still exited 1. The controller restores the caller's exit code after each emception task.

### Shared libraries: compiled once, linked once per flow

- `compileModuleFromSource({ libraries: [{ name, version, sourceCode, language?, defines? }] })` compiles each
  library source as its own step (cached like the others) into its own object. The object's strong global symbols are
  renamed into a versioned namespace, `sdm_lib_<name>_<version>_<digest12>_<symbol>`, the digest covering the
  library's source, defines, compile flags and toolchain kind; the module object's references to them are renamed to
  match (the module source only declares them). module.wasm links the library object.
- `guestLink.libraries` carries `{ name, version, language, namespace, sha256, objectBytes }` per library.
  `writeGuestLinkFiles(compilation, dir)` (`space-data-module-sdk/compiler`) writes `module-link.o`,
  `libraries/<name>-<version>-<sha12>.o` and `metadata.json`: `version: 1` and the same fields module builds write
  today when there are no libraries, `version: 2` with a `libraries` list (`file`, `sha256`, `namespace`, ...) when
  there are.
- The flow compiler reads `metadata.libraries`, checks each object against its sha256 (a missing or altered library
  fails the flow), and links each namespace ONCE however many of the flow's modules carry it, after the module
  objects. artifact.json's node records list their libraries.
- This replaces the internal-linkage copies (`namespace { SGP4 }`, `static` ERFA) that every module carried so that
  equal external symbols could not collide in a flow: a namespace is unique to its build, so two modules with the
  same library share one copy, and two different builds of it coexist.
- A library must not define symbols other objects look up by name (`malloc`, `operator new`, `main`): its
  definitions are renamed.
- Proved on real modules (in a clone, not committed to the modules repo): imager-observation-parser with miniz 3.1.2
  as a library (its 11 tests pass; the imager-observation-ingest flow links the library object and its E2E passes),
  maneuver-detection (single-thread) and gp-error-model (wasi-sequential) with the Vallado SGP4 as a library (their
  test results unchanged).
- `compileCache.stepMs` reports the wall time of each step that ran.

### Emception's system libraries persist between processes

- Emscripten builds system libraries on first use (a standalone single-thread link needs
  `libstandalonewasm-memgrow.a`) and runs its sanity checks until `cache/sanity.txt` exists. Inside emception that
  cache is in-memory, so every process paid both again: about 2.4 s on its first link. The files emception adds to
  `/emscripten/cache` are now kept on disk at `<compile cache root>/emception-cache/<emception identity>/` and written
  back into a new instance when it loads (temp file + rename, so concurrent processes only read whole files).
  `SPACE_DATA_MODULE_SDK_EMCEPTION_CACHE=0`, or the compile cache switched off, turns it off.
- Measured: a first link in a fresh process 2.96 s -> 0.74 s; the imager-observation-ingest flow compile 14.6 s ->
  11.2 s (its runtime.wasm byte-identical, the flow E2E passing); with an empty compile cache, storage-ingest 9.9 s ->
  7.1-8.5 s and http-request 9.6 s -> 7.3 s.

## 0.9.10

- A shared-memory guest (wasm32-wasip1-threads, including the wasi-sequential modules) works in Chromium. Its
  memory is a SharedArrayBuffer, and Chromium refuses views of it in TextDecoder and crypto.getRandomValues
  (Node and WasmEdge accept them), so every hostcall of such a module failed in the browser and the guest saw
  "host answered without a $PIV response".
- Guest text is decoded in one place, `decodeGuestText` (src/utils/guestText.js), from an owned copy: operation
  names, hostcall JSON metadata, provider requests, typed raw fields, flow C strings and runtime row schema
  identifiers.
- The browser WASI shim's `random_get` fills a private buffer and copies it into the guest.
- The host worker bundles are rebuilt (the thread-pool worker carries the hostcall bridge and the WASI shim).
- A headless Chromium E2E (scripts/e2e/shared-memory-hostcall.mjs) instantiates a shared-memory guest, round-trips
  JSON metadata and a typed `plugin.getConfig` $PIV request, and runs WASI `random_get`; it fails on 0.9.9.

## 0.9.9

### A wasi-sequential guest is sized to its need

- `compileModuleFromSource` honors `initialMemoryBytes` and `maximumMemoryBytes` on the wasi-sequential link
  (whole 64 KiB pages, initial <= maximum <= 4 GiB; a bad value fails the compile). On wasm32-wasip1-threads a
  sequential guest defines a SHARED memory, which a browser reserves at its maximum up front; three guests at
  the fixed 2 GiB ceiling put a phone past what it will reserve. Omitted, the 16 MiB / 2 GiB defaults are unchanged.

### Parity browser lanes launch only the Chromium headless shell

- The browser parity lanes resolve the Playwright Chromium headless shell only, never Chrome.app or Chrome for
  Testing.

## 0.9.8

### Command surfaces preserve the guest's error response

- Browser and WasmEdge command harnesses throw `PluginInvokeError` when a non-zero exit carries a `$PIV`
  response, preserving its status, error code, message, decoded response, and exit code. Guest exits without
  a response frame throw `WasiExitError` with the exit code and guest stderr. Exit-zero responses are unchanged.
- All three parity lanes and report summaries carry `exitCode` and the serializable `commandError` summary.

## 0.9.7

### The WasmEdge leg serves the hostcall bridge to single-thread artifacts

- `loadModule({ runtimeKind: "wasmedge" })` runs an artifact that imports `space_data_module_host` on the SDK's
  WasmEdge runner whether or not it is threaded. The plain `wasmedge` CLI provides WASI only, so a single-thread
  module-host-abi artifact (`_start` + `plugin_invoke_stream`, no `wasi.thread-spawn`) failed there with
  "unknown import space_data_module_host.call". Plain `wasmedge` still runs WASI-only artifacts.
- The runner replays staged `$PIV` answers, as on the parity lanes: `plugin.getConfig` answers `loadModule`'s new
  `config` option (else the host's `plugin.getConfig()`, else `{}`), and every other operation answers a typed
  `unsupported` failure.
- `createStandaloneHarness("wasmedge", ...)` passes `hostOptions.config` through, so both legs answer
  `plugin.getConfig` with the same config.

## 0.9.6

### hd-wallet-wasm 2.1.0: every ECDSA signature hashes once

- `hd-wallet-wasm` is pinned at exactly 2.1.0. In 2.1.0 every ECDSA signature the wallet makes hashes once: EPM
  secp256k1 signatures are strict DER over SHA-256 of the content, chain proofs use the Bitcoin signed-message and
  EIP-191 hashes, and the sdn-plugin signs the message. `curves.*.sign` / `verify` hash their input (secp256k1 and
  P-256 SHA-256, P-384 SHA-384); `secp256k1.signRecoverable` / `recover` take the 32-byte hash as given. The SDK's
  0.9.5 single-hash paths are unchanged.
- The docs' consumer assets load hd-wallet-ui 2.1.0 (the public client, style and callback bytes are identical to
  2.0.28, so the SRI digests are unchanged).
- The double-hash negative control in the deployment-authorization test builds ECDSA over sha256(sha256(bytes))
  with `signRecoverable` over that explicit digest, instead of passing a digest to `secp256k1.sign`.

## 0.9.5

### secp256k1 hashes once, everywhere

hd-wallet-wasm's `secp256k1.sign` and `secp256k1.verify` hash their input with SHA-256. The SDK hashed first and
then called them, so it signed and verified ECDSA over sha256(sha256(bytes)). The Go node signs and verifies
sha256(bytes). Every secp256k1 path in the SDK now hashes once. A double-hashed signature fails verification, and
nothing in the SDK still makes or accepts one.

- `keyslot.sign` (secp256k1) is ECDSA over sha256(payload), DER-encoded, on NodeHost and BrowserHost.
- `crypto.secp256k1.sign` and `crypto.secp256k1.verify` work over sha256(message), DER-encoded, on both hosts.
- `crypto.secp256k1.signDigest` and `crypto.secp256k1.verifyDigest` (NodeHost) work over the 32-byte digest as
  given. `secp256k1SignDigest` signs with `signRecoverable`. `secp256k1VerifyDigest` recovers the key with recovery
  ids 0 and 1, and accepts a 33- or 65-byte public key. A digest that is not 32 bytes is refused (`invalid-params`).
  New `secp256k1SignMessage` and `secp256k1VerifyMessage` (`src/utils/wasmCrypto.js`) take the message.
- Deployment authorizations (`"secp256k1-sha256"`) are ECDSA over sha256(canonical bytes), hashed once:
  - `protectModuleArtifact` signs the digest with `signRecoverable`.
  - `createHdWalletSigner`'s `signDigest` and `createHdWalletVerifier`'s `verifyDigest` take the sha256 as given.
    Never pass hd-wallet-wasm's `secp256k1.sign`, which hashes again.
  - node:crypto verifies them with `crypto.verify("sha256", bytes, ...)`.
  - Authorizations signed by SDKs before 0.9.5 are double-hashed and no longer verify. Re-sign them.
- The typed `BoolValue` answer of a verify reads the hosts' `{result}` object. It used to answer true for any object,
  so `crypto.secp256k1.verify` answered true for a bad signature through the typed hostcall.
- The worker harness's hostcall channel keeps a host error's typed code (`hostcallCode`), and a `RangeError` or
  `TypeError` that crossed it still answers `invalid-params`.

## 0.9.4

### The JS hosts answer keyslot, ipfs, protocol and pubsub.list_topics

- `typedDispatch.js` maps these operations the way the Go node does (`sdn-server internal/modulert/typed_hostcall_ops.go`).
  Before, they had no mapping, so the hosts dropped their answers and got their inputs in the wrong form.
  - `keyslot.sign` sends `{slotId, algorithm, payload}`. `algorithm` is the `cryptoAlgorithm` name, and `payload` is base64.
    The `signature` comes back on raw `data`.
  - `keyslot.unwrap` sends `{slotId, ephemeralPublicKey, nonce, ciphertext}`, all base64. The `plaintext` comes back on
    raw `data`.
  - `protocol.request` sends `{target, protocolId, timeoutMs, payloadBase64}`. The answer bytes come back on raw `data`.
  - `pubsub.list_topics` answers with the `topics`, sorted, in list `items`.
  - `ipfs.cat` answers on raw `data`. `ipfs.dag_get` answers on raw `data` as dag-json, with keys sorted like Go's
    encoding/json.
  - `ipfs.ls` answers in list `links`. `ipfs.pin_add` and `ipfs.pin_rm` answer the sorted `Pins` in list `items`.
    `ipfs.pin_ls` answers in list `pins`, sorted by CID.
  - `ipfs.id` answers in the `IpfsResult` record and list `addresses`. `ipfs.swarm_peers` answers in list `peers`,
    with each Go duration as `LATENCY_MS`.
  - `ipfs.name_resolve`, `ipfs.name_publish` and `ipfs.pubsub_publish` also follow the Go node's shapes.
- A byte answer can be a `Uint8Array`, an `ArrayBuffer`, a typed view, base64 text (the Go semantics) or
  `{__type: "bytes", base64}`. If there are no bytes, the call fails with a typed `failed`.
- NodeHost and BrowserHost route the rest of the Go node's ipfs operations (`IPFS_ADAPTER_OPERATIONS`) to the ipfs
  adapter as `adapter.<method>(params)` or `adapter.invoke(method, params)`. These are `ls`, `pin_add`, `pin_rm`,
  `pin_ls`, `dag_get`, `id`, `swarm_peers`, `name_resolve`, `name_publish` and `pubsub_publish`.

### Every parity lane serves the hostcall bridge

- A module that imports `space_data_module_host` (`typedHostcall.hpp`) now runs in every parity lane. Before, it
  could not even load on the WasmEdge lanes: it exited 1, even for methods that make no call.
- `plugin.getConfig` answers with the case's config as one `ModuleConfig` on raw `config`, the same answer the JS hosts
  give. Every other operation answers STATUS FAILED `unsupported`.
- Parity fixtures take `config`, on the fixture or on a case. A case's `config` replaces the fixture's, and the default
  is `{}`.
- The browser lane answers through the SDK's typed dispatch.
- The WasmEdge lanes run such an artifact on the SDK runner (`wasmedge_wasi_threads_runner.c`, now version 2), even
  single-threaded, because the WasmEdge CLI provides no host imports. The runner replays the `$PIV` answers that the
  orchestrator encodes with the SDK's own encoder and stages beside the module (`--sdm-hostcall-config`,
  `--sdm-hostcall-unsupported`).
- The Docker parity image copies the runner after the patched WasmEdge build, so a runner change no longer rebuilds
  WasmEdge.

## 0.9.3

- `sdm_piv::Config` (typedHostcall.hpp): a path to an item past the end of a NumberList or StringList
  ("targets.0.sources.5") is missing, like any other missing key. It used to answer the list's entry, so `has()`
  stayed true and a module finding a list's end by probing "key.N" looped forever.
- `encodeModuleConfig` leaves out keys whose value is null (it threw), as the Go node does.
- `ConfigTable::count(key)`: the length of a NumberList, StringList or TableList, so a module iterates 0..count-1
  instead of probing.

## 0.9.2

### plugin.getConfig answers with one ModuleConfig FlatBuffer

- `plugin.getConfig` answers on raw `config` with one `ModuleConfig` FlatBuffer (`schemas/runtime/ModuleConfig.fbs`,
  file identifier `MCFG`, not size-prefixed) in place of the list `entries` of aligned `ConfigEntry` records. Each
  aligned record was about 536 bytes whatever it held, and nested values were flattened to dotted keys. A
  terrain-serving module with a 2.8 MB number index went from 601 to 2,422 wasm memory pages per instance. The
  FlatBuffer stores values compactly: a list of 1,000,000 numbers is 8 MB, and the guest's heap grows by that much.
- HostOps changes (the Go node mirrors these): the HostOps `ConfigEntry` table and the `configEntryKind` enum are
  gone, and `HOST_OPERATIONS["plugin.getConfig"]` is `{ rawOut: ["config"] }`.
- The JS hosts (`src/host/typedDispatch.js`) encode the host's `config` option with `encodeModuleConfig`. Number
  arrays become `NumberList`, string arrays `StringList`, and nested objects or arrays of objects `TableList`. Keys are
  sorted and `null` / `undefined` values are left out. A value with no config kind (a Date, or a list mixing kinds) is
  a typed `failed`.
- `typedHostcall.hpp` gains `sdm_piv::get_config()`. It returns an `sdm_piv::Config` that keeps the response, verifies
  the `ModuleConfig` and reads it in place: `ok()`, `error_code()`, `error_message()`, `root()` (the verified
  `sdn::runtime::ModuleConfig`), `byte_size()`. Lookups by key or dotted path are `string(key, def)`,
  `number(key, def)`, `boolean(key, def)`, `numbers(key)` (an `sdm_piv::Span<double>` in place), `strings(key)`,
  `tables(key)`, `table(key, i)` / `table(key)` (an `sdm_piv::ConfigTable` with the same lookups), `entry(key)`,
  `has(key)` and `kind(key)`. Dotted paths keep the old flattened names working: `targets.0.provider_id`,
  `widths.1`, and `settings.depth` for a nested object. Modules that read `entries` port mechanically.

## 0.9.1

### The JS hosts answer the Go node's operations completely

- `src/host/typedDispatch.js` has adapters for `plugin.getConfig`, `node.peerId` / `node.publicKey`, `secrets.*`,
  every `storage.*` operation (`write`, `query`, `delete`, `expire`, `ingest_with_source`, `flatsql_query_stream`,
  `flatsql_epoch_stream`, `query_sandboxed`, `query_surface`, `flatsql_cache_key`), `p2p.peers_snapshot` /
  `standards_snapshot` / `pnm_history` / `latest_dataset`, `node_status_read.status` and
  `node_activity_read.activity`. They used to take the generic path, which dropped their list and raw ports. The
  mapping mirrors the Go node's typed path (`sdn-server/internal/modulert/typed_hostcall_ops.go`): the same
  handler-shaped requests and answers, with bytes as `Uint8Array` instead of base64. `plugin.getConfig` flattens the
  config into dotted `ConfigEntry` keys (`targets.0.provider_id`).
- NodeHost and BrowserHost serve `plugin.getConfig` from a new `config` option (default `{}`), and serve the secrets,
  storage, p2p and node operations through capability adapters (`capabilityAdapters.secrets` / `storage` / `p2p` /
  `node`, see `src/host/adapterOperations.js`). An adapter method can answer synchronously, in which case it also works on
  the sync bridge, or with a Promise. Both hosts list the operations and their capabilities (`secrets`,
  `storage_ingest`, `p2p_read`, `node_status_read`, `node_activity_read`, and on NodeHost also `storage_query` /
  `storage_write`).
- Typed error codes: a BrowserHost capability refusal is `not-authorized`, and a string or list that does not fit
  its aligned record is `too-large` (as on the Go node).

### HostOps changes (the Go node mirrors these)

- SQL values travel in FlatSQL's own tagged parameter encoding: value after value, a u8 tag (0 null, 1 bool, 2 i64,
  3 f64, 4 string, 5 bytes), a u32 little-endian payload length, then the payload. Text and bytes can be any length.
  `storage.flatsql_query_stream`, `storage.query_sandboxed` and `storage.flatsql_cache_key` take raw `params` in
  place of the list `sql_params`. A `query_sandboxed` rows answer carries raw `cells` (row-major) in place of the list
  `cells`. The `SqlValue` table and the `sqlValueKind` enum are gone. `encodeSqlValues` / `decodeSqlValues` and
  `SQL_VALUE_TAGS` (`space-data-module-sdk/runtime-contracts`), and `sdm_piv::SqlValues` / `read_sql_values`
  (`typedHostcall.hpp`), write and read the encoding.
- `storage.ingest_with_source` takes a new list `provenance_attributes` (`ProvenanceAttribute {NAME 128, VALUE
  255}`) for descriptive provenance (method, units, date range, counts). The runtime `IngestRequest` Provenance has
  the same information as `ATTRIBUTES: [Header]`.
- Wider identity fields: `P2pPnmEntry.FILE_ID` and `P2pLatestDataset.PNM_FILE_ID` 16 -> 255;
  `StoredRecordMeta.LICENSE` and `StorageIngestParams.LICENSE` 64 -> 128; `StorageIngestParams.CONTENT_KEY_ID`
  64 -> 128; `Provenance.ETAG` 128 -> 255, `PARSER` 64 -> 128, `PARSER_VERSION` 32 -> 64.
- `secrets`, `node_status_read` and `node_activity_read` are in `RecommendedCapabilityIds`.

## 0.9.0

Typed contracts 1.0: the module runtime's frames and hostcalls are SDS FlatBuffers; the JSON hostcall envelope is
still answered until every module is typed.

### The SDK JS hosts answer typed hostcalls

- `createHostcallBridge` (and with it NodeHost, BrowserHost, the browser and worker harnesses and the WASI thread
  pool) answers an SDS `$PIV` hostcall with a `$PIV` response. `src/host/typedDispatch.js` turns the call's aligned
  records and raw / list frames into the arguments each host operation already takes, and the operation's answer
  into its result record and frames. Errors come back as `ERROR_CODE` (`not-authorized`, `sandbox`, `unsupported`,
  `invalid-params`, `timeout`, `too-large`, `failed`). The JSON envelope is still answered until every module is
  typed (sdk-compliance-typed-only).
- The SDK compiler stages the typed module runtime in every C++ compile: `typedHostcall.hpp` (`sdm_piv::call`) with
  `HostOps_aligned.h`, and the runtime types a module's ports carry (`HttpRequest_generated.h`,
  `IngestRequest_generated.h`, `FlowNotice_generated.h`, ...).
- `http.request` passes the redirect mode to fetch (typed `NO_REDIRECTS`). BrowserHost answers with the response url.
- The sync bridge no longer leaves a refused async operation's rejected promise unhandled (it crashed the process
  when the operation's capability was not granted).

### Hostcalls on the invoke ABI (SDS $PIV, aligned-binary records + raw frames)

Hostcalls on the SDK's documented invoke ABI (typed contracts 1.0: the JSON interface replaced, nothing else changed).

- A module's call to its host is an SDS `$PIV` request in the module -> host direction, the same envelope as the
  README's "Canonical Invoke ABI": `PIVRequest.METHOD_ID` is the operation and its frames sit in `PAYLOAD_ARENA`,
  named by `TAB.PORT_ID`. The host answers with a `$PIV` response carrying the result frames, or `STATUS` FAILED with
  `ERROR_CODE` (`HOSTCALL_ERROR_CODES`) and `ERROR_MESSAGE`. This replaces the JSON meta and binary segments; no
  base64 is involved.
- Frames use the FlatBuffers aligned binary layout. "params" and "result" are one fixed-size record each
  (`WIRE_FORMAT` ALIGNED_BINARY, `TYPE_REF` `HostOps.fbs` + root type + `BYTE_LENGTH`). A list port is a run of
  records at a fixed stride (`BYTE_LENGTH` 0, a variable-length aligned stream). A raw port carries unbounded bytes
  verbatim: bodies, record streams, urls, sql, paths.
- `schemas/runtime/HostOps.fbs` holds the operations' records, generated with `--aligned` into
  `src/generated/runtime/aligned/` (TS/JS, plus `HostOps_enums`) and `cpp/HostOps_aligned.h` (with its enums).
  Strings are capped at 255 bytes or less. A value that does not fit is refused, never truncated. Aligned records
  have no schema defaults, so every field is phrased so that zero is the default (`NO_REDIRECTS`, `NO_PIN`, ...).
- `HOST_OPERATIONS`: every operation the hosts serve today, under its current name (the Go node's and the JS
  hosts'), with its params / result records, list ports, raw ports and capability.
- `encodeHostCall` / `decodeHostCall` / `encodeHostCallResult` / `decodeHostCallResult` / `isTypedHostCall` are built
  on the existing `src/invoke/codec.js`. `encodeHostOpsRecord` / `encodeHostOpsList` build records from field values.
  `src/host/cpp/typedHostcall.hpp` is the C++ guest call: `sdm_piv::call` takes an aligned struct plus
  `sdm_piv::raw` / `sdm_piv::list` frames, and results are read in place. It refuses a truncated response; the JSON
  bridge cut one silently.
- `src/invoke/codec.js`: the encoder now accepts a variable-length aligned stream (`byteLength` 0), as the decoder and
  the guest glue (`OutputTypeMatches`) already did.

### Module runtime contracts as typed FlatBuffers

The module runtime contracts as typed FlatBuffers (typed-contracts 1.0, owner 2026-10-13: "flatbuffer SDS only"; no
JSON forms kept).

- `schemas/runtime/*.fbs` (namespace `sdn.runtime`): `TimerTick` (TICK), `HttpRequest` (HREQ), `HttpResponse` (HRSP),
  `ModuleConfig` (MCFG), `IngestRequest` (INGQ), `IngestResult` (INGR), `FlowNotice` (FNTC). TICK, HREQ and HRSP were
  registered in the shared catalog by name only; they now have IDL. MCFG, INGQ, INGR and FNTC are new catalog entries.
- `npm run generate:runtime-contracts` (`scripts/generate-runtime-bindings.mjs`) emits TS/JS (object API, schema case
  kept, as the SDS bindings) and C++ headers into `src/generated/runtime/`.
- `space-data-module-sdk/runtime-contracts`: the bindings plus `encode*` / `decode*` per frame over plain objects and
  `identifierOf`. An HttpRequest's CONTEXT (a typed FlatBuffer the module chooses) comes back verbatim in its
  HttpResponse, so a module's job state travels typed with its request.
- These replace, in the node and the modules that follow: the `sdn-timer-tick` frame, the `hostcap/http-request` JSON
  request and JSON / `$HRB` response, the `plugin.getConfig` JSON, the `storage.ingest_with_source` meta and result
  JSON, and the JSON status / report / unchanged-notice frames.

### Tests

- The opt-in runtime matrix (`SPACE_DATA_MODULE_SDK_ENABLE_RUNTIME_MATRIX=1`) runs again: its fixture declares
  concrete SDS port types (its own `RuntimeMatrix.fbs` / `RTMX` identity through the compiler's `catalog` option)
  instead of wildcard ports, which the tightened manifest rules refuse.

## 0.8.27

The licensing challenge request can carry the requester's \$EPM.

- `encodeLicensingChallengeRequest({ ..., requesterEpm })` writes
  `REQUESTER_EPM`. The key server keeps it and, for a module published with an
  xpub allowlist, verifies it when the requester proves its signing key: the
  EPM must be signed by that key and carry the account key's proof that it
  authorised the key. Without the field an allowlisted grant cannot succeed.
  Optional: omitted, the request is byte-identical to 0.8.26's.

## 0.8.26

Documents how a size-prefixed FlatBuffer record is built: by a size-prefixed
finish, not by writing a length in front of an unprefixed buffer.

- README, "Size-prefixed records": FlatBuffers aligns each field relative to the
  start of the buffer. A size-prefixed finish (`FinishSizePrefixed`,
  `finishSizePrefixed`, `flatc --binary --size-prefixed`) lays the record out
  so that the 4-byte prefix comes before an aligned root. A length written in
  front of an unprefixed buffer moves every field by 4 bytes. Eight-byte fields
  are then misaligned, and aligned `VerifySizePrefixedBuffer`, which a module's
  generated readers run, refuses the record.
- flatc-wasm's `generateBinary(schema, json, { sizePrefix: true })`, the
  default, writes the length in front in JS. Found forwarding HPOP's
  `$PRW` trajectories (PPE `double` coefficient vectors) into
  conjunction-assessment: flatc `--size-prefixed` output verified, and the
  flatc-wasm prepended record did not. Build size-prefixed records with the
  size-prefixed finish, or run flatc with `--size-prefixed`.
- Testing: the wasi-threads runner and the Docker parity image apply the full
  SDN WasmEdge 0.16.4 patch set (atomic wait, stop token, fault jump, atomic
  memarg offset), in SDN's order. The runner identity hash covers all four.

## 0.8.25

One invoke can start more wasi-threads than the pool holds, and any guest
thread can start threads. Conjunction screening spawns a coarse wave and then a
refine wave of threads in one call. With a browser pool of 8 and waves of 5, the
second wave's spawn was declined and `std::thread` aborted with `unreachable`.

- Browser and Node share one pool protocol, `src/host/wasiThreadPool.js`: a
  `SharedArrayBuffer` with a slot per worker. A pool worker blocks on its slot
  between threads. A spawner on any thread claims an idle slot, writes the tid
  and start argument, and notifies it. The worker frees the slot when
  `wasi_thread_start` returns. No step needs an event loop. Through 0.8.24 a
  browser worker was sent each thread by message and went idle only when the
  spawner, which is blocked in the guest for the whole invoke, handled its
  `{t:"exit"}`. One invoke could therefore spawn at most `poolSize` threads in
  total. A pool now bounds how many threads run at once.
- Node reuses its workers. Through 0.8.24 it started a worker per spawn, and a
  finished worker was only joined and uncounted on the blocked event loop. So
  an explicit `poolSize` had the browser's limit, and a guest that started
  thousands of threads kept thousands of workers. The pool now grows on demand,
  to `poolSize` or to 1024 workers without one, from whichever thread spawns.
  Idle workers do not keep the process alive. Measured: 14,000 threads in one
  invoke ran on 7 workers.
- A guest thread's `wasi.thread-spawn` is the pool's. Through 0.8.24 a spawn
  from any thread but the main one returned -1.
- A spawn that finds every worker busy waits up to `spawnWaitMs` (default
  250 ms) for one to finish before `wasi.thread-spawn` returns -1. Node waits at
  most 2 ms, then starts a worker if it has room. The wait covers a joined
  thread whose worker has not yet returned; measured in headless Chromium it is
  0 to 30 µs. After one wait runs out, later spawns from that thread are
  declined at once until a thread finishes. `spawnWaitMs: 0` never waits.
- `spawnReport()` counts spawns from every thread and adds `waited` (and
  `workers` in Node). `onSpawnDeclined` fires for the owning thread's spawns. A
  Node worker started by a guest thread reports a guest fault on stderr only.
- A guest thread that traps retires its worker.
- The browser harness passes `wasiThreadSpawnWaitMs` and `wasiThreadPoolSize`
  through to `createWasiThreadSpawn` (`spawnWaitMs`, `poolSize`).
- `nodeSyncFsIo` with `root: "/"` (or another filesystem root) reaches the
  paths under it. It returned `ACCESS` for every path, because the containment
  check compared against `"//"`.
- The worker scripts changed (`wasiThreadBrowserWorker.mjs`,
  `wasiThreadWorker.mjs`, the `wasi-thread-pool` blob bundle), and the browser
  worker now imports `wasiThreadPool.js`, which the served host directory must
  include. A bundle that inlines the SDK host must be rebuilt against 0.8.25. A
  browser worker script from an older SDK still works with a 0.8.25 host, with
  the old limit.
- Tests: `test/wasi-thread-pool-reuse.test.js` covers the protocol. In
  `test/wasi-thread-pool-reuse-guest.test.js` a guest spawns, in one invoke, 3
  waves of `poolSize - 1` threads, 3 waves of `poolSize`, and 3 waves spawned by
  a non-main guest thread. It runs in Node, in headless Chromium, Firefox and
  WebKit, and across the three parity lanes; the browser and parity runs are
  env-gated. The T9 browser scenario #3 now passes `spawnWaitMs: 0`: its 7th
  spawn comes while all six threads run.

## 0.8.24

Compiles stop filling the temp dir. One workstation had collected 497
per-process emception copies (about 159 MB each) and 647 compile dirs, about
79 GB.

- `compileModuleFromSource` removes its `space-data-module-sdk-compile-*` dir
  before it returns or throws. With `keepTempDir: true` a successful compile
  keeps it: `result.tempDir` is set and `cleanupCompilation(result)` frees it,
  as before. A failed compile always removes it.
- Behavior change: with neither `outputPath` nor `keepTempDir`,
  `result.outputPath` and `result.tempDir` are `null`. Use `result.wasmBytes`.
  A build that reads files from `result.tempDir`, such as the intermediate
  `plugin-invoke-bridge.o`, must pass `keepTempDir: true`.
- The patched emception tree is one shared root per user,
  `<tmpdir>/space-data-module-sdk-emception-node-v1-<version>-<fingerprint>-u<uid>`,
  instead of a copy per process that was never removed. The key covers the
  patch, the `sdn-emception` version and a sha256 of its files. The root is
  built in a staging dir and renamed into place, so concurrent processes
  share it safely. A root that fails its content check is rebuilt.
- Dirs left by 0.8.23 and earlier (`space-data-module-sdk-emception-node-<pid>`
  and `space-data-module-sdk-compile-*`) are not removed automatically.

## 0.8.23

- The emcc single-thread lane (emception, and system Emscripten for
  `sharedMemory` builds) compiles the generated invoke bridge and the embedded
  manifest with the module source's own flags (`-O3 -mbulk-memory -DNDEBUG`).
  Every earlier release built both objects at `-O0`. The bridge copies every
  request and response payload. Measured under the WasmEdge 0.16.4
  interpreter on an echo module, a payload byte that goes in on stdin and
  comes back on stdout cost 878 wasm instructions before this change and
  about 2 after it. That is roughly 285 per request byte and 565 per
  response byte before.
- The wasi-sequential and wasi-threads lanes already used these flags and are
  unchanged.
- Artifact bytes change for every emcc-lane module, so rebuild those modules
  with 0.8.23. The single-file bundle vectors are regenerated for the same
  reason.

## 0.8.22

Host I/O for the FlatSQL partition store (docs/isomorphic-pthreads.md §5).

- `createWasiThreadSpawn` takes an explicit `poolSize`: the browser pre-starts
  exactly that many workers, independent of `hardwareConcurrency - 1`, and Node
  caps its live guest threads. Explicit pools arm partially. Spawns beyond the
  pool return -1 and are reported through `onSpawnDeclined` and
  `spawnReport()`. `onGuestError(instanceId, tid, error)` reports guest traps
  and dead pooled workers. `extraImports` descriptors give every worker its own
  import objects, such as FlatSQL's `env.flatsql_io_*`.
- The FlatSQL I/O worker (`space-data-module-sdk/host/flatsql-io`): a
  multi-slot SharedArrayBuffer request ring, an I/O worker over OPFS or memory
  that holds every handle and never blocks, deferred opens and pre-open,
  256 KiB write steps, revocation, supervision and restart, a head mirror, and
  the store Web Lock. Every request completes with a status; nothing times
  out or throws into a guest.
- `space-data-module-sdk/host/flatsql-io/node`: synchronous `fs` per worker
  over a shared virtual-handle table.
- New `flatsql_io` flags `CREATE_PARENTS` (0x0100), `UNLINK_IF_UNUSED` (0x0200)
  and `OPEN_DEFERRED` (0x0400), and status `BUSY` (-7).
- One `flatsql_io` conformance script for every host, and a browser capability
  probe with the local-store gate.
- `space-data-module-sdk/host/worker-bundles`: the pool worker and the I/O
  worker as self-contained scripts for blob: URLs.
- FlatSQL link shim v2 (`FLATSQL_LINK_SHIM_V2_WASM`): a mailbox over shared lane
  memory with polling-bounded waits. v1 is unchanged.
- The wasi-threads host no longer throws while loading when it is bundled
  without `import.meta.url` (IIFE bundles, blob: module workers).

## 0.8.21

- A module built with both the direct and the command surface exports
  `__wasm_call_ctors`: the main-thread pthread setup and the global
  constructors, without `main`, at most once per instance. Direct hosts run
  `_initialize`, otherwise `__wasm_call_ctors`, before the first direct call:
  the browser harness (`surface: "direct"`), the wasi-threads WasmEdge runner
  (`--sdm-direct`), `createStandaloneHarness("wasmedge", path, { surface:
  "direct" })` and `runParityHarness({ surface: "direct" })`. In 0.8.20 the
  direct surface of such a module ran neither, so namespace-scope C++ objects
  stayed zero-filled and a threaded module's main thread had no pthread
  descriptor. Rebuild those modules with 0.8.21.
- A guest thread that traps is reported by its own worker, on stderr in Node
  and on the console in a browser. The thread joining it stays blocked.
