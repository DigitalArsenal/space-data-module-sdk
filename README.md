# Space Data Module SDK

`space-data-module-sdk` defines the canonical Space Data module architecture for
WebAssembly artifacts: an embedded FlatBuffer manifest, canonical ABI exports,
a stable capability vocabulary, single-file packaging, and the signing and
transport records used to move modules between hosts.

This repository is the source of truth for module-level concerns:

- `PluginManifest.fbs` and manifest codecs
- embedded manifest exports inside `.wasm` modules
- standards-aware compliance and capability validation
- module compilation and protection
- the REC+MBL single-file container
- deployment authorization plus SDS publication records (`REC`, `PNM`, `ENC`)
- the first canonical module hostcall/import ABI surface
- the canonical runtime-host model for append-only standards rows, host-managed
  runtime regions, and dynamic module installation/loading
- shared module-level testing/runtime harnesses, including the WasmEdge
  process runner used by package-level validation suites

<p align="center">
  <img src="docs/architecture.svg" alt="Module architecture overview" width="820" />
</p>

## Shared Harness Ownership

This repo owns the generic module-side runtime harnesses used across the stack:

- `createModuleHarness(...)` for process and WasmEdge-backed module invocation
- `resolveModuleHarnessLaunchPlan(...)` for portable launch planning
- `buildWasmEdgeEmscriptenPthreadRunner(...)` plus the shared native runner
  source and runner-level pthread smoke test

Flow-specific standalone harnessing now lives in host runtime packages that
layer flow enqueue/drain behavior on top of the SDK runtime host. Package-
specific validation suites, including conjunction replay/V&V, are expected to
sit on top of these shared harnesses instead of defining their own runtime
process model.

## Canonical Runtime Host

The SDK now owns the durable runtime identity model used by OrbPro, browser and
server SDN hosts, and the evolving WasmEdge harness:

- standards rows are addressed only by `($SCHEMA_FILE_ID, rowId)`
- `rowId` is append-only and never reused
- aligned-binary runtime state is addressed only by `(regionId, recordIndex)`
- raw pointers remain internal execution details and are not durable APIs

The minimal host surface lives under `src/runtime-host/` and covers three
responsibilities:

- `createFlatSqlRuntimeStore()` for append-only row handles and row resolution
- `createFlatBufferStreamIngestor()` for little-endian size-prefixed FlatBuffer
  transport ingest into host-owned row storage without JSON transcoding
- `createModuleFlatBufferStreamPump()` for feeding those same FlatBuffer stream
  chunks into a resident stateful module instance without JSON envelopes
- `createRuntimeRegionStore()` for host-allocated aligned-binary regions and
  externally backed record-view descriptors
- `createModuleRegistry()` for dynamic install/load/unload/invoke

`createRuntimeHost()` composes those stores into the canonical SDK host model.
OrbPro layers entity/view helpers on top of that host instead of inventing a
separate durable identity model.

The canonical FlatBuffer-to-FlatSQL streaming contract is documented in
[`docs/flatsql-streaming-standard.md`](./docs/flatsql-streaming-standard.md).

## Module Artifact Model

A compliant module built with this SDK is always a valid `.wasm` artifact with:

- an embedded `PluginManifest.fbs`
- exported manifest accessors:
  - `plugin_get_manifest_flatbuffer`
  - `plugin_get_manifest_flatbuffer_size`
- canonical invoke exports when the artifact supports direct in-memory calls:
  - `plugin_invoke_stream`
  - `plugin_alloc`
  - `plugin_free`
- an exported `_start` entry when the artifact supports WASI command mode
- optional `MBL` bundle metadata carried in one appended SDS `REC` trailer for:
  - manifest bytes
  - resolved deployment plans and input bindings
  - deployment authorization
  - auxiliary FlatBuffer or raw payloads
- optional appended SDS FlatBuffer publication records in that same trailing
  `REC` container carrying:
  - `MBL` single-file bundle metadata
  - `PNM` digital-signature/publication metadata
  - `ENC` encrypted-delivery metadata

Single-file bundling appends one SDS `REC` trailer to the end of the wasm
payload. That trailer carries an `MBL` record for the bundle contents and may
also carry `PNM` / `ENC` publication metadata when the artifact is signed or
encrypted.

The module contract stays the same whether the artifact is loaded directly,
wrapped in a deployment envelope, or shipped as one bundled `.wasm` file.

## Canonical Invoke ABI

Modules can now declare one or both canonical invoke surfaces in
`manifest.invokeSurfaces`:

- `direct`: in-memory invocation through `plugin_invoke_stream`
- `command`: WASI command-mode invocation through `_start`

