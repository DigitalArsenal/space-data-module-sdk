# Resources

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

What a spacecraft has to spend and how fast it spends it: electrical power,
heat, propellant that boils off, and the arrays, batteries, radiators and
heaters that supply them. The family answers whether a planned schedule is
affordable, and which resource runs out first.

Thrust and burn mass belong to [propulsion](propulsion.html). Choosing when each
activity runs belongs to the [scheduler](scheduler.html); this family says what
the chosen schedule costs.

## What exists today

One module in the first-party `space-data-network-modules` repository,
`analysis/spacecraft-resources`, covers the whole scope:

| Method | What it computes | Records in and out |
| --- | --- | --- |
| `simulate_thermal_network` | Node temperatures over time | `$THM`, `$PPS` to `$THM` |
| `simulate_power_schedule` | Array, battery and load through a schedule | `$PPS` to `$PPS` |
| `allocate_hosted_payloads` | Hosted payloads fitted to a bus and its access windows | `$BUS`, `$PLD`, `$ACW` to `$LKS` |
| `simulate_cryo_storage`, `simulate_cryo_transfer`, `evaluate_depot_refueling_budget` | Boil-off, transfer between vehicles, and what a depot delivers | `$THM`, `$SVC`, `$OEM` to `$THM`, `$SVC` |
| `simulate_retractable_solar_array` | An array that is stowed and deployed again | `$PNL`, `$PPS` to `$PNL`, `$PPS` |
| `simulate_surface_night_survival`, `evaluate_lunar_surface_base` | A lander, rover or base through the lunar night | `$SIT` to `$PPS`, `$THM` |

## Resources on a schedule: OEL v1.9.0

Orbital Engineering Lab (OEL) v1.9.0, an open-source mission lab whose features
the network tracks, added spacecraft resource use evaluated against a schedule.

| OEL v1.9.0 | Here |
| --- | --- |
| Power through a schedule | Ships: `simulate_power_schedule` |
| Heat from the same run | Ships as a separate call: `simulate_thermal_network` accepts a `$PPS`, the record the power method returns |
| Heaters switched by a thermostat | Ships for the lunar surface night only |
| Thermostats in the general network, and heating during ascent | Tracked in stack #4503. Not shipped |

## Declaring it

Declare `"pluginFamily": "resources"` (SDK 0.30.0 or later). The module above
was built before the member existed and declares `analysis` until its repository
releases it again.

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
as the modules above do, declare `"pluginFamily": "resources"`, and expect to migrate to the family ABI
when it is ratified.
