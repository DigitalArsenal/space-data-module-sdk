# Parser

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Bytes in someone else's format in, Space Data Standards records out, and often
the reverse. A parser opens no connection and stores nothing. It is given the
bytes, and it either returns records or refuses with the place and the reason.

Fetching the bytes belongs to a [data source](data-source.html) or a
[data proxy](data-proxy.html). Decoding a radio signal belongs to an
[RF decoder](rf-decoder.html). Judging whether well-formed records are true
belongs to a [validator](validator.html).

## What exists today

Nine parsers in the first-party `space-data-network-modules` repository, and one
closed one:

| Module | Reads | Records out |
| --- | --- | --- |
| `files/ccsds-messages` | CCSDS navigation messages; writes them too | `$AEM`, `$TDM`, `$OMM`, `$OEM`, `$OPM` |
| `files/orbit-products` | Orbit containers, VCMs and operator ephemeris formats | `$OEM`, `$OPM`, `$OCM`, `$AEM` |
| `files/rinex` | RINEX observations and navigation files | `$GNO`, `$OEM` |
| `files/geotiff` | GeoTIFF rasters | `$GDI` |
| `files/geospatial-formats` | NITF 2.1, DTED, CityGML and other raster formats | `$GDI`, `$DTT` |
| `files/misb-klv` | Motion-imagery metadata in video streams | `$GDI` |
| `files/tactical-feeds` | Recorded captures of tactical track formats | `$TRK`, `$GDI`, `$OEM` |
| `files/dis-hla-gateway` | Recorded DIS and HLA simulation captures; writes them too | `$TRK`, `$OEM`, `$RFO` |
| `files/aeronautical-catalog` | ARINC 424 and airfield tables | `$TFN`, `$AVL`, `$SIT` |

A foreign format has to arrive on some port. These modules take it either inside
a `$NCD` record or on a port that accepts any FlatBuffer. A family contract would
settle on the first, because an untyped port tells a caller nothing.

## Declaring it

Declare `"pluginFamily": "parser"`.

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
as the modules above do, declare `"pluginFamily": "parser"`, and expect to migrate to the family ABI
when it is ratified.
