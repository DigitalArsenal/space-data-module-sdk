# Catalog

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Keeping lists of things, and keeping them straight: which object an observation
or an element set belongs to, how identifiers from different providers match,
which source wins when they disagree, and what each named parameter means. The
network's list of its own modules, and what each one can do, is a catalog too.

Fitting the orbit belongs to [estimation](estimation.html). Storing the rows
belongs to [storage](storage.html).

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it does | Records in and out |
| --- | --- | --- |
| `analysis/catalog-composer` | Composes a catalog with stated source precedence, reviews identifier conflicts, tests identity on trajectories | `$CAT`, `$XMT`, `$OEM`, `$OMM`, `$OCM` to `$CAT`, `$OMM`, `$OCM` |
| `analysis/catalog-synthesis` | Merges stored element sets from several sources into one catalog, on a timer | stored `$OMM` to `$OMM`, `$CAT` |
| `analysis/catalog-release` | Checks attributed fits against their receipts and returns the unsigned release records | `$PVN`, `$OMM`, `$OCM` to `$CAT` |
| `flows/catalog-builder` | Builds a whole catalog by running a propagator over it | `$OMM`, `$PCF`, `$SPW` to `$OCM`, `$OEM` |
| `analysis/parameters`, `analysis/report-parameter-catalog` | Publish and evaluate catalogs of named calculation parameters | `$PCE`, `$OEM` to `$PCE` |

## The capability graph: OEL v1.9.0

Orbital Engineering Lab (OEL) v1.9.0 added an offline knowledge graph of its own
capabilities. Here it ships in the SDK itself as
[`space-data-module graph`](../capability-graph.html). It reads
`plugin-manifest.json` files on disk, links modules through the exact Space Data
Standards types on their ports, and answers which module produces a record, what
can consume it, and which chain of modules leads from one record to another. It
opens no network connection.

## Declaring it

Declare `"pluginFamily": "catalog"` (SDK 0.30.0 or later). The modules above
were built before the member existed and declare `analysis`, `propagator` or
`infrastructure` until their repository releases them again.

## What ratification requires

A family reaches Designed when an ABI has been drafted against a real consumer,
and Shipped only when all of the following exist:

- A single `.fbs` schema as the source of the wire layout.
- A generated ABI header with size and offset locks, plus a drift gate that
  fails when the schema and the committed header disagree.
- Declared units and frames per field, named sentinels, and named negative error
  codes.
- A conformance kit carrying its own negative control, and a reference module.
- A stated tri-runtime parity envelope.
- Exactly one generic consumer port.

Until then there is no family ABI to build against. Build a records-in,
records-out module through the [BYO-wasm quickstart](../byo-wasm-quickstart.html),
as the modules above do, declare `"pluginFamily": "catalog"`, and expect to migrate to the family ABI
when it is ratified.
