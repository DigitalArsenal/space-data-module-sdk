# __MODULE_NAME__

An SDN data-source module (`pluginId` `__PLUGIN_ID__`, package `__PACKAGE_NAME__`), scaffolded
by `space-data-module init --family data-source`. It ships a working example: the GFZ
Kp/ap/Ap/F10.7 table into SDS `$SPW` records, and the flow that runs it. Replace the example
with your source and keep the shape.

In space-data-network-modules the module lives at `__MODULE_FAMILY__/__MODULE_NAME__/` and its
flow at `flows/__MODULE_NAME__-ingest.flow.json` in the repository root (move it there).

## Shape

```
TimerTick ─▶ plan_requests ─HttpRequest─▶ hostcap/http-request ─HttpResponse─▶ parse_records
                                                                                 │
     egress.result ◀─IngestResult─ hostcap/storage-ingest ◀─ records ($SPW) + meta (IngestRequest)
     egress.notice ◀─FlowNotice──────────────────────────── report
```

- `plan_requests` builds the request; it never fetches. The host's `hostcap/http-request`
  moves the bytes.
- `parse_records` parses the source's own wire format inside WASM. The format arrives in
  `HttpResponse.BODY`; the module checks the status and the declared media type
  (`text/plain` here, never JSON) before reading a byte of it.
- Outputs are canonical SDS records (size-prefixed, one stream per port) and an
  `IngestRequest` carrying the licence, citation and provenance the host stores beside them.
- Configuration is a typed `ModuleConfig` on each method's `config` port. Each method names its
  keys in one table (`readConfig`: String, Number with bounds, Bool); an unknown, repeated,
  mistyped or out-of-range key is refused. Adding a key is one row, and its line in the port's
  description in the manifest.
- Records are appended with `appendRecord<Table>(stream, record, Identifier())`; every generated
  `Pack` is passed its third argument (`nullptr`), which a function called through a template or
  pointer needs.
- The SHA-256 of what was read (the batch id) is the SDK's `space_data_module_sha256.hpp`
  (`sdm::sha256_hex`), available to every module the SDK compiles.
- No JSON at any port, no host calls, no threads. One `dist/isomorphic/module.wasm` runs in
  the browser and in WasmEdge with byte-identical results.

Ports name canonical SDS schemas at this module's `spacedatastandards.org` pin, or the SDK
runtime frames (`TimerTick`, `HttpRequest`, `HttpResponse`, `ModuleConfig`, `IngestRequest`,
`FlowNotice`). For when to use, upgrade or propose an SDS record, or propose a change to the
module format, follow the stack's
[Standards and module-format changes](https://github.com/DigitalArsenal/spacedatanetwork-stack/blob/main/AGENTS.md#standards-and-module-format-changes)
rule.

## Files

| File | What it is |
| --- | --- |
| `plugin-manifest.json` | methods, ports, `threadModel: wasi-sequential` and why |
| `src/__MODULE_NAME_SNAKE__.cpp` | the two stages; the GFZ parser is the part to replace |
| `build.mjs` | SDS header from this module's pin, SDK compile, `dist/guest-link`, signing, `dist/build-provenance.json` |
| `flows/__MODULE_NAME__-ingest.flow.json` | timer, `hostcap/http-request`, `hostcap/storage-ingest`, one record type per egress port |
| `tests/__MODULE_NAME__.e2e.mjs` | the module's one E2E |
| `tests/fixtures/gfz-kp-ap-f107-nowcast.txt` | 3 published GFZ days (retrieved 2026-12-14T15:32:49Z) |

## Build and test

```sh
npm install
SDM_MODULE_SIGNING_KEYPAIR_PATH=<keypair.json> npm run build   # or: node build.mjs --unsigned
npm test
```

Until go-live every module is signed with the SDK's public test keypair
(`test/support/dev-module-signing-keypair.json` in the space-data-module-sdk repository).

`build.mjs` writes `dist/isomorphic/module.wasm`, `dist/guest-link/` (`module-link.o` and
`metadata.json`: what `space-data-module flow compile` and a provider kit link),
`dist/plugin-manifest.json` and `dist/build-provenance.json`. It writes no JSON itself; the
SDK's `writeGuestLinkFiles` and `writeBuildProvenance` do.

Every pin in `package.json` is exact: this module's SDK, and the `spacedatastandards.org` and
`flatbuffers` releases current when that SDK was released. The parity harness's browser lane
bundles with esbuild, which comes with the SDK.

With the hostcap modules beside it (in space-data-network-modules, from the repository root):

```sh
npx space-data-module flow check flows/__MODULE_NAME__-ingest.flow.json --deps .
```

`npm test` validates the artifact (`validateArtifactWithStandards`), verifies its signature,
runs it on the browser lane (Chromium headless shell) and on native WasmEdge at thread
counts 1 and 4 and requires byte-identical responses, then checks the decoded outputs
against the published rows. `SDM_PARITY_LANES=browser,wasmedge,docker-wasmedge` adds the
WasmEdge container.

## Making it yours

1. Name the source: `kDefaultUrl`, `kMediaType`, provider, source, licence and citation in
   the source file, and the `$PVN` fields of each record.
2. Name the records: the SDS families in `build.mjs` (`SDS_FAMILIES`), one
   `#include "<CODE>_generated.h"` line each in the source, a `<code>_records` port per
   record type with its `schemasUsed` entry in the manifest, and in the flow one
   `hostcap/storage-ingest` node per record type (its `<code>_records` and `meta` ports).
   SDS enums are scoped: `pvnSourceKind::Observation`.
3. Replace the parser and the fixture with a small published excerpt of your source, and
   the expected values in the E2E with values read from that excerpt.
4. Give every record type the flow sends to `egress` its own egress port: a flow output port
   carries one record type, and `flow check` refuses two on one port.

The scaffold named the module `__MODULE_NAME__` (lane `SOURCE_NAME`), its source file
`__MODULE_NAME_SNAKE__.cpp`, its plugin `__PLUGIN_ID__` (`--plugin-id` overrides it) and its
flow `__FLOW_ID_PREFIX__-ingest`.

## Example data

GFZ Kp, ap, Ap: Matzka et al. (2021), Space Weather, doi:10.1029/2020SW002641, CC BY 4.0.
F10.7: Dominion Radio Astrophysical Observatory and Natural Resources Canada. The sunspot
number column (WDC-SILSO, CC BY-NC 4.0) is never read and is blanked to -1 in the fixture.
