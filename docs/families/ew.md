# Electronic warfare

**Status: PLANNED.** This family is an entry in the owner-ratified harness-family
taxonomy. Its own ABI has not been ratified: there is no `.fbs` source, generated
header or conformance kit for it. Modules that do this work ship today through
the generic invoke envelope, and this page lists them. It states scope and
status; it is not a contract.

## Scope

Radio energy used against a system, and how that is noticed: interference,
jamming, spoofing and countermeasures, and locating or classifying the emitter
behind them. A module of this family computes and reports. It does not transmit
and it does not control equipment.

The ordinary link budget belongs to [RF](rf.html). Decoding a cooperative signal
belongs to an [RF decoder](rf-decoder.html).

## What exists today

Modules in the first-party `space-data-network-modules` repository:

| Module | What it computes | Records in and out |
| --- | --- | --- |
| `analysis/ew-iq-scanning` | A waterfall, pulse descriptions and emitter tracks from an IQ capture | `$IQC`, `$RFO` to `$RFO`, `$TRK` |
| `analysis/emitter-geolocation` | Where a ground emitter is, from arrival times, angles and several platforms, with the accuracy grid | `$RFO`, `$DOA`, `$OEM`, `$SIT` to `$GEL` |
| `analysis/network-resilience` | Ground-network custody, jammer overlap and the outages a lost station causes | `$SCR`, `$SIT`, `$ACW` to `$ACW` |
| `analysis/directed-energy` | Beam propagation through the atmosphere over a set of ephemerides | `$SCR`, `$SIT` to `$ACW` |
| `analysis/ground-ops-forecast`, method `detect_link_interference_jamming` | Interference seen in a station's own link measurements | `$RFO`, `$SIT`, `$SNR` to `$ACI` |

## Declaring it

Declare `"pluginFamily": "ew"` (SDK 0.30.0 or later). The modules above were
built before the member existed and declare `analysis` until their repository
releases them again.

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
as the modules above do, declare `"pluginFamily": "ew"`, and expect to migrate to the family ABI
when it is ratified.
