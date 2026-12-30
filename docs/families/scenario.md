# Scenario

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Running the whole thing: a mission sequence, a campaign of many runs, a trade
study over designs, or a session with people in it, together with the record that
lets the run be repeated exactly. A scenario module decides which runs happen and
what is kept. It does not own the physics; it is handed it.

Ordering activities within one run belongs to the [scheduler](scheduler.html).
Wiring modules into one artifact is a [flow](flow.html).

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it runs | Records in and out |
| --- | --- | --- |
| `analysis/scenario-runner` | A mission sequence with stopping conditions and maneuvers, a script of scenario commands, and co-simulation with other simulators | `$SCN`, `$OPM` to `$SCN`, `$OEM`, `$MNV`, `$ACW` |
| `analysis/campaign-runner` | Monte Carlo campaigns, parameter sweeps and sensitivity studies, all from a seed | `$CMP` to `$CMP` |
| `analysis/trade-study` | Up to 2,000 constellation designs, scored side by side | `$CMP`, `$SIT` to `$CMP` |
| `analysis/study-cases` | The cases of a study against a baseline: difference, percent, rank | `$CMP` to `$CMP` |
| `analysis/study-review` | Queries on a study's evidence, and sealed receipts that show tampering | `$STD` to `$STD` |
| `analysis/mbse-exercise-engine` | Exercises with objectives and injected events, and SysML behavior | `$SCN`, `$OEM`, `$ACW` to `$SCN`, `$OEM`, `$ACW` |
| `analysis/ground-segment-sim` | What the operators of a ground segment know, with outages and late packets | `$GSD` to `$GSD` |
| `analysis/command-path` | How the delay from decision to spacecraft affects formation keeping | `$OPM`, `$SIT` to `$CMP` |
| `analysis/camera-script` | A camera script as a film plan, frame by frame | `MCFG` to `$SCN`, `$CMP` |

## Live sessions and replay: OEL v1.9.0

Orbital Engineering Lab (OEL) v1.9.0 added sessions with several observers, each
with their own view, explicit control by one pilot, and a recording of the run
with its commands so that it can be replayed.

| OEL v1.9.0 | Here |
| --- | --- |
| Repeat a run exactly | Ships for computed runs: a campaign repeats from its seed |
| Replay a list of commands | Ships for scripted commands: `execute_connect_session` in `analysis/scenario-runner` runs them against a `$SCN`. It is not a live session |
| Several observers with their own views, one pilot in control, and replay from a journal of the pilot's commands | Tracked in stack #1372, #2964 and #4359. Not shipped |

## Declaring it

Declare `"pluginFamily": "scenario"` (SDK 0.30.0 or later). The modules above
were built before the member existed and declare `analysis` until their repository
releases them again.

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
as the modules above do, declare `"pluginFamily": "scenario"`, and expect to migrate to the family ABI
when it is ratified.
