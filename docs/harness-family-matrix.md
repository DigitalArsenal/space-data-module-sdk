# Harness family matrix

The Space Data Module SDK exposes one *harness family* per kind of scenario
behavior. A harness family is a uniform WASM ABI: a named export set, a
generated wire layout, declared units and frames, named error codes, and a
conformance kit that proves an implementation satisfies it. A third party
implements the exports, compiles to WebAssembly, and the module is loadable by
any consumer of that family — with no modification to the consuming engine.

A family port that cannot absorb a legitimate module without an engine edit is
itself the defect.

## The uniform spine

Every family is specified and documented against the same spine, in the same
order. The propagator family is the reference implementation of the spine; read
[Propagator](families/propagator.html) first, whichever family you are building for.

| Section | What it fixes |
| --- | --- |
| Doctrine | Why this family exists and what it is explicitly not |
| Capability | What a module of this family is allowed to compute and to touch |
| Import / export set | The exact symbols the guest must export and may import |
| Wire layout | Byte-exact structs, generated from a single `.fbs` source |
| Units and frames | The unit of every field and the reference frame of every vector |
| Sentinels | The reserved values that mean "absent", "unknown", "refused" |
| Identity | How an entity is addressed across calls |
| Threading | The threading model and the shard-write discipline |
| Error codes | The named negative codes; never a generic `-1` |
| Lifetime | Init, reuse, and a real idempotent teardown |
| Parity envelope | What must be byte-identical across browser, WasmEdge and Docker WasmEdge |
| Consumer seam | How a consuming surface takes the module as a pluggable port |
| Guest C++ example | A compilable starting point |

## How a family is built

1. A single `.fbs` schema is the source of the wire layout. Nothing is
   hand-written twice.
2. A generator emits the ABI header (and the JS/TS bindings) from that schema,
   and a drift gate byte-diffs the generated output against what is committed.
   A schema edit that is not regenerated fails the gate.
3. Modules are compiled `wasm32-wasip1-threads`. This is isomorphic by
   construction: the same artifact runs in the browser, under WasmEdge, and
   under Docker WasmEdge.
4. Data in and out of a module is Space Data Standards records, never a bespoke
   JSON shape.
5. A conformance kit and a reference module ship with the family. The kit
   carries its own negative control, so a kit that cannot catch a planted defect
   fails itself.
6. The artifact is protected, signed, published and listed. See the integrator
   path below.
7. Exactly one generic consumer port exists per family.

## Status vocabulary

Status on this site is literal. It rates the family's contract, not whether
modules of that kind exist. Modules ship today under families whose contract is
still Planned, and each family page lists them.

| Status | Meaning |
| --- | --- |
| Shipped | The contract is fixed, and a template or reference module follows it. Build against it. |
| Experimental | Real code exists and the shape is taking form, but it is not frozen. Do not ship a commercial module against it. |
| Designed | An ABI has been drafted against a real consumer. No generated header, conformance kit or reference module has landed. |
| Planned | The family is in the taxonomy and its own ABI has not been ratified. Modules use the generic invoke envelope. |

- **Shipped:** propagator and estimation, each with a ratified `.fbs` source, a
  generated header behind a drift gate, a conformance kit and a reference module;
  data source and data proxy, each with a written contract, a template and
  modules in service, but no conformance kit.
- **Experimental:** maneuver, dynamics, RF decoder, analytics, flow and renderer.
  Each page says what exists and what is still missing. Analytics is here for one
  sub-harness, [event location](events-abi.html).
- **Designed:** RF, obstruction and conjunction.
- **Planned:** the other 22.

Where a family page says a thing does not exist, that is a checked statement
about the tree on the day it was written, not a placeholder.

A capability that fits inside a family arrives as a sub-harness with its own
contract document. It does not become a family of its own.

## The taxonomy: thirty-five families in seven groups

