# Scheduler

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Ordering and tasking across a scenario timeline: when a maneuver fires, when a sensor is tasked, when a downlink is attempted, and how competing demands are resolved against constraints.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/mission-scheduler` | Observations and downlinks for several spacecraft, without conflicts, within slew, energy and storage limits | `$MSC` to `$MSC` |
| `analysis/schedule-bridge` | Access windows and chains turned into a scheduling request for the module above | `$ACH`, `$ACW` to `$MSC` |
| `analysis/operations-scheduling` | Sensor tasking, network contacts, replanning, weather backups, store and forward | `$ACI`, `$ACW`, `$SIT` to `$ACI`, `$ACW` |
| `analysis/sda-operations-scoring` | Live sensor tasking plans, and a score for the operation afterwards | `$PCE` to `$PCE` |

They were built before `"pluginFamily": "scheduler"` existed (SDK 0.30.0) and declare
`analysis` until their repository releases them again.

A scheduler is a decision family, not a physics family, and its contract is dominated by determinism: the same inputs must produce the same schedule in every runtime, which makes any use of iteration order over unordered containers a defect rather than a detail.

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
as the modules above do, declare `"pluginFamily": "scheduler"`, and expect to migrate to the family ABI
when it is ratified.
