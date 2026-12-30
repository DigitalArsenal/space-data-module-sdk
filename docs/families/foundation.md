# Foundation

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

The math every other module needs and should not write again: reference frames,
time scales, attitude kinematics, orbital element conversions, interpolation and
numerics. The network keeps one home for each, so that two modules asked for the
same transformation give the same answer.

A foundation module knows nothing about missions. If a name on a port mentions a
spacecraft, it probably belongs to another family.

## What exists today

Nine modules in the first-party `space-data-network-modules` repository declare
the family:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `foundation/frames` | Positions between reference frames, with Earth orientation | `$FRM`, `$EOP` to `$FRM` |
| `foundation/time` | Conversion between time scales | `$TIM` to `$TIM` |
| `foundation/orbits` | Elements to Cartesian state and back, and the simple force terms | `$OMM`, `$OPM`, `$OCM`, `$OEM` in and out |
| `foundation/attitude-math` | Rigid-body attitude kinematics | `$RBK` to `$RBK` |
| `foundation/numerics` | Root finding, saturation, discretization, noise sequences | `$NUM` to `$NUM` |
| `foundation/math-bspline` | B-spline interpolation | `$BSP` to `$BSP` |
| `foundation/cosmology` | Cosmological distances, redshift and supergalactic coordinates | `$PCE` to `$PCE` |
| `foundation/http-route`, `foundation/http-respond` | An HTTP request to a typed query, and typed records to an HTTP response | `$HTQ` to `$QRP`; records to `$HTR` |

The last row is routing rather than math. It sits here because flows on every
node share it.

A module that needs this math inside its own computation links the same C++
source at build time. Calling a foundation module through the invoke envelope
suits a flow or an application, not the inner loop of an integrator.

## Declaring it

Declare `"pluginFamily": "foundation"`. The `$CCT` class is
`FOUNDATION_AND_MATH`; a module about frames or time can state
`REFERENCE_FRAMES_AND_TIME` in its catalog record.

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
as the modules above do, declare `"pluginFamily": "foundation"`, and expect to migrate to the family ABI
when it is ratified.