The first list, of nineteen families, was ratified in August 2026. By December the
network had more than 380 modules, and a third of them declared `analysis` because
nothing closer existed. The owner widened the taxonomy to thirty-five families on
2026-12-30 (stack #4503). It replaces the August list; no family was dropped.

| Group | Families |
| --- | --- |
| Motion, dynamics and control | [Propagator](families/propagator.html), [Dynamics](families/dynamics.html), [Maneuver](families/maneuver.html), [Propulsion](families/propulsion.html), [Attitude](families/attitude.html), [GNC](families/gnc.html), [Resources](families/resources.html) |
| RF, sensing, signatures and environment | [RF](families/rf.html), [RF decoder](families/rf-decoder.html), [Electronic warfare](families/ew.html), [Sensor](families/sensor.html), [Signature](families/signature.html), [Environment](families/environment.html), [Obstruction](families/obstruction.html) |
| Event physics and safety | [Breakup](families/breakup.html), [Reentry](families/reentry.html), [Conjunction](families/conjunction.html), [Effects](families/effects.html) |
| Estimation, analytics and catalog | [Estimation](families/estimation.html), [Analytics](families/analytics.html), [Catalog](families/catalog.html) |
| Data ingest, codecs and delivery | [Data source](families/data-source.html), [Data proxy](families/data-proxy.html), [Parser](families/parser.html), [Validator](families/validator.html), [Exporter](families/exporter.html) |
| Orchestration, scheduling and behavior | [Scheduler](families/scheduler.html), [Behavior](families/behavior.html), [Scenario](families/scenario.html), [Flow](families/flow.html) |
| Rendering, foundation and node infrastructure | [Renderer](families/renderer.html), [Foundation](families/foundation.html), [Storage](families/storage.html), [Licensing](families/licensing.html), [Infrastructure](families/infrastructure.html) |

The registry behind this table, the site and the graph command is
`src/manifest/families.js`, exported as `HARNESS_FAMILIES`.

## Vehicle domains are not a harness family

Space, air, ground and naval vehicles do not each get a harness. The vehicle
domain is a declaration in the module manifest — state space, frames, and
degrees of freedom — consumed by whichever family the module implements. A
ground-vehicle propagator and a spacecraft propagator implement the same
propagator export set and differ in the manifest.

## Which name goes in a manifest

Four vocabularies describe what kind of module a module is. They answer different
questions.

- **`pluginFamily`** is what an author writes in `plugin-manifest.json`: the
  lower-case name of a `PluginFamily` member in `schemas/PluginManifest.fbs`.
- **A harness family** is a page on this site and, once ratified, an ABI. Every
  `PluginFamily` member belongs to exactly one. A page can own several members,
  and [Effects](families/effects.html) owns none yet.
- **The `$CCT` capability class** is the category of the Space Data Standards
  catalog record. It is the authoritative one for listing and search.
- **The `$PLG` plugin category** is the older category on the published module
  record. It is deprecated in favor of the capability class, and has fewer values,
  so several families share one.

### Coverage

Every member, the page that documents it, and the values it takes on the wire.
The enum is append-only: a member never changes its number.

| No. | `PluginFamily` | Page | `$CCT` capability class | Legacy `$PLG` category |
| --- | --- | --- | --- | --- |
| 0 | `SENSOR` | [Sensor](families/sensor.html) | `SENSORS_AND_COVERAGE` | `Sensor` |
| 1 | `PROPAGATOR` | [Propagator](families/propagator.html) | `PROPAGATION` | `Propagator` |
| 2 | `RENDERER` | [Renderer](families/renderer.html) | `VISUALIZATION_AND_RENDERING` | `Renderer` |
| 3 | `ANALYSIS` | [Analytics](families/analytics.html) | `MISSION_DESIGN_AND_ANALYSIS` | `Analysis` |
| 4 | `DATA_SOURCE` | [Data source](families/data-source.html) | `DATA_SOURCES_AND_INGEST` | `DataSource` |
| 5 | `COMMS` | [RF](families/rf.html) | `RF_AND_COMMUNICATIONS` | `Comms` |
| 6 | `SHADER` | [Renderer](families/renderer.html) | `VISUALIZATION_AND_RENDERING` | `Shader` |
| 7 | `SDF` | [Renderer](families/renderer.html) | `VISUALIZATION_AND_RENDERING` | `Analysis` |
| 8 | `INFRASTRUCTURE` | [Infrastructure](families/infrastructure.html) | `NODE_INFRASTRUCTURE` | `Infrastructure` |
| 9 | `FLOW` | [Flow](families/flow.html) | `FLOW_AND_COMPOSITION` | `Flow` |
| 10 | `BRIDGE` | [Infrastructure](families/infrastructure.html) | `NODE_INFRASTRUCTURE` | `Infrastructure` |
| 11 | `MANEUVER` | [Maneuver](families/maneuver.html) | `MANEUVER_PLANNING` | `Maneuver` |
| 12 | `ORBIT_DETERMINATION` | [Estimation](families/estimation.html) | `ORBIT_DETERMINATION` | `Analysis` |
| 13 | `FOUNDATION` | [Foundation](families/foundation.html) | `FOUNDATION_AND_MATH` | `Foundation` |
| 14 | `PARSER` | [Parser](families/parser.html) | `DATA_SOURCES_AND_INGEST` | `Parser` |
| 15 | `VALIDATOR` | [Validator](families/validator.html) | `DATA_VALIDATION_AND_QUALITY` | `Validator` |
| 16 | `EXPORTER` | [Exporter](families/exporter.html) | `DATA_SOURCES_AND_INGEST` | `Exporter` |
| 17 | `PUBLISHER` | [Infrastructure](families/infrastructure.html) | `NODE_INFRASTRUCTURE` | `Publisher` |
| 18 | `BASILISK` | [Dynamics](families/dynamics.html) | `PROPAGATION` | `Basilisk` |
| 19 | `DATA_PROXY` | [Data proxy](families/data-proxy.html) | `DATA_SOURCES_AND_INGEST` | `DataProxy` |
| 20 | `RF_DECODER` | [RF decoder](families/rf-decoder.html) | `RF_AND_COMMUNICATIONS` | `Comms` |
| 21 | `DYNAMICS` | [Dynamics](families/dynamics.html) | `PROPAGATION` | `Propagator` |
| 22 | `PROPULSION` | [Propulsion](families/propulsion.html) | `MANEUVER_PLANNING` | `Maneuver` |
| 23 | `ATTITUDE` | [Attitude](families/attitude.html) | `ATTITUDE_AND_POINTING` | `Analysis` |
| 24 | `GNC` | [GNC](families/gnc.html) | `ATTITUDE_AND_POINTING` | `Analysis` |
| 25 | `RESOURCES` | [Resources](families/resources.html) | `MISSION_DESIGN_AND_ANALYSIS` | `Analysis` |
| 26 | `ENVIRONMENT` | [Environment](families/environment.html) | `SPACE_ENVIRONMENT` | `Physics` |
| 27 | `SIGNATURE` | [Signature](families/signature.html) | `SENSORS_AND_COVERAGE` | `Sensor` |
| 28 | `OBSTRUCTION` | [Obstruction](families/obstruction.html) | `SENSORS_AND_COVERAGE` | `Sensor` |
| 29 | `BREAKUP` | [Breakup](families/breakup.html) | `REENTRY_AND_BREAKUP` | `Analysis` |
| 30 | `REENTRY` | [Reentry](families/reentry.html) | `REENTRY_AND_BREAKUP` | `Analysis` |
| 31 | `CONJUNCTION` | [Conjunction](families/conjunction.html) | `CONJUNCTION_ASSESSMENT` | `Analysis` |
| 32 | `EW` | [Electronic warfare](families/ew.html) | `ELECTRONIC_WARFARE` | `EW` |
| 33 | `SCHEDULER` | [Scheduler](families/scheduler.html) | `MISSION_DESIGN_AND_ANALYSIS` | `Analysis` |
| 34 | `BEHAVIOR` | [Behavior](families/behavior.html) | `MISSION_DESIGN_AND_ANALYSIS` | `Analysis` |
| 35 | `SCENARIO` | [Scenario](families/scenario.html) | `MISSION_DESIGN_AND_ANALYSIS` | `Analysis` |
| 36 | `STORAGE` | [Storage](families/storage.html) | `DATA_STORAGE_AND_QUERY` | `Infrastructure` |
| 37 | `LICENSING` | [Licensing](families/licensing.html) | `COMMERCE_AND_LICENSING` | `Licensing` |
| 38 | `CATALOG` | [Catalog](families/catalog.html) | `CATALOG_AND_IDENTITY` | `Analysis` |

The table gives the default class of each member. A few classes have no member of
their own and are reached through a page: `TRACKING_AND_OBSERVATION` through
[Estimation](families/estimation.html), `REFERENCE_FRAMES_AND_TIME` through
[Foundation](families/foundation.html), `GROUND_SEGMENT_AND_HARDWARE` through
[Scheduler](families/scheduler.html) and `SECURITY_AND_IDENTITY` through
[Licensing](families/licensing.html). A module about one of those states the class
in its catalog record.

Two things to know when reading older artifacts:

- **`BASILISK` is deprecated.** It names a vendor's library. Use `dynamics`. The
  number stays so that published manifests still decode.
- **The `$PLG` record inside an artifact is coarser than this table.** It carries
  an older `PLUGIN_TYPE` field, in which many families that predate December 2026,
  maneuver, foundation, parser and flow among them, are written as `Analysis`, and
  `DATA_PROXY` as `DataSource`. Those bytes are signed and have not changed. Read
  the family from `plugin-manifest.json`.

An unknown name is refused with `UnknownPluginFamilyError`. It is never turned
into `analysis`.

## Find a module before writing one

`space-data-module graph` reads the manifests in one or more module repositories
and answers which module produces a record, what can read it, and which chain leads
from one record to another. It works offline.

```sh
npx space-data-module graph search "solar array" --root ./modules
npx space-data-module graph path OMM.fbs CDM.fbs --root ./modules
npx space-data-module graph coverage --root ./modules
```

`coverage` fails when a module declares a family that has no page here, so a
repository can keep its modules inside this taxonomy. See
[Capability graph](capability-graph.html).

## Internal plumbing is never a public contract

Two boundaries are permanent rulings, not maturity gaps:

- **JavaScript registries are internal engine plumbing.** They are how a
  consuming engine dispatches to compiled modules. They are never offered as a
  public extension point. Harness contracts are WASM ABIs only.
- **Scalar kernel-op ABIs behind closed modules are internal.** In particular
  the closed scalar `rf_*` kernel ABI is never the public RF contract. The
  public RF surface is the `.fbs`-defined harness ABI plus the record types
  a module consumes and emits.

## The integrator path

1. [BYO-wasm quickstart](byo-wasm-quickstart.html) — multi-translation-unit C++
   against the pinned `wasm32-wasip1-threads` toolchain, to a loadable artifact.
2. [Conformance kit](conformance.html) and the
   [tri-runtime parity gate](tri-runtime-parity-gate.html) — prove the ABI, then
   prove byte-identical behavior in every lane.
3. [Protect and sign](protect-and-sign.html) — encrypt the payload where the
   module is closed, attach the manifest, sign the artifact.
4. [Publication and listing](publication-submission.html) — the publication
   record layout, delivery, and the current state of self-serve listing.

An LLM building a module against this SDK should start at
[llms.txt](llms.txt).
