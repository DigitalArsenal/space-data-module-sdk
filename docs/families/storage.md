# Storage

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Keep records, find them again, archive them, and delete them when their time is
up. A storage module owns the rules: what is kept, how it is indexed, how a
revision is proved unchanged. The database, the disk and the object store belong
to the host, and the module reaches them through declared capabilities.

Rows and streams follow the [FlatSQL host contract](../flatsql-host-contract.html)
and the [FlatSQL streaming standard](../flatsql-streaming-standard.html).

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it does |
| --- | --- |
| `hostcap/flatsql-query`, `hostcap/flatsql-store` | Read rows from the node's FlatSQL store, and write records to it |
| `hostcap/storage-ingest`, `hostcap/storage-write` | Take a batch of records into the store with its source, and write one typed record |
| `storage/record-archive` | Archives batches by digest and restores complete revisions |
| `storage/object-s3` | One signer and reader for every S3-compatible object store. It makes the requests; a host node sends them |
| `storage/mission-index` | A compact, verified index over immutable revisions |
| `storage/credentials` | Opens a sealed store credential with the host's key and puts it in the node's credential store. The rules are in [credential lanes](../secrets-capability.html) |
| `data-source/record-retention` | Keeps a rolling window of records and deletes what falls out of it |

A module that keeps its own state inside one instance is not storage. A module
that needs records from the node asks a storage node in its flow for them.

## Declaring it

Declare `"pluginFamily": "storage"` (SDK 0.30.0 or later). The modules above were
built before the member existed and declare `infrastructure` or `data_source`
until their repository releases them again.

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
as the modules above do, declare `"pluginFamily": "storage"`, and expect to migrate to the family ABI
when it is ratified.
