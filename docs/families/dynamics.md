# Dynamics

**Status: EXPERIMENTAL.** Vehicle-dynamics modules ship and share one wire: a
method that lists the vehicles, and a method that steps one of them. That shape
is not yet a ratified family ABI. This family replaces the `basilisk` family
name, which named a vendor's library rather than a kind of module.

## Scope

A vehicle as a body with parts. A [propagator](propagator.html) moves a point or
a rigid body along an orbit; a dynamics module also owns the stages, wheels,
struts, control surfaces, tanks and contacts that make a launcher, a rover, an
aircraft or a docking pair move the way it does.

| Belongs here | Belongs elsewhere |
| --- | --- |
| Launch ascent, aircraft, ground vehicles, ships, rovers, rotorcraft, piloted spacecraft | Orbit propagation: [propagator](propagator.html) |
| Contact between bodies: docking, landing gear, soil | Choosing the burn: [maneuver](maneuver.html) |
| Rigid-body motion with moving parts | Orientation alone: [attitude](attitude.html); the control loop: [gnc](gnc.html) |

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `dynamics/launch-ascent` | Multi-stage launch in six degrees of freedom on JSBSim 1.3.3, compiled unchanged: engines, gimbal, staging, pad clamps | `$PVS` to `$PVS`; vehicles as `$PVD` |
| `dynamics/planetary-rover` | Rovers and ground vehicles on any solid body, with Project Chrono 10 and its soil contact model | `$PVS` to `$PVS`; vehicles as `$PVD` |
| `propagator/flight-dynamics` | Seventeen aircraft on JSBSim 1.3.3, from pilot controls | `$PVS` to `$PVS`; vehicles as `$PVD` |
| `basilisk/piloted-spacecraft` | A spacecraft flown by hand around any body, on Basilisk 2.12.0 | `$PVS` to `$PVS`; vehicles as `$PVD` |
| `basilisk/runtime` | Basilisk's rigid body, reaction wheels and flight software, stepped with checkpoints | `$GNC` and `$ACU` in and out |
| `dynamics/contact-mechanics` | Contact in six degrees of freedom: docking of two spacecraft, latch capture and release | `$DCK` to `$DCK` |
| `analysis/multi-domain-platforms` | Aircraft, air launch, ships and ground vehicles over the Earth | `$OEM`, `$SIT`, `$WXF` to `$OEM` |
| `analysis/planetary-rotorcraft` | Rotorcraft on Titan, Mars and Earth | `$HEL` to `$HEL` |
| `analysis/vehicle-compiler` | An assembly of parts into mass, inertia, stability and a flyable vehicle | `$VAS` to `$PVD` and `$ROC` |

`vehicles` and `step` are the part of the family that already repeats: four
modules, three physics engines, one pair of records. `$PVD` describes a vehicle
and its controls, `$PVS` is its state, and a caller that can fly one can fly the
others.

## Declaring it

Declare `"pluginFamily": "dynamics"` (SDK 0.30.0 or later).

`basilisk` stays in the enum as ordinal 18, because published manifests carry
it, and it resolves to this page. Do not put it in a new manifest: Space Data
Standards forbids the matching `Basilisk` category on new `$PLG` records. The
modules above were built before `dynamics` existed and declare `propagator`,
`analysis` or `basilisk` until their own repository releases them again.

## What remains before Shipped

- The `vehicles` / `step` shape written down as the family contract, with
  required ports, units, frames and refusals, and enforced by SDK compliance.
- A conformance kit with its own negative control, and a reference module.
- A stated parity envelope across browser, WasmEdge and Docker WasmEdge.
- One generic consumer port that takes any module of the family.

Until then, build with the [BYO-wasm quickstart](../byo-wasm-quickstart.html),
use `$PVD` and `$PVS` where a vehicle is stepped by its caller, and expect the
contract to tighten.
