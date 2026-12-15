# __MODULE_NAME__

An SDN data-proxy module (`pluginId` `__PLUGIN_ID__`, package `__PACKAGE_NAME__`), scaffolded by
`space-data-module init --family data-proxy`. It keeps a metadata record of one external source (`$DSR`)
and serves the source's records by pass-through: nothing is stored on the node. It ships a working
example, the GFZ Kp/ap/Ap/F10.7 table served as SDS `$SPW`, and the two flows that run it. Replace the
example with your source and keep the shape.

An external third-party source is a data proxy unless the node must hold its records; when it must, it is a
`data-source` instead. The rule, the family contract and the request grammar are in the SDK's
[docs/data-proxy.md](https://github.com/DigitalArsenal/space-data-module-sdk/blob/main/docs/data-proxy.md).

In space-data-network-modules the module lives at `__MODULE_FAMILY__/__MODULE_NAME__/` and its flows at
`flows/__MODULE_NAME__-proxy.flow.json` and `flows/__MODULE_NAME__-probe.flow.json` in the repository root
(move them there). The module name is the source id: `GET /api/v1/source/__MODULE_NAME__/records`.

## Shape

```
proxy flow, mounted at /api/v1/source/__MODULE_NAME__/records
  $HTQ ─▶ plan_request ─upstream─▶ hostcap/http-request ─▶ translate ─decision + page─▶ foundation/http-respond ─$HTR─▶
                 └─refusal ($QRP Error)───────────────────────────────────────────────▶

probe flow, on its timer (the node's cadence, written as REFRESH_CADENCE_S)
  TimerTick ─▶ describe ─$DSR────────────────────────────────▶ fold_probe ─$DSR─▶ egress.source (the node's store)
          └──▶ probe_requests ─requests─▶ hostcap/http-request ─▶┘
```

- `describe` is the one home of the source's identity, terms, served types and limits. Its
  `REFRESH_CADENCE_S` is the node's, not the module's: the `TimerTick` `INTERVAL_MS` the host stamps on
  every fire, through `sdm::proxy::refreshCadenceS`; no tick is 0, "not scheduled" (stack #2426).
- `probe_requests` emits cheap upstream probes; each `CONTEXT` is a size-prefixed `$DSR` naming what it
  probes, so `fold_probe` knows which answer is which.
- `fold_probe` folds the probe answers into the `$DSR`: revision, `UPSTREAM_UPDATED_AT_MS`, record counts,
  `LAST_CHECKED_AT_MS`, `STATUS`, `LAST_ERROR`.
- `plan_request` decodes the `$HTQ` (or takes a `$QRP`) into the request with the SDK's
  `space_data_module_proxy.hpp` (`sdm::proxy::queryFromHttp`) and emits the upstream request with the `$QRP`
  as its `CONTEXT`, or a `$QRP` Error the responder answers with its HTTP status.
- `translate` parses the source's own wire format inside WASM (`text/plain` here; status, media type and
  licence line checked first) and emits the request as the decision and the page: a `$QRP` header and the
  selected size-prefixed records.
- The proxy flow's `api.basePath` is the records route `/api/v1/source/__MODULE_NAME__/records` and each
  route's `path` is `""`: the node joins a route to its mount, so `"/records"` would be served at
  `.../records/records`, with no anonymous access or CORS on the records route. Its one egress is the `$HTR`;
  each page names its record type in its `$QRP` header, so a proxy needs no egress port per type.
- Validators are the module's: the node sends the upstream exactly the headers `plan_request` names. The
  client's `If-None-Match` stays in the `$QRP` (`ETAG`, carried in the `CONTEXT` to `translate`'s decision) for
  `foundation/http-respond` to answer 304; it is never sent upstream, so every upstream answer is a full body.
  `sdm::proxy::queryFromHttp` drops each tag's `W/` (If-None-Match compares weakly), and the page's own `ETAG`
  is weak, `sdm::proxy::pageEtag` of the records: the header's `AS_OF_MS` / `GENERATED_AT_MS` move with every
  fetch while the records do not. `http-respond` sets refusals' Cache-Control (`max-age=60`) and errors'
  (`no-store`); the E2E checks both, and the 304s, on the responder's own `module.wasm`.
- No clock, no host calls, no threads, no JSON at any port. Every time comes from the upstream answer's
  `RETRIEVED_MS`, so one `dist/isomorphic/module.wasm` gives byte-identical results in the browser and in
  WasmEdge.
- Configuration is one typed `ModuleConfig` table for all five methods (`readConfig`: `source_url`,
  `timeout_ms`); an unknown, repeated, mistyped or out-of-range key is refused.

