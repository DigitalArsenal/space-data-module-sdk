# Conjunction

**Status: DESIGNED as a harness family.** This one needs an explicit caveat,
because the plain word "designed" would mislead you: a mature, externally
validated conjunction-assessment module ships today and is in production. What
does not exist is a *harness* — a ratified family ABI that a third party
implements so their screening engine drops into a consumer's conjunction port.

Read that distinction carefully before choosing your path.

## Doctrine

A conjunction module screens a catalog for close approaches, refines the time of
closest approach, and computes collision probability. As a harness family, it
would let a vendor substitute their own screening and probability engine behind
a uniform port. As a shipped application module, it already does the work
through the generic invoke surface.

The manifest vocabulary has a member for this family, `CONJUNCTION = 31`, from SDK
0.30.0. The shipped modules were built before it existed and declare `analysis`
until their repository releases them again. The family was never brought into the
harness-shapes ratification program, which is why its harness status is Designed
while its capability is real.

## Capability

Screen a catalog, prefilter, refine time of closest approach, compute
probability of collision, and emit conjunction records. In the shipped module
this includes a spatial candidate search, which can use a GPU and gives the same
answer without one, a refinement stage, and Conjunction Data Message output.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/conjunction-assessment` | Close approaches for a pair or a whole catalog, collision probability, and Conjunction Data Messages read and written | `$CQR`, `$OMM`, `$OEM`, `$ERM` to `$CQR`, `$CDM`, `$CSM` |
| `analysis/launch-cola` | Launch windows screened against the catalog, with weather rules | `$CQR`, `$SIT`, `$WXF` to `$CQR`, `$ACW`, `$CDM` |
| `analysis/laser-clearinghouse` | When a laser must not fire because a satellite is in the way | `$SIT`, `$OEM`, `$OMM` to `$ACW` |
| `analysis/private-screening` | Decoy orbits that hide a real one during screening, and how well they do | `$LFV`, `$OEM` to `$LFV` |
| `analysis/gp-error-model`, `analysis/covariance` | How wrong an element set is likely to be, and a combined covariance for one object | `$OMM`, `$OEM` to `$ERM`; `$SBC` to `$OCM` |

## Import and export set

**Not specified as a harness ABI.** The shipped assessment module declares the
`direct` and `command` invoke surfaces with typed methods for one pair, a whole
catalog and a resident index, and runtime targets browser and wasmedge. There is
no `orbpro_conjunction_abi.h`.

## Wire layout

**The records are canonical, but they are not a ratified family ABI.** The
shipped module takes and returns Space Data Standards records:

| Record | Contents |
| --- | --- |
| `$CQR` | The conjunction request and its answer: object sources, screening controls and volumes, pair and catalog requests, probability inputs and results, encounter-plane geometry, events, and screening statistics |
| `$CDM` | The Conjunction Data Message |
| `$CSM` | The short summary of a pair's closest approach |
| `$ERM` | An error model that supplies a covariance where the objects bring none |

An event states whether its probability came from covariances or is only
Alfano's maximum for its miss distance, so an upper bound is never read as a
probability.

These records have no size and offset locks for a bulk call and no drift gate as
an ABI.

## Units and frames

Every request must name the frame it is evaluated in. That explicitness is the
right pattern and should survive into any harness freeze. Per-field units are defined
by the `$CQR` schema.

## Sentinels

Not specified for the family. In `$CQR`, the origin of a covariance and the basis
of a hard-body radius are stated values rather than implied ones. That is the
convention worth keeping.

## Identity

Objects are addressed by their catalog identity, and a conjunction event is
identified by the object pair plus the time of closest approach.

## Threading

Threaded. The screening path is thread-parallel, and the module's own test suite
runs it in a browser and in WasmEdge.

## Error codes

Not specified as a named harness code set.

## Lifetime

Command-surface lifetime: instantiate, invoke, tear down.

## Parity envelope

The module has its own cross-runtime harness tests, including a standalone
WasmEdge run. It has no ratified family parity envelope. Use the generic
[parity gate](../tri-runtime-parity-gate.html).

## Consumer seam

The seam that already works is the trajectory. Element sets fly on the module's
own SGP4; an object flown by any other propagator comes in as its ephemeris
(`$OEM`, `$OCM`) or as polynomials, so a vendor's propagator can be used without
a change to the module. There is no generic conjunction port on the consumer side
yet.

## Guest C++ example

None published as a family example. The shipped module is an application module,
not a reference harness implementation, and presenting it as one would imply an
ABI that has not been frozen.

## What to do today

If you have a screening or probability engine you want to run on the Space Data
Network: build a records-in, records-out module through the
[BYO-wasm quickstart](../byo-wasm-quickstart.html), declare
`"pluginFamily": "conjunction"`, consume element sets and ephemerides, and emit
`$CDM`. That works now. The harness
freeze is what will later let your engine be substituted behind a consumer's
conjunction port without the consumer knowing.
