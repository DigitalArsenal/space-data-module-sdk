# Attitude

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Produce body orientation over time, independent of translational state: attitude profiles, pointing modes, slew dynamics, and the quaternion or direction-cosine output a renderer, a sensor model or a signature model consumes.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/attitude-coverage` | Attitude profiles (nadir, sun-pointing, target tracking, spin, slews) and what the body sees along them | `$OEM`, `$APM` to `$AEM`, `$APM` |
| `basilisk/attitude-sensors` | What a star tracker and a gyro would read, from a true attitude history | `$AEM` to `$ACM` |
| `actuators/spacecraft-actuators` | A commanded torque and force shared among wheels, magnetorquers, gyros and thrusters, with their limits and faults | `$ACU` to `$ACU` |
| `analysis/spacecraft-pointing-cov` | Pointing of sensors on a body with several moving parts | `$OEM`, `$SNR` to `$AEM` |
| `analysis/estimation`, method `run_attitude_estimation` | Attitude filters, alone and joined with the orbit | `$EST` to `$EST` |
| `foundation/attitude-math` | The kinematics the others share | `$RBK` to `$RBK` |

New modules declare `"pluginFamily": "attitude"` (SDK 0.30.0 or later). The
modules above were built before it existed and declare `analysis`, `basilisk` or
`foundation`.

The frame discipline here is stricter than in most families: an attitude output is meaningless without naming both the body frame and the reference frame it is expressed against, and any freeze will have to make both mandatory fields rather than documented conventions.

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
as the modules above do, declare `"pluginFamily": "attitude"`, and expect to migrate to the family ABI
when it is ratified.
