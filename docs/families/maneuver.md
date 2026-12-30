# Maneuver

**Status: EXPERIMENTAL.** Maneuver modules ship, the reference planner speaks one
typed record, `$MPL`, in and out, and a consumer-side seam is frozen. The invoke
surface is still not a ratified family ABI: there is no family header and no
conformance kit. Do not ship a commercial module against this family yet.
Everything below describes what exists, and names precisely what does not.

## Doctrine

A maneuver module answers one question: given a chaser state, an optional target
state, and a maneuver intent, what burns achieve it and what does the resulting
trajectory look like? It computes; it does not render, and it does not decide
when a burn happens — that belongs to the scheduler and behavior families.

The family's defining discipline is that a computed maneuver is answered by the
module or not at all. The consuming seam never falls back to arithmetic in
JavaScript when the module declines; it returns an empty plan and a diagnostic.
This is what makes a third-party maneuver module a real substitution rather than
a decoration on a built-in solver.

## Capability

A maneuver module may read the states it is given, compute impulsive or finite
burns, and return a plan. It may not mutate scene state, may not fetch data, and
may not schedule itself.

The conformance model pinned by the shipped seam is deliberately narrow:
two-body point-mass Earth with impulsive burns, `mu = 3.986004418e14 m^3 s^-2`
and `Re = 6378137 m`. A module offering higher fidelity is welcome, but it must
answer these vectors within the seam's tolerance to be a drop-in.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out | Declares |
| --- | --- | --- | --- |
| `analysis/maneuver` | The planner this page describes: transfers, Lambert, phasing, relative motion, rendezvous, collision avoidance, propellant, and the life a burn costs | `$MPL` to `$MPL`; `$MLC` | `maneuver` |
| `analysis/targeting` | Burns solved to meet a target, and single-impulse transfers | `$OMM`, `$SLP` to `$MNV`, `$OEM` | `maneuver` |
| `maneuver/star-search` | Multi-leg trajectory search | `$OEM`, `$SLP` to `$PSS` | `maneuver` |
| `analysis/lambert-izzo` | Izzo's Lambert solver, and grids of it | `$LMS` to `$LMO` | `analysis` |
| `analysis/mission-maneuvers` | Station keeping, momentum unloading, B-plane targeting, deep-space legs, disposal | `$OPM` to `$MNV`, `$OEM` | `analysis` |
| `analysis/optimal-control` | Trajectories by optimal control | `$PCE` to `$MNV`, `$OEM` | `analysis` |
| `analysis/rpo-control` | Guidance for proximity operations, on the maneuver work record | `$MVW` to `$MVW` | `analysis` |

A new module of this kind declares `"pluginFamily": "maneuver"`.

## Import and export set

**Not frozen.** The planner has no family-specific exports. It uses the SDK's
generic invoke envelope, with typed ports:

| Method | Input ports | Output port |
| --- | --- | --- |
| `plan` | `$MPL` with `PROBLEM` and the matching part of `REQUEST` filled in | The same `$MPL`, answered |
| `life_cost` | `$MLC`, the answered `$MPL`, and optional `$REM` and `$PPS` | `$MLC` |
| `decay_inputs` | `$MLC`, `$MPL`, `$OMM` | `$MPL`, `$OMM` |

Earlier releases took a JSON command envelope on a port that accepted any
FlatBuffer. Both are gone.

There is no `orbpro_maneuver_abi.h`. The freeze of this surface is open work
under the graph task `harness-w2-maneuver-invoke-freeze`.

## Wire layout

**Typed, but not a generated family ABI.** The records are canonical Space Data
Standards FlatBuffers:

- `$MPL`, the maneuver plan: the problem, the request, the status, the burns, the
  arcs, the totals, the options weighed and the sampled trajectory.
- `$MNV`, one maneuver as an event.
- `$MVW`, the working record of closed-loop guidance.

What is missing is what the propagator family has: a layout with size and offset
locks for bulk calls, and the drift gate behind it.

## Units and frames

On the wire, the units of `$MPL`: kilometres, kilometres per second, seconds,
degrees. At the frozen consumer seam, SI: metres, metres per second, seconds,
radians. The planner computes in SI and converts once, at its boundary.

Frames must be named explicitly on every delta-v. In `$MPL` a burn states its
`AXES` (`RIC`, `VNC`, `Inertial`); `Unspecified` means not stated, and is not a
default to fall back on.

### The canonical RIC triad

    R = unit(r)      C = unit(r x v)      I = C x R

Built from the **inertial** state — never an Earth-fixed one — with components
ordered `[radial, in-track, cross-track]`, SI metres per second, signed.

This is the ONE convention the family names. It is what
`space-data-network-modules/analysis/maneuver/src/cpp/src/rendezvous.cpp`
implements (`lvlhBasis()`) and what the engine's
`OrbPro/packages/engine/Source/DataSources/ManeuverFrames.js` calls
`ManeuverFrame.RIC`; those two already agreed, and this page is where the
agreement is written down. A consuming seam MUST NOT infer the triad from a
key spelling, and a producing module MUST NOT rely on a consumer's alias
tolerance: alias key sets that exist on the consumer side are legacy
tolerance, never a producer contract.

Lambert-family operations are the one place a different frame is correct: their
velocities are stated in the same inertial frame as the `r1` / `r2` they were
given, so they state inertial axes rather than `RIC`. Stated, not assumed — that
distinction is the whole point.

