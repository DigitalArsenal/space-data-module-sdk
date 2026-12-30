# Breakup

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Fragmentation events: given a parent object and an event energy, produce a fragment population with area-to-mass ratio, delta-v and size distributions, and the resulting fragment states.

## What exists today

No module has breakup as its whole job. NASA's standard breakup model (EVOLVE 4.0)
runs in two places: inside the OrbPro engine's own WebAssembly, and inside one
module, for the collisions it judges. Both write the result as a `$SBM` record,
which other modules read. In the first-party `space-data-network-modules`
repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/sdn-wargame-referee`, method `adjudicate_turn` | The fragments of a collision that happens during a turn, from the standard model | `$OPS`, `$ORD`, `$OCM` to `$SBM`, `$ADJ` |
| `analysis/asat-reach`, method `summarize_breakup` | Statistics of a breakup against the standard model: counts, area-to-mass, delta-v | `$SBM` to `$PCE` |
| `analysis/reentry`, method `evaluate_breakup_reentry` | Which fragments come down, how soon, and where | `$SBM` to `$REM` |
| `analysis/access`, method `assess_debris_screen` | Screening against the debris of an event | `$SBM`, `$CAT` to `$CSA` |

A module whose job is the generation itself declares `"pluginFamily": "breakup"`
(SDK 0.30.0 or later). None does yet.

A fragment population is only acceptable if it matches the standard breakup model within tolerance. Any future harness in this family inherits that parity requirement as an admission gate, not as a nice-to-have — a breakup module that produces a plausible-looking cloud with the wrong distribution is a failure, not an approximation.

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
as the modules above do, declare `"pluginFamily": "breakup"`, and expect to migrate to the family ABI
when it is ratified.
