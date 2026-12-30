# Exporter

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Space Data Standards records in, and the file, message or report that another
tool reads out. An exporter decides nothing about the content: it states what it
could not carry across and refuses rather than dropping a field in silence.

Sending the file anywhere belongs to
[infrastructure](infrastructure.html). Drawing it belongs to a
[renderer](renderer.html).

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | Writes | Records in and out |
| --- | --- | --- |
| `exporter/vcard-projection` | Contact cards from an entity profile, and reads them back | `$EPM` to `$VCF` |
| `exporter/skydex-publisher` | A checked finding as a submission bundle with receipts | `$ADF`, `$EOO`, `$FIL` to `$FIL`, `$RPT` |

Two closed first-party exporters ship too, one for tables and one for ephemeris
files. Several [parsers](parser.html) also write the format they read, among
them `files/ccsds-messages` and `files/dis-hla-gateway`.

## Replay export: OEL v1.8.0 and v1.9.0

Orbital Engineering Lab (OEL) v1.8.0 can export a finished run as a Blender
replay, and v1.9.0 records and replays a run together with its commands. No
module here writes a Blender scene. That work is tracked in stack #3869, and it
belongs in this family: a run's records in, a scene file out.

## Declaring it

Declare `"pluginFamily": "exporter"`.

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
as the modules above do, declare `"pluginFamily": "exporter"`, and expect to migrate to the family ABI
when it is ratified.
