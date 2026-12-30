# Sensor

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Detection geometry and instrument tasking: field of regard and field of view, access windows, detection thresholds against a target signature, and the coverage products that follow from them.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/access` | Access windows, percent of time covered, sites in an area, scanning sensors, interference and exclusion zones | `$ACW`, `$PLN`, `$CSA` to `$ACW`, `$MSR`, `$CSA` |
| `analysis/multibody-access-coverage` | Access and coverage about any body, with horizon masks and lighting | `$OEM`, `$SIT`, `$SNR` to `$ACW` |
| `analysis/constellation-scale-ops` | Access and coverage for thousands of satellites | `$OEM`, `$OMM`, `$SIT`, `$SNR` to `$ACW` |
| `analysis/observation-simulator` | What radar, optical and passive radio sensors would have measured, with noise and false alarms | `$ACW` to `$RDO`, `$EOO`, `$RFO` |
| `analysis/radar-performance` | Radar range, detection probability, passive radar and synthetic-aperture performance | `$SIT`, `$SNR`, `$OEM` to `$ACW`, `$SAR` |
| `analysis/optical-astrometry` | Star field images into positions, tracks and a first orbit | `$FIL`, `$STR` to `$TDM`, `$EOO`, `$OCM` |
| `analysis/site-placement` | Where to put stations or sensors | `$SIT`, `$ACW` to `$SIT`, `$CVG` |
| `analysis/ssn-sensor-inference` | Sensor definitions inferred from published element sets | `$OMM`, `$OEM`, `$SIT` to `$SNR` |

These declare `analysis`. `"pluginFamily": "sensor"` has been in the enum from
the start (`SENSOR = 0`) and is what a new module of this kind should declare.
Closed first-party packages for sensor coverage, sensor models and sensor shaders
ship too.

None of that constitutes a public family ABI: there is no sensor `.fbs` single source, no generated header with size and offset locks, no conformance kit and no reference module a third party could build against. This is the family where the gap between 'capability exists' and 'contract exists' is widest. A third party can ship a sensor module today, on the records above; it cannot yet be swapped in behind a consumer's sensor port, because there is no such port.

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
as the modules above do, declare `"pluginFamily": "sensor"`, and expect to migrate to the family ABI
when it is ratified.
