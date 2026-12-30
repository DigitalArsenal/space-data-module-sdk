# GNC

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Closed-loop guidance, navigation and control. A GNC module observes estimated state, decides what the vehicle should do, and commands the maneuver and attitude families. It is the only family in the dynamics group that is allowed to be stateful across a scenario timeline, because a controller without memory is not a controller.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `gnc/adcs-controllers` | A closed attitude loop in six degrees of freedom, with guidance reference, control law and safety gates. Each step returns a checkpoint to continue from | `$GNC`, `$PCF`, `$PNL` to `$GNC` |
| `gnc/mission-executive` | The onboard mode machine: priorities, safety gates, command phases | `$GNC` to `$GNC` |
| `gnc/plan-reader` | A signed burn plan, checked and then read into commands. It is a [validator](validator.html) | `$PNM`, `$REC` to `$MNV`, `$GNC` |
| `analysis/rpo-control` | Closed-loop control for rendezvous and proximity operations | `$MVW`, `$OCM` to `$MVW`, `$OEM` |
| `basilisk/runtime` | Basilisk's flight software and dynamics stepped together | `$GNC`, `$ACU` to `$GNC`, `$ACU` |
| `analysis/estimation`, method `run_relative_navigation` | Relative navigation filters | `$EST` to `$EST` |

New modules declare `"pluginFamily": "gnc"` (SDK 0.30.0 or later). The modules
above were built before it existed and declare `analysis`, `basilisk` or
`validator`.

The modules that step a loop carry their state in the record: a step takes a
checkpoint and returns the next one, so a run can stop and continue later from
the same bytes. A family contract should keep that.

### Camera images in the loop: OEL v1.9.0

Orbital Engineering Lab (OEL) v1.9.0 returns camera images, each with its time,
to flight software, and can replay them.

| OEL v1.9.0 | Here |
| --- | --- |
| Navigation from images, evaluated | Ships: `evaluate_small_body_autonav` in `analysis/small-body-mission` works out how well a spacecraft knows its place from its own pictures of an asteroid |
| Images of a scene | Ship: `analysis/simulated-imagery` and `analysis/eoir-radiometry` compute the picture a camera would take |
| Rendered images returned to a control loop with their time, and replayed | Tracked in stack #1372 and #2964. Not shipped: no control-loop method takes an image |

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
as the modules above do, declare `"pluginFamily": "gnc"`, and expect to migrate to the family ABI
when it is ratified.
