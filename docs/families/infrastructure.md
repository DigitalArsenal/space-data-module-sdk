# Infrastructure

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

The node's own plumbing, as modules: connectors that let a flow use one host
capability, bridges to another system, and publication. Three manifest families
meet here, `infrastructure`, `bridge` and `publisher`.

Reading and writing records belongs to [storage](storage.html). Protecting and
granting modules belongs to [licensing](licensing.html).

## What exists today

A flow does I/O through a connector: a small module that holds one capability and
turns typed records into that one kind of host call. The connectors in the
first-party `space-data-network-modules` repository:

| Module | The capability it brings to a flow |
| --- | --- |
| `hostcap/http-request` | Outbound HTTP: `HttpRequest` to `HttpResponse` |
| `hostcap/clock`, `hostcap/random` | The time (`$TIM`) and random bytes (`$RND`) |
| `hostcap/file` | Read and write one file (`$FIL`) |
| `hostcap/ipfs-add` | Add content and return its publication record (`$PNM`) |
| `hostcap/p2p-discovery` | Peers, standards and datasets seen on the network |
| `hostcap/node-status`, `hostcap/node-activity` | What this node is and what it has been doing |

Four more connectors, for the FlatSQL store, are listed under
[storage](storage.html). `network/cloudflare-registrar` plans DNS records for
known peers, and several flows carry a small control module that advances their
state from one tick to the next.

Keeping I/O in connectors is what lets every other family stay pure. A module
that computes never holds the network capability, and a reader can see from the
flow's nodes exactly what it reaches.

## Declaring it

Declare `"pluginFamily": "infrastructure"`, `"bridge"` or `"publisher"`. No
module in the open repository declares `bridge` or `publisher` yet.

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
as the modules above do, declare `"pluginFamily": "infrastructure"`, and expect to migrate to the family ABI
when it is ratified.
