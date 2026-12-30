# Data proxy

**Status: SHIPPED.** The contract is five fixed methods, enforced by the SDK
when a module is compiled, validated and checked, and by the flow checks when it
is composed. It has a template with a working example and first-party modules in
service. It is an invoke contract, so it has no ABI header and no conformance
kit; the enforced manifest and flow rules do that job.

**The contract is [Data proxy sources](../data-proxy.html).** This page says when
to choose the family.

## Scope

One external source, served by pass-through. A request goes upstream, the reply
comes back as Space Data Standards records, and the node keeps nothing except a
`$DSR` that describes the source: its terms, freshness, record counts and
health.

A source whose records the node must keep is a [data source](data-source.html).

| The source | Family |
| --- | --- |
| Someone else's service, readable on demand | `data_proxy` |
| Must be queried across time, or joined with other records on the node | `data_source` |
| Disappears, limits its rate below the node's demand, or offers only bulk snapshots | `data_source` |
| Produced by the node or its operator | `data_source` |

## The five methods

| Method | What it does |
| --- | --- |
| `describe` | States the source's identity, terms, served types and limits as a `$DSR` |
| `probe_requests` | Names the cheap requests that show whether the source is up and how fresh it is |
| `fold_probe` | Folds the probe responses into the `$DSR` |
| `plan_request` | Turns one `$HTQ` or `$QRP` into upstream requests, or refuses it |
| `translate` | Turns the upstream responses into a page of records |

The module does no I/O of its own. Host nodes in its flow make the HTTP
requests and store the `$DSR`.

## What exists today

- `templates/data-proxy-module`, scaffolded by
  `space-data-module init --family data-proxy --name <source-id>`, with a
  working space-weather example, its two flows and an end-to-end test.
- `src/compliance/dataProxyFamily.js`, the one home of the contract's rules.
- 39 first-party modules that declare the family (December 2026), covering
  space weather, launch notices, reentry predictions, frequency filings and
  other public sources.

## Declaring it

Declare `"pluginFamily": "data_proxy"`. The signed `$PLG` inside the artifact
still carries the older `DataSource` type, because the embedded record has no
value for this family yet; the manifest and the `$CCT` class are the ones to
read.