Both surfaces consume and produce the SDS `PIV` FlatBuffer envelope
(`file_identifier "$PIV"`). `PIV.REQUEST` and `PIV.RESPONSE` route SDS payload
frames by `TAB.PORT_ID` using a shared `PAYLOAD_ARENA`. `TAB.WIRE_FORMAT`
declares whether each frame body is a regular FlatBuffer or an aligned-binary
payload. Command mode reads one `PIV` request from `stdin` and writes one `PIV`
response to `stdout`. Direct mode takes the same request bytes from guest
memory and returns response bytes in guest memory. Direct-mode hosts must pass
request and response-length pointers allocated by the module's `plugin_alloc`;
the generated bridge validates those guest-memory ranges and returns a
canonical `invalid-request-pointer` response, or `0` for an invalid
response-length pointer, instead of dereferencing arbitrary addresses. When a
PIV request has an empty `PAYLOAD_ARENA`, the generated direct bridge treats
`TAB.OFFSET` as an absolute guest-memory pointer only if that range was
allocated by `plugin_alloc`; otherwise it fails closed with
`invalid-request-pointer`. Public JS decoders can materialize the same
empty-arena TAB offsets by passing `{ externalArena }` to
`decodePluginInvokeRequest` or `decodePluginInvokeResponse`.
Public JS encoders can also emit empty-arena PIV descriptors by passing
`externalArena` to `encodePluginInvokeRequest` or
`encodePluginInvokeResponse` and supplying frame `offset`/`size` values into
that arena. Browser direct-mode harness invocation requires `externalArena` to
be a full view of the module's active SharedArrayBuffer-backed memory and
passes frame `offset`/`size` descriptors through without copying the selected
frame bytes into a separate allocation. The browser direct harness also authors
the PIV request envelope itself into `plugin_alloc`-owned module memory before calling
`plugin_invoke_stream`; it does not route external-arena direct calls through a
JS-owned `invokeRaw` request-byte frame. Command-mode invocation rejects
`externalArena` because stdin has no guest-memory address space.

SDS `TAB` is the canonical transport descriptor. It preserves port id, payload
offset/size, alignment, wire format, type identity, ownership, mutability, and
frame id. Older SDK-local invoke descriptors and fields are not part of the
wire ABI. For stream-pump compatibility, the SDK uses `TAB.FRAME_ID` as packed
stream bookkeeping: `(sequence << 1) | endOfStream`.
Source-built modules can set this on an emitted output frame with
`plugin_set_output_stream_frame(outputIndex, sequence, endOfStream)` or set the
raw frame id with `plugin_set_output_frame_id(outputIndex, frameId)`.

### Size-prefixed records

A size-prefixed FlatBuffer is not an unprefixed buffer with a length written in
front of it. FlatBuffers aligns each field relative to the start of the buffer.
A size-prefixed finish lays the record out so that the 4-byte prefix comes
before an aligned root:

- C++: `FinishSizePrefixed`;
- JS: `finishSizePrefixed`;
- `flatc --binary --size-prefixed`.

Writing a length in front of an unprefixed buffer moves every field by 4
bytes. Eight-byte scalars and vectors, such as `double` and `long`, are then
misaligned. `VerifySizePrefixedBuffer` with alignment checks, which a module's
generated readers run, refuses the record.

- Build size-prefixed frames with the generated builder's size-prefixed finish,
  or with `flatc --binary --size-prefixed` from JSON.
- flatc-wasm 26.1.38 and later: `generateBinary(schema, json)` with
  `sizePrefix: true`, the default, runs `flatc --binary --size-prefixed` and
  produces such a record. Pass `sizePrefix: false` for an unprefixed record.
  Earlier versions write the length in front in JS; `VerifySizePrefixedBuffer`
  refuses their record when it has an 8-byte field.
- Forward a module's size-prefixed output frames unchanged. Do not strip the
  prefix or add one.

For simple single-input / single-output methods, command mode also supports a
raw shortcut:

```bash
wasmedge module.wasm --method echo < input.fb > output.fb
```

That shortcut is only valid when the method declares exactly one input port and
at most one output port.

Source-built modules can include `space_data_module_invoke.h` and use the
generated helper functions to read the active invocation inputs and emit SDS
outputs. The reference invoke examples live in
[`examples/invoke-echo`](./examples/invoke-echo):

- `manifest.direct.json`
- `manifest.command.json`
- `manifest.hybrid.json`
- `module.c`

Input and output ports can independently declare regular `flatbuffer` payloads
or `aligned-binary` layouts. Mixed contracts are valid. When a port advertises
an `aligned-binary` layout, it must also advertise a regular `flatbuffer`
fallback for the same schema in the same accepted type set. A module can accept
a regular `OMM.fbs` request and emit an aligned-binary `StateVector.fbs`
response, provided the output port also declares the regular `StateVector.fbs`
fallback and the aligned type ref carries the correct layout metadata.

## Runtime Portability

The module format is language-neutral. A host can load modules from this SDK
anywhere it can:

- instantiate WebAssembly
- read FlatBuffers
- honor the module capability and host ABI contract

That architecture is intended to stay portable across the common WebAssembly
and FlatBuffer host environments:

- browser
- Node.js
- C#
- Go
- Java
- Kotlin
- Python
- Rust
- Swift

This repo currently includes:

- the JavaScript reference implementation for manifest, compliance, auth,
  transport, bundle handling, and compilation
- deterministic REC+MBL conformance vectors under
  [`examples/single-file-bundle/vectors`](./examples/single-file-bundle/vectors)
- reference Node and browser hosts plus the legacy sync `space_data_module_host` bridge for
  sync-safe guest hostcalls

The current host/runtime contract is two-tiered:

- raw guest `space_data_module_host` imports stay sync-only
- generic async capabilities such as filesystem, network, IPFS, and protocol
  adapters are exposed through `NodeHost`, `BrowserHost`,
  `createRuntimeHost()` capability registries, and the browser/module harness
  `callHost(...)` APIs

