# Effects

**Status: PLANNED.** This family is a ratified entry in the harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract, and it does not imply parity with the Designed
tier.

## Scope

The visual and volumetric consequences of an event-physics family: explosion volumetrics, particle systems, debris rendering, and the timing that ties them to the event that caused them.

## What exists today

Modules in the first-party `space-data-network-modules` repository compute the
quantities an effect is drawn from:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/launch-exhaust-trail` | The trail a launch leaves in the air: its mass, spread, drift and optical depth | `$LAM`, `$WXF` to `$PFT` |
| `analysis/blast-effects` | A detonation's fireball, cloud, pressure and thermal reach | `$BLT`, `$GJN` to `$BLT`, `$DMG` |

Both return records and draw nothing; the consuming engine draws from them. Both
declare `analysis`. This is the one family with no `pluginFamily` member, because
no module of its own kind exists yet: one that writes volumetrics or particles
into a scene. Until then a module that computes declares the family of its
physics, and a module that draws declares `renderer`
([Renderer](renderer.html)).

This is the one family in the taxonomy whose output is explicitly presentational. That makes it a scene-writing family by definition, which means it will need the full shared-memory harness treatment rather than the records-in, records-out shape that suffices for most compute families.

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
as the modules above do, and expect to migrate to the family ABI
when it is ratified.
