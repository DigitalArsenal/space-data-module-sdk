# Data proxy sources

A **data proxy** (`"pluginFamily": "data_proxy"`) serves one external source from an SDN node without
storing its records. The node keeps a metadata record of the source, a `$DSR`: what the source is, its
terms, the record types it serves, the upstream revision, freshness, record counts and health. Records are
passed through: a client's `$QRP` request becomes upstream HTTP, and the upstream reply becomes SDS records
streamed back behind a `$QRP` page header. Owner ruling, 2026-12-14 (stack #2360): "we want a metadata
store and a proxy, where information about the data source is available (last updated, number of records,
etc) but requests are pass through, this needs to be a standard module type".

`space-data-module init --family data-proxy --name <source-id>` scaffolds one, with a working example (GFZ
Kp/ap/Ap/F10.7 as `$SPW`), its two flows and its end-to-end test.

## Proxy or ingest

An external, third-party source is a **data proxy** by default. Make it a `data_source` (an ingest: records
copied into the node's store through `hostcap/storage-ingest`) only when the node must hold the records
itself:

| The source... | Family |
| --- | --- |
| is someone else's service, readable on demand | `data_proxy` |
| must be queried across time or joined with other records on the node (SQL, history beyond what the upstream keeps) | `data_source` |
| disappears, rate-limits below the node's demand, or only offers bulk snapshots too large to read per request | `data_source` |
| is produced by the node or its operator (sensors, observations, derived products) | `data_source` |

A proxy never stores records, so it never produces an `IngestRequest` and never holds `storage_ingest`.
The SDK refuses either (below).

## The family contract

The module is pure; host flow nodes do the I/O. Five methods, each port fixed by type; every method also
takes an optional `config` (`ModuleConfig`, `MCFG`). `src/compliance/dataProxyFamily.js` is the one home of
these rules.

| Method | Inputs | Outputs |
| --- | --- | --- |
| `describe` | `tick` TimerTick (optional) | `source` `$DSR`: identity, terms, `SERVED_TYPES`, limits, and `REFRESH_CADENCE_S` from the tick's `INTERVAL_MS`; not yet probed |
| `probe_requests` | `tick` TimerTick (required) | `requests` HttpRequest (one or more cheap probes; each `CONTEXT` a size-prefixed `$DSR` naming its target) |
| `fold_probe` | `response` HttpResponse (required, one or more), `source` `$DSR` (required) | `source` `$DSR`: revision, `UPSTREAM_UPDATED_AT_MS`, counts, `LAST_CHECKED_AT_MS`, `STATUS`, `LAST_ERROR` |
| `plan_request` | `http` `$HTQ` or `query` `$QRP` (exactly one) | `upstream` HttpRequest (one or more; each `CONTEXT` the size-prefixed `$QRP`), or `refusal` `$QRP` KIND Error |
| `translate` | `response` HttpResponse (required, one or more; `CONTEXT` = the `$QRP`) | `decision` `$QRP` (the request, or KIND Error) and `page` (`$QRP` header + size-prefixed records) |

Rules the SDK enforces (`validatePluginManifest`, so `compile`, `validate` and `check`):

- the five methods and their ports exist, each port carrying exactly its one type;
- no port carries `IngestRequest` (`INGQ`) or `IngestResult` (`INGR`), and none accepts any FlatBuffer;
- capabilities are among `http`, `timers`, `clock`, `storage_write`; never `storage_ingest`.

And on every flow that runs a data proxy (`flow check`, `flow compile`):

- every node's capabilities are among `http`, `timers`, `clock`, `storage_write`;
- no edge carries an `IngestRequest` or `IngestResult`;
- a `storage_write` node is fed `$DSR` and nothing else;
- a flow that serves HTTP (it runs `plan_request`, or declares an `api`) serves exactly the records route:
  `api.basePath` is `/api/v1/source/<id>/records` (`<id>` lowercase kebab-case) and every route's `path` is
  `""` (`data-proxy-flow-route`).

`flow check` refuses a repeated `edgeId` in any flow (`duplicate-edge-id`).

Times come from inputs (`HttpResponse.RETRIEVED_MS`), never a clock, so the same inputs give the same bytes in
the browser, WasmEdge and the WasmEdge container. `CONTEXT` is how an answer finds its question: the host's
`hostcap/http-request` echoes each request's `CONTEXT` in its response, in request order, all of one
invocation's requests answered in one invocation.

**Parallel fetches (`http.request_batch`, stack #2391).** An invocation carrying more than one request is one
`http.request_batch` hostcall when the host serves it (`host.listOperations`), else one `http.request` per
request; `sdm_http::fetch` (`#include "space_data_module_http.hpp"`) does both and builds every
`HttpResponse` itself, so the bytes are the same either way and on every host. The host starts the requests
in request order, at most its bound at a time (`httpBatchConcurrency`, default 8), each `TIMEOUT_MS` from
its own start, and answers in request order whatever order the upstream finished in. A request that fails is
still answered in place: `STATUS` 0, `ERROR` `<code>: <message>` (`timeout`, `too-large`, `not-authorized`,
`invalid-params`, `failed`), its `CONTEXT` echoed.

| `http.request_batch` | Frames |
| --- | --- |
| in | list `requests` (`HttpParams`, one per request); raw `url`, `headers`, `body`: N size-prefixed frames each (`headers` and `body` may be absent: N empty frames) |
| out | list `responses` (`HttpBatchResult`: `STATUS`, `RETRIEVED_MS`, `ERROR_CODE` empty when answered); raw `url`, `headers`, `body`, `error`: N size-prefixed frames each, request order |

`DATA_PROXY = 19` was appended to `PluginFamily` (`schemas/PluginManifest.fbs`). SDS has no
`pluginCategory` for it yet, so the signed `$PLG` carries `DataSource` (stack #2386).

## The two flows

The scaffold carries both, to live in the modules repository's `flows/`:

```
<source-id>-proxy  (mounted at GET|POST /api/v1/source/<source-id>/records)
  $HTQ ─▶ plan_request ─upstream─▶ hostcap/http-request ─▶ translate ─decision─▶ foundation/http-respond ─$HTR─▶ egress
                └──────refusal ($QRP Error)────────────────────────────page────▶  (respond_query)

<source-id>-probe  (timer; the node's cadence is the $DSR REFRESH_CADENCE_S)
  TimerTick ─▶ describe ─source─────────────────────────────▶ fold_probe ─source ($DSR)─▶ egress
          └──▶ probe_requests ─requests─▶ hostcap/http-request ─▶┘
```

The node stores the probe flow's `$DSR` (and announces a change with `$PNM`) and answers
`GET /api/v1/source/<source-id>` from it, without touching the upstream (stack #2365).

**The cadence is the node's.** `REFRESH_CADENCE_S` states the cadence the node actually runs the probe at,
never one compiled into the module (stack #2426). The host stamps it on every `TimerTick` it fires as
`INTERVAL_MS`: the interval its scheduler resolved for the trigger (config pin, operator schedule or the flow's
`defaultIntervalMs`), or the base window of the service's retrieval gate when that is longer, failure backoff
excluded, evaluated at each fire. `describe` writes `sdm::proxy::refreshCadenceS(INTERVAL_MS)`: whole seconds,
rounded up, saturating at UINT32_MAX. Without a tick, or with `INTERVAL_MS` 0, it writes 0, the IDL's "not
scheduled". `fold_probe` carries it unchanged. The probe trigger's `defaultIntervalMs` is the only place a
source's default cadence lives.

**The records route.** The node mounts the proxy flow at `/api/v1/source/<source-id>/records`: a mount at
`/<source-id>` would shadow its own `$DSR` route. It builds the route's anonymous access and CORS from each
declared route joined to the mount, so the flow declares
`"api": { "basePath": "/api/v1/source/<source-id>/records", "routes": [{ "path": "", "method": "GET", ... }] }`.
A route `"/records"` would be served at `.../records/records`, and the real records route would have no
anonymous access and no `Access-Control-Allow-Origin`, so no browser could read it (stack #2390). The
`<source-id>` is the `$DSR` `SOURCE_ID` `describe` emits; the template's E2E checks that basePath + route path
equal `proxyRecordsPath(SOURCE_ID)` (`space-data-module-sdk/proxy`).

**One egress.** A proxy flow has one egress: the `$HTR` from `foundation/http-respond`, whatever record
types the source serves. `translate`'s outputs are fixed (`decision` and `page`), and each page names its one
record type in its `$QRP` header (`SCHEMA_NAME`, `FILE_IDENTIFIER`). The data-source rule of a separate egress
port per record type (stack #2366; `egress-port-conflict`, stack #2374) is for flows that emit records to
`egress`; a proxy flow's records travel inside the `$HTR` body, so the rule does not apply to it.

## Request grammar

A client asks for records with

```
GET /api/v1/source/<SOURCE_ID>/records?<query>
```

The host hands the request to the flow verbatim as one `$HTQ`; the module decodes it into a `$QRP` inside
WASM (`sdm::proxy::queryFromHttp` in `space_data_module_proxy.hpp`, staged in every compile). No base64, no
JSON.

**Parameters.** The query is `application/x-www-form-urlencoded`: `NAME=VALUE` pairs joined by `&`; names and
values are percent-decoded (`%HH`, either case; `+` is a space) and must be UTF-8. Every name is a `$QRP`
field, spelled exactly as in the IDL:

| Parameter | `$QRP` field | Value |
| --- | --- | --- |
| `SCHEMA_NAME` | `SCHEMA_NAME` | Required. An SDS code without `$` (three of `A-Z0-9`), one of the source's `SERVED_TYPES`; another is 404 `not-found`. |
| `FROM_EPOCH_MS` | `FROM_EPOCH_MS` | Unix milliseconds, decimal int64; absent or `0` is unbounded. |
| `TO_EPOCH_MS` | `TO_EPOCH_MS` | As `FROM_EPOCH_MS`; `FROM_EPOCH_MS` after `TO_EPOCH_MS` is refused. |
| `LIMIT` | `LIMIT` | Decimal uint32, at most the source's `MAX_RECORDS_PER_RESPONSE`; absent or `0` is the source's default. |
| `CURSOR` | `CURSOR` | Opaque: a page's `NEXT_CURSOR`, verbatim. |
| `FILTERS` | one `QRPFilter` per occurrence | Repeatable, order kept: `<FIELD>:<OP>:<VALUE>`. `FIELD` is the served standard's IDL field name (`A-Z`, then `A-Z0-9_`); `OP` is a `qrpFilterOp` name exactly (`Eq`, `Ne`, `Lt`, `Lte`, `Gt`, `Gte`, `Contains`, `In`); `VALUE` is the rest, colons included, non-empty, comma-separated for `In`. A field or operator the source cannot select on is 400 `unsupported-filter`. |

Numbers are canonical decimal: digits with no leading zero, `-` only on the epochs. Any other parameter
name, a repeated scalar, an empty value, a malformed number, escape or UTF-8 sequence is 400
`invalid-query`, never ignored.

**Headers.** `If-None-Match` becomes the request's `ETAG` (`sdm::proxy::ifNoneMatch`): `*`, or the field's
entity-tags with `W/` dropped, joined by `", "`; a member that is not an entity-tag is left out. If-None-Match
compares weakly (RFC 9110 13.1.2), so `foundation/http-respond` answers 304 when the page's `ETAG`, `W/`
dropped, is one of them, or the field is `*`. An edge that compresses weakens a validator (Cloudflare sends
`W/"x"` for `"x"`), and the 304 still comes.

**The page ETAG is weak.** `sdm::proxy::pageEtag(bytes, size)` is `W/"<sha256>"` over the bytes that select
the page's content: its records, or (a page assembled from several upstream answers) the selection and every
upstream body. A strong ETag promises identical bytes (RFC 9110 8.8.1), and the page header's `AS_OF_MS`
and `GENERATED_AT_MS` move with every fetch while the records do not; covering them would never revalidate,
and leaving them out would drop the page's provenance. Two pages with one weak ETag carry the same records.

**Validators are the module's.** The node sends the upstream exactly the headers the module's `HttpRequest`
names and adds no validator of its own (sdn #409). The module carries the client's `$QRP` `ETAG` itself: in
the upstream request's `CONTEXT` and back on `translate`'s `decision`, where `respond_query` compares it with
the page `ETAG`. It never forwards it upstream: the page `ETAG` is the weak SHA-256 of the page's records, not an
upstream validator. A module that sends the upstream a conditional request of its own must answer the
upstream's 304 from records it already holds, and a proxy holds none, so the template sends none: every
upstream answer is a full body, and a second identical request gets the same records (the template's E2E
checks it). An upstream 304 reaching `translate` is a 502 `upstream-failed`, never an empty page.

**Methods.** `GET` and `HEAD` use the query. `POST` carries an empty query and a body of exactly one
size-prefixed `$QRP` (KIND `Request`) setting only the fields above; any other field set is 400. Another
method is 405 `method-not-allowed`. A path that does not end in `/source/<SOURCE_ID>/records` is 404
`no-route`.

**Canonical form.** Two clients asking for the same records should send the same URL, so an edge cache keys
them once. The canonical encoder is `encodeProxyQuery` (`space-data-module-sdk/proxy`): parameters in the
order `SCHEMA_NAME`, `FROM_EPOCH_MS`, `TO_EPOCH_MS`, `LIMIT`, `CURSOR`, then `FILTERS` in the caller's order;
zero or absent values left out; every byte of a value percent-encoded as upper-case `%HH` except
`A-Z a-z 0-9 - . _ ~ :`. The module accepts any order.

```
/api/v1/source/gfz-kp/records?SCHEMA_NAME=SPW&FROM_EPOCH_MS=1797033600000&LIMIT=2
/api/v1/source/gfz-kp/records?SCHEMA_NAME=SPW&FILTERS=DATE:In:2026-12-12%2C2026-12-14
```

**Answer.** `foundation/http-respond` `respond_query` renders it:

- **200**, `application/vnd.sdn.flatbuffers.stream`: one size-prefixed `$QRP` page header (KIND `Page`,
  `SCHEMA_NAME`, `FILE_IDENTIFIER`, `RECORD_COUNT`, `LIMIT`, `CURSOR`, `NEXT_CURSOR` (empty on the last page),
  `ETAG`, `AS_OF_MS` = when the upstream answered, `STORED` 0), then `RECORD_COUNT` size-prefixed records.
- **304** when `If-None-Match` weakly matches the page `ETAG`, with that `etag`.
- A `$QRP` KIND `Error` with its `HTTP_STATUS`: 400 `invalid-query` or `unsupported-filter`, 404 `not-found`
  or `no-route`, 405 `method-not-allowed`, 502 `upstream-failed` when the upstream did not answer usably.

**Cache-Control.** A 200 or 304 carries none of its own: the node's source policy applies (`public,
max-age=<REFRESH_CADENCE_S>, stale-while-revalidate, stale-if-error`). `respond_query` sets every other answer's:
a deterministic refusal (400, 404, 405, 406, 410, 414) is `max-age=60`, the same request refused again for a
minute; any other error (502 `upstream-failed`, 503, 422, 429, 401, 403, ...) is `no-store`, so no cache keeps
it and a cached good page is what `stale-if-error` serves while the source is down. The node replaces its
default with the flow's value on a data_proxy route.

## Fitting a source

- **One resource, plain text** (the GFZ example): one probe, one upstream request per page; `translate`
  selects from the file.
- **XML** (NASA DSN Now: `dsn.xml` and `config.xml`): `probe_requests` emits one probe per resource, the
  `config.xml` probe's `CONTEXT` carrying its `SERVED_TYPES` entry (`SOURCE_URL`), so `fold_probe` sets
  `REVISION_KIND PAYLOAD_TIMESTAMP` from `dsn.xml`'s `<timestamp>` at source level and each type's counts from
  the payload; `plan_request` picks the resource by `SCHEMA_NAME`; `translate` parses the XML in WASM.
- **Git-tree revision** (Skydex: `$ADF` and `$SBD`/`$CSO`/`$EXO` from the `findings/` directory of a GitHub
  repository): the probes read the commit and the `findings/` tree SHA (`REVISION_KIND GIT_TREE`), and the
  record count from the tree listing. Records addressed through an index need two upstream round trips per
  page (the index, then the record files); the flow chains them as plan_request ->
  `hostcap/http-request` -> a second planning method of the module -> `hostcap/http-request` -> translate,
  every request carrying the same `$QRP` as `CONTEXT`. The family contract fixes the five methods and allows
  a module more.