## Files

| File | What it is |
| --- | --- |
| `plugin-manifest.json` | `pluginFamily: data_proxy`, the five methods and their ports, `threadModel: wasi-sequential` and why |
| `src/__MODULE_NAME_SNAKE__.cpp` | the five methods; the source constants and the GFZ parser are the parts to replace |
| `build.mjs` | the thread model as a literal (`THREAD_MODEL`, equal to the manifest's), SDS header (SPW, QRP, DSR and their schema versions) from this module's pin, SDK compile, `dist/guest-link`, signing, `dist/build-provenance.json` |
| `flows/__MODULE_NAME__-proxy.flow.json` | the pass-through flow and its HTTP route |
| `flows/__MODULE_NAME__-probe.flow.json` | the probe-timer flow that keeps the `$DSR` |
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

Every pin in `package.json` is exact: this module's SDK, and the `spacedatastandards.org` and `flatbuffers`
releases current when that SDK was released.

With hostcap/http-request and foundation/http-respond beside it (in space-data-network-modules, from the
repository root):

```sh
npx space-data-module flow check flows/__MODULE_NAME__-proxy.flow.json --deps .
npx space-data-module flow check flows/__MODULE_NAME__-probe.flow.json --deps .
```

`flow check` also holds the family's flow rule: no `storage_ingest`, no `IngestRequest`, a `storage_write`
node fed only the `$DSR`, and a proxy flow serving exactly `/api/v1/source/<id>/records` (basePath, route
paths `""`). It refuses a repeated `edgeId` in any flow.

`npm test` validates the artifact, verifies its signature, then runs it on the browser lane (Chromium
headless shell) and on native WasmEdge at thread counts 1 and 4 in two rounds, as the flows do: describe,
probe and plan, then fold and translate against the first round's own outputs. It requires byte-identical
responses and identical exit classes, and checks the decoded outputs against the published rows.
`SDM_PARITY_LANES=browser,wasmedge,docker-wasmedge` adds the WasmEdge container.

## Making it yours

1. Name the source: the constants at the top of the source file (`kName`, `kProvider`, `kDefaultUrl`,
   `kMediaType`, licence, attribution, limits) and `kServed`, one entry per record type served.
2. Name the records: the SDS families in `build.mjs` (`SDS_FAMILIES`, keeping `QRP` and `DSR`), one
   `#include "<CODE>_generated.h"` line each in the source, and their `schemasUsed` entries.
3. Probe it: one request per upstream resource in `probe_requests`; give a resource that is one served type's
   own `SOURCE_URL` that `SERVED_TYPES` entry in its `CONTEXT`, and fold each answer in `fold_probe`.
   `REVISION_KIND` says what the revision is (`LAST_MODIFIED` here; `GIT_TREE`, `PAYLOAD_TIMESTAMP`, ...).
4. Serve it: `servable` says what a request may select on; `plan_request` maps a request to upstream
   requests and `translate` the answer to records. Replace the parser and the fixture with a small published
   excerpt of your source, and the expected values in the E2E with values read from it.
   A source whose records are found through an index takes two upstream round trips per page: add a second
   planning method (`plan_fetch`: the index's `HttpResponse` in, the record files' `HttpRequest`s out)
   and chain it in the proxy flow as `plan_request` -> `hostcap/http-request` -> `plan_fetch` ->
   `hostcap/http-request` -> `translate`, every request carrying the same `$QRP` as its `CONTEXT`. The family
   fixes the five methods and allows more (docs/data-proxy.md, "Fitting a source"; Skydex and FAA NOTAM in
   space-data-network-modules do this).
5. Set the source's default probe cadence only as the probe flow trigger's `defaultIntervalMs`. The node may
   run it at another cadence, and the `$DSR` states the one it runs; the module compiles in none.

The scaffold named the module `__MODULE_NAME__` (the source id), its source file
`__MODULE_NAME_SNAKE__.cpp`, its plugin `__PLUGIN_ID__` (`--plugin-id` overrides it) and its flows
`__FLOW_ID_PREFIX__-proxy` and `__FLOW_ID_PREFIX__-probe`.

## Example data

GFZ Kp, ap, Ap: Matzka et al. (2021), Space Weather, doi:10.1029/2020SW002641, CC BY 4.0. F10.7: Dominion
Radio Astrophysical Observatory and Natural Resources Canada. The sunspot number column (WDC-SILSO, CC BY-NC
4.0) is never read and is blanked to -1 in the fixture.
