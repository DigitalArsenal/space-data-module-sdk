# Reentry

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Atmospheric reentry: the descent corridor, aerothermal heating, ablation and demise of components, and the surviving-debris ground footprint.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/reentry` | The descent from orbit to the ground: deorbit burns, ballistic, lifting and winged returns, heating and peak load, breakup fragments on their way down, a deployable heat shield, and predicted decay for one object or a catalog | `$RDM`, `$MPL`, `$OMM` to `$REM`, `$MPL`, `$RDM` |
| `analysis/reentry`, method `fly_footprint` | Where the pieces of a deorbit land, from repeated flights with stated errors | `$MPL` to `$MPL`, `$REM` |
| `analysis/edl-parachute-recovery` | Capsule entry, stagnation heating, parachute stages, and powered lunar descent | `MCFG` to `$OEM`, `$PCE` |
| `data-proxy/eusst-reentry`, `data-proxy/spacetrack-tip` | Published reentry predictions, passed through. They bring data in and model nothing | to `$RDM` |

The two analysis modules were built before `"pluginFamily": "reentry"` existed
(SDK 0.30.0) and declare `analysis` until their repository releases them again.
The two proxies stay `data_proxy`.

What does not exist is the demise side of a family contract: a shared materials
record, and a stated way to take the atmosphere from the
[environment](environment.html) family rather than carry one inside the module.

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
as the modules above do, declare `"pluginFamily": "reentry"`, and expect to migrate to the family ABI
when it is ratified.
