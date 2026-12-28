# __MODULE_NAME__

An SDN RF & protocol decoder module (`pluginId` `__PLUGIN_ID__`, package `__PACKAGE_NAME__`),
scaffolded by `space-data-module init --family rf-decoder`.

It compiles to one sandboxed `wasm32-wasip1-threads` binary (`dist/isomorphic/module.wasm`) with
**zero ambient I/O capabilities** (`capabilities: []`), running identically on WasmEdge ground nodes
and in-browser on `spaceaware.io`.

## Canonical SDS FlatBuffer Ports

Zero JSON on module ports, zero repo-local `.fbs` schemas, and zero ambient host calls:

| Method | Input ports | Output ports | What it computes in C++ WASM |
| --- | --- | --- | --- |
| `measure_rf_observation` | `capture` (`IQC.fbs` / `$IQC`), optional `config` (`ModuleConfig.fbs` / `MCFG`) | `observation` (`RFO.fbs` / `$RFO`) | Explicit SigMF Hz → MHz conversion, one-way Doppler `FREQUENCY_SHIFT = FREQUENCY - NOMINAL_FREQUENCY`, first-order `RANGE_RATE = -c * FREQUENCY_SHIFT / NOMINAL_FREQUENCY` (`c = 299792.458 km/s`), receiver `SENALT` m → km, and `UCT` / license propagation |
| `decode_transfer_frame` | `frame` (`TMF.fbs` / `$TMF` raw frame octets in `DATA`), optional `config` (`ModuleConfig.fbs` / `MCFG`) | `frame` (`TMF.fbs` / `$TMF`), `protocol` (`XTC.fbs` / `$XTC`) | CCSDS 132.0-B-2 6-byte primary header unpack (`VERSION`, `SPACECRAFT_ID`, `VIRTUAL_CHANNEL_ID`, `OCF_FLAG`, `MASTER_FRAME_COUNT`, `VIRTUAL_FRAME_COUNT`, `SEC_HDR_FLAG`, `SYNCH_FLAG`, `PACKET_ORDER_FLAG`, `SEGMENT_LENGTH_ID`, `FIRST_HDR_POINTER`), 4-byte `OCF`, Annex B CRC-16-CCITT `FECF` check, and XTCE 1.2 `FixedFrameStream` descriptor (`1ACFFC1D` ASM) |

## Non-Interactive Agent Loop (`init -> compile -> fixture test -> check -> sign -> publish`)

Both human engineers and autonomous coding agents can synthesize, compile, verify, and sign a
protocol decoder completely non-interactively with zero host network or filesystem capabilities:

```sh
# 1. Scaffold a fresh RF/protocol decoder module
npx space-data-module init --family rf-decoder --name __MODULE_NAME__ --out ./__MODULE_NAME__ --json
cd ./__MODULE_NAME__
npm install

# 2. Compile to dist/isomorphic/module.wasm + dist/guest-link/
#    (clang --target=wasm32-wasip1-threads, -fno-exceptions; signed with ML-DSA-65)
SDM_MODULE_SIGNING_KEYPAIR_PATH=<keypair.json> npm run build
# Or build unsigned first, then sign explicitly:
#   node build.mjs --unsigned
#   npx space-data-module sign --wasm dist/isomorphic/module.wasm --key <keypair.json> --out dist/isomorphic/module.wasm

# 3. Validate manifest + embedded $PLG + canonical SDS ports
npx space-data-module check --manifest plugin-manifest.json --wasm dist/isomorphic/module.wasm --json

# 4. Run the SigMF + CCSDS fixture harness across BOTH browser and native WasmEdge
#    (asserts byte-identical FlatBuffer outputs at thread counts 1 and 4)
npm test

# 5. Verify ML-DSA-65 signature before publishing $PLG to an SDN node
npx space-data-module verify --wasm dist/isomorphic/module.wasm --key <keypair.json> --require-signature
```

Until go-live, sign development and testing builds with the SDK's public test keypair
(`test/support/dev-module-signing-keypair.json` in `space-data-module-sdk`, ML-DSA-65 keyId
`sdm-dev-test-pqc-2026`). Set `SDM_PARITY_LANES=browser,wasmedge,docker-wasmedge` when running the
Docker WasmEdge parity lane as well.

## Files

| File | Role |
| --- | --- |
| `plugin-manifest.json` | Canonical manifest (`pluginFamily: "rf_decoder"`, `capabilities: []`, `threadModel: "wasi-sequential"`) |
| `src/__MODULE_NAME_SNAKE__.cpp` | Deterministic C++17 RF Doppler & CCSDS 132.0-B-2 decoder compiled to WASM |
| `build.mjs` | Generates SDS C++ headers from this module's `spacedatastandards.org` pin, compiles `dist/isomorphic/module.wasm` + `dist/guest-link/`, signs, and writes `dist/build-provenance.json` |
| `tests/e2e_sigmf_fixture.mjs` | Browser + native WasmEdge parity & field-accuracy E2E against the SigMF + CCSDS fixtures |
| `tests/fixtures/iss-437m800-pass.sigmf-meta` | CC0-1.0 closed-form ISS 437.800 MHz (`-3.300 kHz` Doppler, `+2.2597 km/s` range rate) SigMF v1.0.0 metadata fixture |

## Extending for Your Spacecraft Protocol

1. Keep `capabilities: []` — decoders are pure transforms over canonical SDS FlatBuffers.
2. Add or refine decoding logic inside `src/__MODULE_NAME_SNAKE__.cpp` (never in JS). Every new
   configuration knob goes in the method's `ConfigKey` table (`ModuleConfig.fbs` / `MCFG`) and its
   manifest `config` port description.
3. Add any additional canonical SDS families to `SDS_FAMILIES` in `build.mjs`, add matching
   `#include "<CODE>_generated.h"` lines in `src/__MODULE_NAME_SNAKE__.cpp`, and declare them in
   `plugin-manifest.json` (`schemasUsed` + port `acceptedTypeSets`).
4. Replace or extend `tests/fixtures/iss-437m800-pass.sigmf-meta` and `tests/e2e_sigmf_fixture.mjs`
   with authoritative test vectors (public-domain/CC0 captures or published CCSDS/mission frames),
   and keep every public capture restricted to lawful amateur/public satellite bands with an
   explicit `LICENSE` field in `$IQC`.
