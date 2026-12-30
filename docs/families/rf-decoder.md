# RF decoder

**Status: EXPERIMENTAL.** The family has a manifest member, a template, a
compile path and an end-to-end test that runs a scaffolded module in a headless
browser and in WasmEdge. It has no conformance kit, and no published first-party
module declares it yet.

## Scope

Turn a captured signal or a demodulated frame into records. An RF decoder reads
IQ capture metadata or transfer frames and returns radio observations, decoded
frames and protocol descriptions. It asks the host for nothing: no network, no
files, no clock.

Computing a link belongs to [RF](rf.html). Finding or classifying an emitter
belongs to [electronic warfare](ew.html). Reading a file format that is not a
radio signal belongs to a [parser](parser.html).

## What exists today

`templates/rf-decoder-module` in this SDK. The whole loop runs without a prompt,
for a person or a coding agent:

```sh
# Non-interactive loop for humans and autonomous coding agents
npx space-data-module init --family rf-decoder --name my-decoder --out ./my-decoder --json
cd ./my-decoder
npm install

# Compile to one wasm32-wasip1-threads artifact (dist/isomorphic/module.wasm)
node build.mjs --unsigned
npx space-data-module check --manifest plugin-manifest.json --wasm dist/isomorphic/module.wasm --json
npx space-data-module sign --wasm dist/isomorphic/module.wasm --key <keypair.json> --out dist/isomorphic/module.wasm

# Verify byte-identical FlatBuffer output across headless browser and native WasmEdge
npm test
npx space-data-module verify --wasm dist/isomorphic/module.wasm --key <keypair.json> --require-signature
```

The scaffold declares `"pluginFamily": "rf_decoder"`, `"capabilities": []` and
the `wasi-sequential` thread model, and has two working methods:

| Method | Records in | Records out | What it computes |
| --- | --- | --- | --- |
| `measure_rf_observation` | `$IQC` | `$RFO` | Frequency shift against nominal and first-order range rate from an IQ capture |
| `decode_transfer_frame` | `$TMF` | `$TMF`, `$XTC` | A CCSDS 132.0-B-2 telemetry frame: header fields, control field, CRC check, protocol description |

Its test, `tests/e2e_sigmf_fixture.mjs`, runs a CC0-1.0 SigMF and CCSDS fixture and
compares the output bytes between a headless browser and WasmEdge.

## Declaring it

Declare `"pluginFamily": "rf_decoder"`. The compliance check accepts any
capability this SDK knows, so an empty `capabilities` list is a rule of the
template, not one the SDK enforces yet.

## What remains before Shipped

- The empty capability list and the record types enforced by SDK compliance, as
  the [data proxy](../data-proxy.html) contract is.
- Named refusals for a frame that fails its check, is truncated, or belongs to
  another protocol.
- A conformance kit with its own negative control. The template serves as the
  reference module.
- A stated parity envelope for the floating-point outputs.
