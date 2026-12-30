# Behavior

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Scripted or reactive decision logic that drives other families: rules, state machines, and responses to scenario conditions that decide what a vehicle attempts next.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `gnc/mission-executive` | The onboard mode machine: which mode runs next, and which safety gate stops it | `$GNC` to `$GNC` |
| `analysis/intent-hypothesis` | How well each explanation of an object's behavior fits the evidence, and what the evidence does not show | `$IHE`, `$MNV`, `$OOE` to `$IHE` |
| `analysis/threat-matrix` | Threats of several kinds to a set of assets, in one table | `$SCR`, `$SIT`, `$CDM` to `$TMX` |
| `analysis/coa-synthesizer` | Defensive courses of action, compared and rechecked for conflicts | `$TMX`, `$COA` to `$COA`, `$DCO` |
| `analysis/sdn-wargame-referee` | A turn of a two-sided exercise: orders judged, and what each side then believes | `$OPS`, `$ORD` to `$ADJ` |
| `analysis/intercept-endgame` | Tracking and guidance for the last phase of an engagement | `$RDO`, `$TRK` to `$TRK`, `$MSL` |

They were built before `"pluginFamily": "behavior"` existed (SDK 0.30.0) and declare
`analysis` until their repository releases them again.

Behavior and scheduler overlap and may not survive as two families. Behavior decides what to attempt; the scheduler decides when it happens against constraints. If a freeze cannot draw that line crisply, one family is the right answer rather than two.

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
as the modules above do, declare `"pluginFamily": "behavior"`, and expect to migrate to the family ABI
when it is ratified.