Hosts can wire those async capabilities either through the built-in reference
implementations or through explicit `capabilityAdapters` keyed by capability
id (`filesystem`, `network`, `ipfs`, `protocol_handle`, `protocol_dial`). That
generic async capability boundary is the canonical SDK contract for awaited
host services; keep it aligned across Node, browser, and runtime-host entry
points.

For data modules, [choose storage on the host](docs/browser-wasmedge-isomorphic.md#choosing-storage-on-the-host).
Use `storage` or `capabilityAdapters.storage` for one record service, or bind
`storage_query`, `storage_write` and `storage_ingest` separately. The same
WASM artifact can run with memory, persistent files or a remote backend.

## Runtime Targets

Manifests can declare coarse runtime targets in `manifest.runtimeTargets`.

If a manifest declares `runtimeTargets: ["wasi"]`, this SDK treats that as
"standalone WASI, no host wrapper required." In practice that currently means:

- the artifact must declare the `command` invoke surface
- declared capabilities must stay within the pure WASI subset:
  `logging`, `clock`, `random`, `filesystem`, `pipe`
- hosted protocols may only use `wasi-pipe` transport

If a manifest declares `runtimeTargets: ["wasmedge"]`, this SDK treats that as
the preferred server-side target when the guest needs network-oriented runtime
features such as sockets or TLS. Plain `wasi` remains the strict portability
baseline; `wasmedge` is the practical higher-capability target.

If a manifest declares `runtimeTargets: ["browser", "wasmedge"]`, this SDK
treats that as the explicit "one binary for both" profile. That pair now
defaults to a shared `single-thread` artifact so the compiled wasm can be loaded
unchanged by the browser harness and the WasmEdge harness.

### Composed flows derive their targets

A COMPOSED flow artifact (`space-data-module flow compile`) does not declare
its own `runtimeTargets` — it **derives** them, inside the universe a composed
artifact can reach at all (`browser` + `wasmedge`; the flow runtime template is
never a standalone `wasi` command, a `node` package, a `desktop` bundle or an
`edge` worker). Two things narrow that universe:

1. **Every part's declaration**, tested with `runtimeTargetSatisfies` — THE
   SAME function every loader uses, so a declaration cannot mean one thing to
   the compiler and another at the door. A flow runs only where all of its
   parts run. A part that declares nothing constrains nothing. `wasi` is the
   strict portability baseline rather than a fourth runtime, so a part
   declaring it admits both legs — unless that part's own capabilities say
   otherwise (`pipe` is in both the standalone-WASI subset and the
   browser-incompatible set).
2. **The capability union.** A capability in `BrowserIncompatibleCapabilityIds`
   (`wallet_sign`, `tcp`, `storage_write`, …) drops `browser` regardless of what
   anything declared, because the composition provably cannot run there. This is
   the proof-based half: it catches the commonest manifest shape, a plugin that
   carries such a capability and simply omits `runtimeTargets`.

Outcomes:

- All parts isomorphic, no browser-incompatible capability → the flow keeps
  `["browser", "wasmedge"]`.
- One WasmEdge-only part, or one browser-incompatible capability → the flow is
  `["wasmedge"]`, its `buildArtifacts[].target` says `wasmedge`, and a
  `narrowed-runtime-targets` warning names what cost it the browser. Losing a
  runtime is never silent.
- No shared runtime → `empty-runtime-target-intersection`, a hard error naming
  the constraining plugins.

This is what makes a host-only capability usable from a flow at all: the
composed manifest is compliance-validated before the bake, and a
browser-incompatible capability next to a `browser` target is a hard
`capability-runtime-conflict`. Deriving the target set keeps that rule intact —
the conflict still fires whenever a browser target is genuinely claimed — while
letting the legitimate WasmEdge-only composition exist. `wallet_sign` gates
`keyslot.unwrap`, so before this the hardcoded pair meant no flow could unwrap a
host-held key at all.

### Both legs refuse an artifact that is not theirs

A legitimate single-leg artifact now exists, so every loader that stands for a
runtime leg refuses one that declares itself out of scope — by name, quoting
the declaration, never a silent skip and never a trap five frames deep inside a
capability that leg cannot serve. The shared assert is
`src/host/runtimeTargetGate.js`:

| Loader | Leg |
| --- | --- |
| `createBrowserModuleHarness` | `browser` |
| `createWorkerModuleHarness` | `browser`, checked before any worker is spawned |
| `createIsomorphicFlowRuntimeHost` | `browser` (it mounts children in the browser harness) |
| `createFlowRuntimeHost` | stated via `runtimeTarget`; defaults to `browser` in a real browser, ungated elsewhere |
| `loadModule({runtimeKind: "wasmedge"})` | `wasmedge` |

Both declarations are consulted — the caller-supplied manifest and the
artifact's own embedded `$PLG` — and **the embedded one wins on conflict**,
because that is what the artifact's signature covers. The refusal throws a
`RuntimeTargetError` carrying `declaredTargets`, `leg` and `declarationSource`.

A declaration that names the leg outright is trusted as written; the `wasi`
baseline, which is an inference the SDK makes on the author's behalf, is
additionally capability-checked. Declaration → trust the author; inference →
prove it.

**Consumer migration.** `createFlowRuntimeHost` is runtime-agnostic and only
detects a real browser. If you drive a composed flow from Node — a flow test, a
server-side runner — state the leg, or the mirror gate is principle rather than
fact:

```js
const host = await createFlowRuntimeHost({
  wasmSource: bytes,
  runtimeTarget: "wasmedge",
});
```

The tri-runtime parity gate reads the same declaration: a lane the artifact
declared itself out of is scored `out-of-declared-scope`, skipped before it is
launched, and recorded as evidence rather than compared. Without that, a
correct refusal on the browser lane would have been counted as a P1
cross-runtime divergence.

Scoping is not a way to be certified without being run. An artifact in the
gate's certified set that scopes itself out of every active lane fails
(`artifact-out-of-every-lane`), and one that leaves fewer than two lanes to
compare fails too (`artifact-not-cross-runtime-comparable`) — a single lane
proves no parity, and one manifest string must never disarm the gate.

## WasmEdge Pthreads

`space-data-module-sdk` is also the source of truth for module thread-model
selection.

- `compileModuleFromSource({ threadModel })` accepts an explicit thread model.
- If `threadModel` is omitted, the SDK resolves it from `manifest.runtimeTargets`.
- `runtimeTargets: ["wasmedge"]` defaults to `wasi-threads`.
- `runtimeTargets: ["browser", "wasmedge"]` defaults to `single-thread`.
- Other targets currently default to `single-thread`.

WasmEdge-targeted pthread builds do not use the embedded `sdn-emception`
toolchain. They require a real system Emscripten installation on `PATH`, and
the compiler result plus guest-link bundle metadata preserve the selected
`threadModel`.

As emitted by current Emscripten, these pthread artifacts still import
Emscripten `env.*` host functions plus imported shared memory. That means a
bare `wasmedge` CLI invocation is not yet the direct execution path for them;
they currently require a WasmEdge-side host shim that satisfies the Emscripten
pthread contract.

If a runtime cannot interoperate with the guest pthread contract directly,
document that as a wrapper requirement instead of changing the guest artifact
semantics.

## WebAssembly SIMD (opt-in)

`compileModuleFromSource({ simd128: true })` compiles the module's own code and its `libraries` with
`-msimd128`: `__wasm_simd128__` is defined, clang vector types and `wasm_simd128.h` lower to `v128`
instructions, and the compiler may vectorize. It needs `threadModel` `"wasi-sequential"` or
`"wasi-threads"` (the clang `wasm32-wasip1-threads` toolchain; `"emscripten-pthreads"` is its deprecated alias through 0.22.x); the legacy `"single-thread"`
model refuses it. The generated manifest exports and invoke bridge keep their flags.

- A module that does not opt in compiles with exactly the flags it always did: its `module.wasm`
  and guest-link object are byte-identical to SDK 0.9.14's.
- The artifact guard (`src/compiler/simdArtifactGuard.js`) holds the emitted wasm to the declaration:
  an opted-in build must declare `simd128` in `target_features`; relaxed-SIMD is always refused (its
  results are implementation-defined and would differ between the browser and WasmEdge); and an
  artifact with a function body the scanner cannot decode is refused, because SIMD inside it would go
  uncounted.
- SIMD without the option is NOT refused yet. A module built by its own clang driver with `-msimd128`
  (a driver named by `SDN_WASI_CLANGXX`, as the modules `propagator/ffm` and `analysis/density-calibration`
  do), or with a per-function `target("simd128")` attribute, still compiles. Its SIMD is recorded as if
  the module had declared it (`result.simd128` with `undeclared: true`, `result.guestLink.simd128`,
  `metadata.json`), and a warning (`result.warnings`, and the process warning `SDM_SIMD128_UNDECLARED`)
  tells the module to pass `simd128: true`. Undeclared SIMD will become an error in a later release.
- The use is recorded: `result.simd128` (`requested`, `undeclared`, `declared`, `used`,
  `instructionCount`, ...), `result.guestLink.simd128`, the guest-link bundle metadata and
  `writeGuestLinkFiles`' `metadata.json` (`simd128: true`, only for a module that uses SIMD), and the
  artifact's own `target_features` section. The plugin manifest FlatBuffer has no field for build
  features and is unchanged.
- Runtimes: every current browser engine and WasmEdge 0.16.4 run fixed-width SIMD, interpreted and
  AOT (`wasmedge compile`); no exception handling is involved.
- Proof: `node scripts/e2e/simd128-option.mjs` builds one kernel with and without the option on both
  thread models, runs it in headless Chromium and native WasmEdge (and as WasmEdge AOT) with
  byte-identical responses at 1, 2 and 4 threads, and checks the unchanged build is byte-identical.

## Browser + WasmEdge Isomorphism

The supported isomorphic profile and browser edge shims are documented in
[`docs/browser-wasmedge-isomorphic.md`](./docs/browser-wasmedge-isomorphic.md).

GPU-accelerated modules should follow the host-owned GPU capability standard in
[`docs/gpu-module-abi.md`](./docs/gpu-module-abi.md). The reusable C/C++ layout
header and starter manifest live in
[`templates/gpu-module`](./templates/gpu-module).

Modules that need to control imagery/terrain providers or read the decoded tile
bytes those providers already hold use the Provider Access ABI in
[`docs/provider-access-abi.md`](./docs/provider-access-abi.md); the guest header
is
[`templates/provider-access-module/include/space_data_provider_abi.h`](./templates/provider-access-module/include/space_data_provider_abi.h).
It is one generalized port over two planes — control on the existing
`space_data_module_host` bridge, data on three dedicated `space_data_provider`
imports that write straight into guest linear memory (one copy, no re-decode).
In the browser it is satisfied from live engine provider objects; under
WasmEdge from a host-side tile store built on the existing `filesystem`/`http`
capabilities; and where nothing is bound it returns the same error code every
runtime returns, as a value rather than a trap.

The GPU surface is intentionally host-owned. A portable module advertises the
optional `gpu_compute` capability with scope `webgpu.v1`, keeps a correct CPU
fallback in `dist/isomorphic/module.wasm`, and lets the embedding host choose a
backend:

- browser hosts use WebGPU through a browser adapter
- WasmEdge deployments use a native host extension backed by Dawn
- modules share the SDK C/C++ layout header for dispatch descriptors, result
  records, buffer roles, and split high/low `f32` representations of `f64`
  values

The public invoke API should remain domain-specific. GPU command buffers,
devices, queue ownership, and asynchronous buffer mapping stay behind the host
capability boundary rather than becoming new sync `space_data_module_host`
imports.

The checked-in same-artifact demo lives in
[`examples/isomorphic-loader`](./examples/isomorphic-loader):

- [`build-demo.mjs`](./examples/isomorphic-loader/build-demo.mjs) compiles the
  shared artifact
- [`browser-demo.html`](./examples/isomorphic-loader/browser-demo.html) and
  [`browser-demo.mjs`](./examples/isomorphic-loader/browser-demo.mjs) load that
  artifact in the browser harness with browser edge shims
- [`wasmedge-demo.mjs`](./examples/isomorphic-loader/wasmedge-demo.mjs) loads
  that same artifact in WasmEdge

Large streamed FlatBuffer ingest should use either the runtime-host transport
path or the resident-module stream pump, not one giant invoke envelope. See
[`docs/flatsql-streaming-standard.md`](./docs/flatsql-streaming-standard.md)
for the recommended browser/WasmEdge/FlatSQL split and the canonical
direct-binary ingest contract.

## Testing

This repo now exposes a manifest-driven harness generator from
`space-data-module-sdk/testing` and two complementary integration suites:

- browser/isomorphic helpers:
  - `createBrowserModuleHarness(...)`
  - `detectArtifactProfile(...)`
  - `loadModule(...)`

- shared process-level helpers for command-surface runtimes:
  - `createPluginInvokeProcessClient(...)`
  - `resolveWasmEdgePluginLaunchPlan(...)`
  - `buildWasmEdgeEmscriptenPthreadRunner(...)`

- `npm run test:runtime-matrix`
  - cross-language runtime smoke across the same WASM in Node.js, Go, Python,
    Rust, Java, C#, and Swift
  - covers method calling, aligned-binary envelope metadata preservation,
    stdin/stdout/stderr, args, env, preopened filesystem access, and basic WASI
    clock/time smoke
- `npm run test:host-surfaces`
  - authoritative Node-host coverage for HTTP, TCP, UDP, TLS, WebSocket, MQTT,
    process execution, timers, filesystem, and the sync `space_data_module_host` ABI
- `npm run test:stream-ingest`
  - correctness coverage for chunked size-prefixed FlatBuffer ingest into the
    runtime-host row store
- `npm run test:module-stream`
  - correctness coverage for chunked FlatBuffer streaming into a resident
    direct-surface module instance
- `npm run benchmark:stream-1gib`
  - env-gated local stress benchmark for 1 GiB total FlatBuffer transport ingest
- `npm run benchmark:module-stream-1gib`
  - env-gated local stress benchmark for 1 GiB total chunked module stream-pump
    ingest

The detailed edge cases and the current WASI-vs-host portability boundary are
documented in
[`docs/testing-harness.md`](./docs/testing-harness.md). The canonical
FlatBuffer-to-FlatSQL ingest contract is documented in
[`docs/flatsql-streaming-standard.md`](./docs/flatsql-streaming-standard.md).

## Install

```bash
npm install space-data-module-sdk
```

## Quick Start

```js
import {
  compileModuleFromSource,
  createSingleFileBundle,
  encodePluginManifest,
  parseSingleFileBundle,
  validateManifestWithStandards,
} from "space-data-module-sdk";

manifest.runtimeTargets = ["wasmedge"];

const manifestBytes = encodePluginManifest(manifest);
const validation = await validateManifestWithStandards(manifest);
if (!validation.ok) {
  throw new Error("Manifest validation failed.");
}

const compilation = await compileModuleFromSource({
  manifest,
  sourceCode,
  language: "c",
  // Optional. Defaults from manifest.runtimeTargets.
  // threadModel: "wasi-threads",
});

const bundle = await createSingleFileBundle({
  wasmBytes: compilation.wasmBytes,
  manifest,
});

const parsed = await parseSingleFileBundle(bundle.wasmBytes);
```

`prebuiltLibraries` links relocatable WebAssembly objects and static `ar` archives after
all module and source-library objects, in the supplied order:

```js
import { readFile } from "node:fs/promises";
import { writeGuestLinkFiles } from "space-data-module-sdk/compiler";

const compilation = await compileModuleFromSource({
  manifest,
  sourceCode,
  language: "c++",
  threadModel: "wasi-sequential",
  prebuiltLibraries: [{
    name: "vector_math",
    version: "1.0.0",
    language: "c", // also "c++" or "fortran"
    namespace: "sdm_lib_vector_math_",
    kind: "archive", // or "wasm-object"
    sha256: releaseMetadata.sha256, // the producer's pinned SHA-256
    objectBytes: new Uint8Array(await readFile("./libvector_math.a")),
  }],
});
await writeGuestLinkFiles(compilation, "./dist/guest-link");
```

The compiler verifies each hash before use. It preserves the producer's symbols;
`namespace` identifies a library and does not rename prebuilt code. Producers supply
compatible symbols and a toolchain compatible with the selected thread model.
Archives retain lazy member extraction. Exact input bytes participate in the link
cache key. Linked artifacts pass the same thread, import, SIMD, and sequential
checks; errors include the participating library names.

Guest-link output includes each library's bytes, kind, and SHA-256. Flow compilation
links identical names and hashes once, in first-use order. Conflicting hashes for a
name or namespace are refused. Existing metadata without `kind` is accepted based
on the file's contents. Source libraries remain available through `libraries`.

The CLI accepts `--prebuilt-libraries ./dist/guest-link/metadata.json`. Its
`libraries` entries name files relative to that metadata file and carry the same
name, version, language, namespace, kind, and SHA-256 fields.
`--thread-model wasi-sequential` selects the sequential WASI compile profile.

Each subsystem is also available as a subpath export:

```js
import { encodePluginManifest } from "space-data-module-sdk/manifest";
import { validateManifestWithStandards } from "space-data-module-sdk/compliance";
import { createDeploymentAuthorization } from "space-data-module-sdk/auth";
import { encryptJsonForRecipient } from "space-data-module-sdk/transport";
import { compileModuleFromSource } from "space-data-module-sdk/compiler";
import { createSingleFileBundle } from "space-data-module-sdk/bundle";
import { validateDeploymentPlan } from "space-data-module-sdk/deployment";
import { generateManifestHarnessPlan } from "space-data-module-sdk/testing";
```

## Protocol Installation

Modules can declare hosted protocol contracts in `manifest.protocols`.

Those declarations are for stable artifact identity:

- `wireId`
- `transportKind`
- `role`
- `specUri`
- hosting hints like `defaultPort` and `requireSecureTransport`

Concrete multiaddrs, peer IDs, and producer routing do not belong in the
canonical manifest. They belong in deployment metadata attached to the final
package or bundle.

Deployment plans should key resolved protocol installations by `protocolId`.
They may include `wireId` as optional legacy metadata when a concrete transport
still needs it.

This repo exposes that deployment surface from
`space-data-module-sdk/deployment`. Use it to:

- validate resolved protocol installations
- describe input and publication bindings by declared `interfaceId`
- attach a deployment plan to the bundle `MBL` record

The full contract split is documented in
[`docs/protocol-installation.md`](./docs/protocol-installation.md).

## Single-File Bundles

REC+MBL keeps module delivery to one file without changing the runtime payload
itself. The SDK appends one trailing `REC` container after the wasm bytes.
Loaders must scan from the end, resolve `MBL` / `PNM` / `ENC`, strip or decrypt
as needed, and only then hand the remaining raw wasm bytes to a runtime such as
WasmEdge.

The reference path lives in
[`examples/single-file-bundle`](./examples/single-file-bundle):

- [`demo.mjs`](./examples/single-file-bundle/demo.mjs) builds and parses a
  bundled module
- [`generate-vectors.mjs`](./examples/single-file-bundle/generate-vectors.mjs)
  regenerates the checked-in conformance vectors

Standard bundle payloads now include the optional `deployment-plan` JSON entry
for resolved protocol installations and producer input bindings.

## Publication Protection Extensions

Digital signature and encrypted-delivery metadata are publication-layer
extensions. The canonical runtime module is still:

- valid `.wasm`
- optionally carrying one appended SDS `REC` trailer after the wasm bytes

The same-file protected delivery layout is:

```text
protected-payload-bytes || REC-flatbuffer-bytes || uint32le(REC length) || "$REC"
```

For signed-only delivery, the protected payload bytes are the wasm bytes. For
encrypted binary delivery, the protected payload bytes are ciphertext and the
appended `REC` trailer carries `ENC` so a loader can decrypt them back to the
canonical wasm before runtime startup.

That trailing `REC` FlatBuffer is the standards-backed container for
publication records:

- `PNM` is the publication notice / digital-signature record
  - identifies the artifact
  - carries the CID and publish timestamp
  - carries signature metadata so a loader can verify who published the module
- `ENC` is the encrypted-delivery record
  - carries the X25519 / AES-CTR / HKDF parameters needed to decrypt the
    protected transport payload
  - does not change the canonical module ABI or manifest shape

The loader contract is always:

1. Start with the protected blob.
2. Scan backward for the trailing `REC` footer.
3. Parse `REC` using the standards-generated `REC`, `PNM`, and `ENC`
   FlatBuffers from `spacedatastandards.org`.
4. Resolve `PNM` for signature/publication metadata.
5. Resolve `ENC` if the delivery was encrypted.
6. Strip the trailer or decrypt the protected payload bytes.
7. Hand the remaining raw wasm bytes to the runtime.

Aligned-binary payloads are a separate invoke-ABI optimization. They do not
replace the canonical FlatBuffer schema. If a port advertises
`wireFormat: "aligned-binary"`, it must also advertise the regular
`wireFormat: "flatbuffer"` fallback for the same schema and file identifier in
the same accepted type set. The publication demo in the local lab uses a
regular `OMM.fbs` request and a `StateVector.fbs` response that advertises both
the canonical FlatBuffer fallback and the aligned-binary layout metadata.

## Module Publication

Packages that publish Space Data modules use the canonical `sdn-module`
publication descriptor. That descriptor covers:

- standalone module packages
- attached module artifacts shipped inside another language library
- discovery of bundled wasm
- appended `REC` trailers carrying `PNM` and optional `ENC`
- sidecar `PNM` / `ENC` FlatBuffers when a package does not embed the trailer

The full standard is in
[`docs/module-publication-standard.md`](./docs/module-publication-standard.md),
with concrete examples under [`examples/publishing`](./examples/publishing).

For npm packages, the simplest form is:

```json
{
  "name": "@example/orbit-lib",
  "version": "1.2.3",
  "sdn-module": "./dist/orbit-lib.module.wasm"
}
```

For module repos themselves, the canonical compiled artifact should live at:

```text
dist/isomorphic/module.wasm
```

If the repo also ships a direct browser adapter, publish it under:

```text
dist/browser/module.js
dist/browser/module.wasm
```

That keeps the shared browser/WasmEdge artifact path stable across repos while
leaving the browser-specific adapter optional.

When publication metadata is published in the same file, it belongs in an
appended SDS `REC` trailer. Loaders scan from the end of the protected blob,
resolve `PNM` / `ENC`, strip or decrypt as needed, and only then instantiate
the remaining raw wasm bytes.

## Host ABI

This repo also defines the module-facing capability vocabulary and the first
synchronous hostcall bridge under the import module `space_data_module_host`.

The current sync import surface is:

- `call(request_ptr, request_len) -> i32`
- `response_len() -> i32`
- `read_response(dst_ptr, dst_len) -> i32`
- `last_status_code() -> i32`
- `clear_response() -> i32`

Use `createNodeHost(...)` and `createNodeHostSyncHostcallBridge(...)` to run
that contract against the reference Node host while keeping the ABI shape
portable for non-JS hosts.

## Host Capabilities

Modules request capabilities by stable ID. The current recommended vocabulary
includes:

`clock` `random` `logging` `timers` `schedule_cron` `http` `tls` `websocket`
`mqtt` `tcp` `udp` `network` `filesystem` `pipe` `pubsub` `protocol_handle`
`protocol_dial` `database` `storage_adapter` `storage_query` `storage_write`
`context_read` `context_write` `process_exec` `crypto_hash` `crypto_sign`
`crypto_verify` `crypto_encrypt` `crypto_decrypt` `crypto_key_agreement`
`crypto_kdf` `wallet_sign` `ipfs` `gpu_compute` `scene_access`
`entity_access` `render_hooks`

Manifests can also declare coarse runtime targets for planning and compliance:

`node` `browser` `wasi` `wasmedge` `server` `desktop` `edge`

## Credential Lanes (`secrets:<lane>`)

A module that needs an operator's third-party credential — a Space-Track login,
a data-provider API password, an account at any service the operator uses —
reads it at runtime from the node's encrypted credential keystore instead of
carrying it in the manifest, the flow, or a record.

Lane ids are **operator-defined** (lowercase `[a-z0-9_-]{2,64}`). A few are
well-known (`spacetrack`, `edc_cpf`, `myintelsat`) because the node ships a
verifier for them, but an operator may create a lane for any service; take the
lane id as module configuration, not as a compile-time constant.

Reading a lane requires the capability `secrets:<lane>` **and** an operator
approval recorded against your module's exact content hash. Approval is per
lane: `secrets:spacetrack` conveys nothing about any other lane, and the host
re-checks the exact lane on every call. Without an approval the module is denied
at load. There is no list or export operation — a guest can never enumerate the
keystore.

The guest helper is [`src/host/cpp/secretsClient.hpp`](./src/host/cpp/secretsClient.hpp):

```cpp
#include "sdm_hostcall_wire.hpp"   // must be included first
#include "secretsClient.hpp"

sdm_secrets::Credential cred;
if (!sdm_secrets::secrets_get(lane, &cred)) {
  log_error("provider credential unavailable");   // the CONDITION, never the contents
  return false;
}
const bool ok = provider_login(cred.username, cred.secret);
sdm_secrets::wipe(&cred);   // on every path, including failures
```

The credential arrives as plaintext: never log it, never persist it, never
forward it anywhere but the provider it belongs to, and wipe it as soon as the
call is done. Full contract, wire shapes, and failure modes:
[`docs/secrets-capability.md`](./docs/secrets-capability.md).

## Environment Notes

| Surface | Node.js | Browser |
|---|---|---|
| `manifest` | Yes | Yes |
| `graph` | Yes | No |
| `auth` | Yes | Yes |
| `transport` | Yes | Yes |
| `bundle` | Yes | Yes |
| `compliance` | Yes | No |
| `compiler` | Yes | No |
| `standards` | Yes | No |

## CLI

```bash
# Scaffold a starter module (propagator, data-source, data-proxy, rf-decoder)
npx space-data-module init --family rf-decoder --name demo-iss-decoder --out ./demo-iss-decoder --json
npx space-data-module init --help

# Non-interactive RF decoder loop (init -> compile -> check -> sign -> fixture test -> verify)
cd ./demo-iss-decoder && npm install
node build.mjs --unsigned
npx space-data-module check --manifest plugin-manifest.json --wasm dist/isomorphic/module.wasm --json
npx space-data-module sign --wasm dist/isomorphic/module.wasm --key <keypair.json> --out dist/isomorphic/module.wasm
npm test
npx space-data-module verify --wasm dist/isomorphic/module.wasm --key <keypair.json> --require-signature

# Before writing a module: who already takes or gives this record? Offline, reads manifests only
npx space-data-module graph search "solar array" --root ./modules
npx space-data-module graph path OMM.fbs CDM.fbs --root ./modules
npx space-data-module graph coverage --root ./modules

# Validate a manifest + wasm pair
npx space-data-module check --manifest ./manifest.json --wasm ./dist/isomorphic/module.wasm

# Compile C/C++ source and embed the manifest
npx space-data-module compile --manifest ./manifest.json --source ./src/module.c --out ./dist/isomorphic/module.wasm

# Sign a deployment payload and print JSON metadata
npx space-data-module protect --manifest ./manifest.json --wasm ./dist/isomorphic/module.wasm --json

# Emit an encrypted binary with an appended REC trailer
npx space-data-module protect --manifest ./manifest.json --wasm ./dist/isomorphic/module.wasm --recipient-public-key <hex> --out ./dist/module.wasm.enc

# Emit a single-file bundled wasm
npx space-data-module protect --manifest ./manifest.json --wasm ./dist/isomorphic/module.wasm --single-file-bundle --out ./dist/module.bundle.wasm
```

The graph command is documented in [`docs/capability-graph.md`](./docs/capability-graph.md). The
names a manifest can use for `pluginFamily`, with the page for each, are in
[`docs/harness-family-matrix.md`](./docs/harness-family-matrix.md).

## Module Lab

The repo also includes a local browser lab for compiling, validating, and
packaging modules:

```bash
npm run start:lab
```

Then open `http://localhost:4318`.

Use the `Run Publication Demo` button to generate a protected demo artifact and
inspect the parsed `REC`, `PNM`, and `ENC` records produced by the real
`spacedatastandards.org` generated message classes.

## Related Projects

- [`spacedatastandards.org`](https://spacedatastandards.org)
- [`hd-wallet-wasm`](https://github.com/nicktj-dev/hd-wallet-wasm)
- [`flatsql`](https://github.com/DigitalArsenal/flatsql) — the FlatBuffer-native
  query engine behind `createFlatSqlRuntimeStore()`

## Development

```bash
npm install
npm test
npm run check:compliance
```

Node.js `>=20` is required. The compiler uses `sdn-emception` and `flatc-wasm`
by default for the embedded toolchain path. For multi-repo module builds, use a
repo-local `deps/emsdk` checkout by default instead of Homebrew or any other
machine-global Emscripten install. Treat `PATH` Emscripten as an explicit escape
hatch, not the default. WasmEdge pthread builds still require a system
Emscripten toolchain on `PATH`.

For `spacedatastandards.org` schemas, the required FlatBuffer libraries and
generated bindings must come from upstream SDS sources or published SDS
artifacts generated with `flatc-wasm`. Do not add repo-local shadow `.fbs`
families or hand-authored generated classes in this repo.

PLG bindings are mirrored from SDS generated artifacts. During cross-repo schema
work, point the generator at the active SDS checkout:

```sh
SPACE_DATA_STANDARDS_ROOT=/path/to/spacedatastandards.org \
  node scripts/generate-plg-bindings.mjs
```

Without the override, the generator uses the installed `spacedatastandards.org`
package and still refuses to read SDK-local schema copies.

If another repo needs the same compiler runtime, the package also exposes a
shared emception session at `space-data-module-sdk/compiler/emception` with
helpers for serialized command execution and virtual filesystem access.

## License

[Apache-2.0](./LICENSE)

### Dependency licenses

The SDK's own license (above) does not change, but one runtime dependency is
no longer permissive: as of `flatsql` **2.0.0** the FlatSQL engine is licensed
under the [PolyForm Noncommercial License
1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/) — source-available
and free for any noncommercial purpose, with commercial use requiring a separate
license from Edgesource Corporation
([tj@edgesource.com](mailto:tj@edgesource.com)). Installing this package
installs `flatsql`, so a commercial deployment of anything built on the SDK's
FlatSQL-backed runtime-host storage needs that license. Every `flatsql` release
before 2.0.0 has been withdrawn from npm, so `^2.0.0` is the only resolvable
floor — see [`docs/flatsql-host-contract.md`](./docs/flatsql-host-contract.md)
for why the major bump changes no API.
