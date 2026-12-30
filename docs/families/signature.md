# Signature

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

Observable signature models: radar cross section, optical brightness and phase behavior, and thermal emission, as functions of aspect angle, illumination geometry and wavelength or frequency. The sensor family consumes what this family produces.

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/eoir-radiometry` | Optical and thermal signatures of spacecraft, planets and the Moon; brightness as an observer sees it; shape and spin from a light curve | `$SNR`, `$OEM` to `$EOO` |
| `analysis/radar-performance`, method `evaluate_target_rcs` | Radar cross section by aspect and wavelength, for simple shapes and sets of scatterers | `$PCE` to `$PCE` |
| `analysis/launch-plume-visibility` | Who can see the sunlit exhaust of a launch at twilight | `$LAM`, `$ROC` to `$LAM`, `$CVG` |
| `analysis/simulated-imagery` | The picture an optical camera or a radar would take of a place | `$DTT`, `$GJN`, `$SNR` to `$EOO`, `$SAR` |

They were built before `"pluginFamily": "signature"` existed (SDK 0.30.0) and declare
`analysis` until their repository releases them again.

(In the SDK's own code, "signature" almost always means the cryptographic signing
of an artifact, which is unrelated to this family.)

The natural dependency chain is attitude to signature to sensor: aspect angle requires orientation, and detection requires signature. Ratifying signature before attitude would produce a contract that cannot state its own inputs.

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
as the modules above do, declare `"pluginFamily": "signature"`, and expect to migrate to the family ABI
when it is ratified.
