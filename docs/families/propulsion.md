# Propulsion

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Model thrust production and propellant consumption: thruster performance, specific impulse, throttle and duty-cycle behavior, tank state and mass depletion over a burn. It supplies the maneuver family rather than replacing it — maneuver decides the burn, propulsion decides what the vehicle can actually deliver and what it costs in mass.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/dual-mode-propulsion` | A spacecraft that feeds chemical and electric thrusters from one tank, against one that is chemical only | `$PCE` to `$PCE` |
| `analysis/electric-transfer` | A low-thrust transfer flown with shadow, the Moon and the Sun | `$OPM`, `$OEM` to `$OEM`, `$CMP` |
| `actuators/spacecraft-actuators` | Main engine and thruster clusters: allocation, limits and tank depletion | `$ACU` to `$ACU` |
| `analysis/mission-maneuvers`, method `simulate_propulsion_network` | Tanks, lines and thrusters as one network | `$PCE` to `$MNV`, `$PCE` |
| `analysis/maneuver`, method `plan` | Propellant for each burn of a plan and for the whole plan | `$MPL` to `$MPL` |

New modules declare `"pluginFamily": "propulsion"` (SDK 0.30.0 or later). The
modules above were built before it existed and declare `analysis` or, for the
last, `maneuver`.

Note that a propulsion contract is inseparable from a mass-properties contract: a thrust model that cannot report the mass it consumed is not usable by a propagator that integrates the resulting acceleration. Expect these to be ratified together.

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
as the modules above do, declare `"pluginFamily": "propulsion"`, and expect to migrate to the family ABI
when it is ratified.
