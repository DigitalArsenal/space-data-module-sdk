# __MODULE_NAME__

An SDN data-source module (`pluginId` `__PLUGIN_ID__`), scaffolded by
`space-data-module init --family data-source`. It ships a working example: the GFZ
Kp/ap/Ap/F10.7 table into SDS `$SPW` records. Replace the example with your source and keep
the shape.

## Shape

```
TimerTick ─▶ plan_requests ─HttpRequest─▶ hostcap/http-request ─HttpResponse─▶ parse_records
                                                                                 │
                         hostcap/storage-ingest ◀─ records ($SPW) + meta (IngestRequest)
                                                   report (FlowNotice) ─▶ flow notices
```

- `plan_requests` builds the request; it never fetches. The host's `hostcap/http-request`
  moves the bytes.
- `parse_records` parses the source's own wire format inside WASM. The format arrives in
  `HttpResponse.BODY`; the module checks the status and the declared media type
  (`text/plain` here, never JSON) before reading a byte of it.
- Outputs are canonical SDS records (size-prefixed, one stream per port) and an
  `IngestRequest` carrying the licence, citation and provenance the host stores beside them.
- Configuration is a typed `ModuleConfig` on each method's `config` port. Every key a method
  accepts is named in the source; any other key is refused.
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
| `build.mjs` | SDS header from this module's pin, SDK compile, signing, `dist/build-provenance.json` |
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

`npm test` validates the artifact (`validateArtifactWithStandards`), verifies its signature,
runs it on the browser lane (Chromium headless shell) and on native WasmEdge at thread
counts 1 and 4 and requires byte-identical responses, then checks the decoded outputs
against the published rows. `SDM_PARITY_LANES=browser,wasmedge,docker-wasmedge` adds the
WasmEdge container.

## Making it yours

1. Name the source: `kDefaultUrl`, `kMediaType`, provider, source, licence and citation in
   the source file, and the `$PVN` fields of each record.
2. Name the record: the SDS family in `build.mjs` (`generateSdsCppHeaders(["SPW"])`), the
   `#include "SPW_generated.h"` line, the `records` port and `schemasUsed` in the manifest.
3. Replace the parser and the fixture with a small published excerpt of your source, and
   the expected values in the E2E with values read from that excerpt.

The scaffold named the module `__MODULE_NAME__` (lane `SOURCE_NAME`), its source file
`__MODULE_NAME_SNAKE__.cpp` and its plugin `__PLUGIN_ID__` (`--plugin-id` overrides it).

## Example data

GFZ Kp, ap, Ap: Matzka et al. (2021), Space Weather, doi:10.1029/2020SW002641, CC BY 4.0.
F10.7: Dominion Radio Astrophysical Observatory and Natural Resources Canada. The sunspot
number column (WDC-SILSO, CC BY-NC 4.0) is never read and is blanked to -1 in the fixture.