The reference module also exposes the rotation itself, so a consumer never has
to re-derive a triad: an `$MPL` whose `PROBLEM` is `DeltaVTransform` returns the
delta-v rotated between RIC and inertial axes. A purely radial state has no orbit
normal and therefore no RIC frame, and is refused.

Historically this was the family's worst defect: no frame was declared and none
was applied — r/t/n components were written onto x/y/z raw while three distinct
RTN triads were live across the stack (D1 in
`graph/findings/official-harness-shapes.md`).

## Sentinels

In `$MPL`, `STATUS` says what happened: `Solved`, or one of `NoSolution`,
`Infeasible`, `SingularGeometry`, `InvalidRequest` and `Failed`. A total of 0 for
propellant means not computed.

At the consumer seam an unanswerable card returns an empty plan plus a diagnostic — never a zero
burn, and never a silently substituted approximation. A zero-length plan is a
refusal, not a no-op maneuver.

## Identity

States are passed by value into the call. There is no persistent entity handle
in this family today. An `$MPL` carries an `ID`, the object, and the target
object for relative problems; at the consumer seam a plan is addressed by the
card kind and the seed it was produced from.

## Threading

`wasm32-wasip1-threads`, as for every family. The shipped planner declares the
`wasi-sequential` thread model, because one call solves one request, and runtime
targets browser, wasi and wasmedge. No batch or shard-write discipline
is defined for this family yet, because no batch call exists.

## Error codes

**Not frozen.** A refusal carries `STATUS`, a stable text `ERROR_CODE` such as
`invalid-parameter` or `no-solution`, and a message. The set of codes is the
planner's own and is not ratified for the family. Do not depend on the numeric
status of the call.

## Lifetime

Command-surface modules are instantiated, invoked, and torn down by the host.
Nothing in this family holds cross-call state today.

## Parity envelope

The module builds for browser, wasi and wasmedge targets and is exercised by the
project's own tests, but this family has no ratified parity envelope statement
of its own. Run the generic
[tri-runtime parity gate](../tri-runtime-parity-gate.html) against any candidate.

## Consumer seam

The consumer-side seam **is** frozen, and it is the most useful part of this
family today. A solver is a pluggable port with two methods:

```ts
plan(cardKind, seed, chaserState, targetState?): Node[]
reconcile(plan, simT): { liveElements, firedJobs }
```

Card kinds: `pro`, `radial`, `normal`, `cislunar`, `custom`, `hohmann`,
`hohplane`, `biel`, `lambert`, `phasing`, `rendezvous`.

The computed cards — `hohmann`, `hohplane`, `biel`, `phasing`, `lambert` — are
answered by the module or not at all. The node-seed cards — `pro`, `radial`,
`normal`, `custom` — have no module operation and are seeded directly.

## Guest C++ example

There is no reference maneuver module in this SDK to derive a canonical example
from, and publishing an invented one against an unfrozen surface would be worse
than publishing none. Build against the
[propagator guest example](propagator.html) for the module skeleton, threading
model and teardown discipline, and read and write `$MPL` on the ports until the
invoke freeze lands.

## Known defects and gaps, stated plainly

The three defects that held this surface unfrozen are **closed** as of
`maneuver-planner` 0.5.0 (`gmat-01-defect-burn-down`). Each is recorded here
with what closed it and what proves it, because "we fixed it" without an
assertion is how they came back the first time:

- ~~A dead error path that cannot be reached.~~ **Closed.** Every refusal is a
  structured result carrying an `errorCode` and a message; `tests/error_path.test.mjs`
  drives malformed, hostile and impossible inputs and distinguishes "returned a
  refusal" from "trapped" — a helper that throws on a non-zero status cannot
  tell those apart, which is why that file invokes raw bytes.
- ~~Delta-v scalars that lose their sign.~~ **Closed.** Single-axis scalars are
  signed and equal the in-track component of their RIC array. `totalDeltaV`
  stays a magnitude because it is the propellant budget, and
  `combinedManeuver`'s `dv2` stays a magnitude because it is the norm of a
  two-component burn. The negative control is a GEO-to-LEO descent whose burns
  both brake; under 0.4.0 it was numerically indistinguishable from the
  ascent.
- ~~Lambert solutions that report a converged flag which is not true.~~
  **Closed.** `converged` is a measured residual against a stated budget, not a
  literal; the root is bracketed and found by Newton safeguarded with
  bisection, so "no solution" is a reportable answer. A 72-geometry LEO sweep
  re-propagates every claimed departure velocity and measures the arrival miss,
  on browser and WasmEdge alike.

Two gaps named here before have closed since:

- ~~No independent-solver cross-check runs.~~ **Closed, with a limit.**
  `analysis/lambert-izzo` now answers, and
  `analysis/maneuver/tests/lambert_izzo_crosscheck.test.mjs` compares the two on
  browser and WasmEdge. The planner has since taken over that package's solver
  kernel, so the comparison proves that both public surfaces give the same
  trajectory. It is not a second, independent solver.
- ~~The delta-v travels as a JSON envelope.~~ **Closed.** `$MPL` and `$MVW` are
  published standards, and the planner speaks `$MPL`.

## What remains before Shipped

- The consumer seam published as a contract.
- The invoke freeze: a family schema, a generated header and its drift gate
  (`harness-w2-maneuver-invoke-freeze`).
- A conformance kit with its own negative control, and a Lambert reference that
  shares no code with the planner.
- A stated parity envelope for the family.
