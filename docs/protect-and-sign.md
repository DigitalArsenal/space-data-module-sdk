# Protect and sign

Once a module passes conformance and the parity gate, it is protected
(optionally encrypted, with its manifest attached), signed, and verified. All
three verbs are implemented today in `space-data-module`.

## Artifact layout

A protected, published artifact is a single file:

```
protected-payload-bytes || REC-flatbuffer-bytes || uint32le(REC length) || "$REC"
```

The trailer is appended after the payload, so a consumer reads the last four
bytes for the `$REC` magic, then the preceding little-endian `uint32` length,
then the record. The record types themselves (`REC`, `MBL`, `PNM`, `ENC`) are
Space Data Standards messages; this SDK consumes the generated classes, it does
not define them. See the
[module publication standard](module-publication-standard.html).

## Protect

`protect` attaches the manifest to the artifact and, when a recipient key is
supplied, encrypts the payload for that recipient.

Encryption is post-quantum hybrid only, scheme
`x25519-mlkem768-hkdf-aes-256-gcm-rec`: X25519 + ML-KEM-768 (FIPS 203)
combined as X-Wing, byte-for-byte what Go 1.26
`crypto/hpke.MLKEM768X25519()` computes, then HKDF-SHA256 and AES-256-GCM. The
recipient public key is 1216 bytes (32-byte X25519 key followed by the
1184-byte ML-KEM-768 key); its private half is a 96-byte seed. The `ENC`
record (SDS `$ENC` 1.0.3) carries `KEY_EXCHANGE` `X25519_MLKEM768`, the 32-byte
X25519 ephemeral key in `EPHEMERAL_PUBLIC_KEY`, the 1088-byte ML-KEM ciphertext
in `KEM_CIPHERTEXT` and the 16-byte GCM tag in `AUTH_TAG`; the encoded record
without its tag is the GCM associated data. A classical X25519-only recipient
key, `ENC` record or `x25519-hkdf-aes-256-gcm-rec` envelope is refused with
`classical_delivery_refused`.

```sh
space-data-module protect \
  --manifest ./manifest.json \
  --wasm ./dist/module.wasm \
  --json
```

```sh
# encrypted for a specific recipient
space-data-module protect \
  --manifest ./manifest.json \
  --wasm ./dist/module.wasm \
  --recipient-public-key <1216-byte hybrid public key, hex> \
  --out ./dist/module.wasm.enc
```

```sh
# single-file bundle
space-data-module protect \
  --manifest ./manifest.json \
  --wasm ./dist/module.wasm \
  --single-file-bundle \
  --out ./dist/module.bundle.wasm
```

| Flag | Required | Meaning |
| --- | --- | --- |
| `--manifest <path>` | yes | Module manifest JSON |
| `--wasm <path>` | yes | The compiled artifact |
| `--recipient-public-key <hex>` | no | Encrypt the payload for this recipient: a 1216-byte X25519+ML-KEM-768 public key |
| `--mnemonic <words>` | no | Key material for the protecting identity |
| `--single-file-bundle` | no | Emit one self-contained bundle artifact |
| `--out <path>` | no | Output path; otherwise reported on stdout |
| `--json` | no | Machine-readable result |

Non-JSON output reports `artifactId`, `signingPublicKeyHex`, `encrypted`,
`wasmBase64Length`, and `protectedArtifactBytes`.

## Sign

```sh
space-data-module sign \
  --wasm ./dist/module.wasm \
  --key ./keys/module-signing-keypair.json \
  --out ./dist/module.signed.wasm
```

| Flag | Required | Meaning |
| --- | --- | --- |
| `--wasm <path>` | yes | Artifact to sign |
| `--key <path>` | yes | Keypair JSON; must contain `privateKeySeedHex`, the 32-byte ML-DSA-65 seed |
| `--scope <form>` | no | `publication`, the one form (the `SDN-MODULE-PUBLICATION-V1` statement over the bytes before the trailer) and the default. `module` and `bundle` are refused: those forms were removed in 0.11.0 |
| `--out <path>` | no | Output path; otherwise the input is signed in place |

Module signatures are pure ML-DSA-65 (FIPS 204, empty context, deterministic):
a 1952-byte public key and a 3309-byte signature, entry `algorithm`
`ml-dsa-65`. A manifest signature names its algorithm in
`PLG.SIGNATURE_ALGORITHM` (`ml-dsa-65`). The key file must carry
`privateKeySeedHex` or the command refuses; a key file whose `algorithm` is
`ed25519` is refused with `classical_signature_refused`. Output
reports `signed`, `keyId`, `publicKeyHex`, `signatureScope`, `statementDomain`,
`signedHashHex` and `canonicalModuleHashHex`. Any previous
signature entry is replaced, whatever its form. The form is defined in
[the publication standard](./module-publication-standard.md).

## Verify

```sh
space-data-module verify \
  --wasm ./dist/module.wasm \
  --trusted <pubKeyHex>[,<pubKeyHex>...] \
  --require-signature
```

```sh
space-data-module verify \
  --wasm ./dist/module.wasm \
  --key ./keys/module-signing-keypair.json
```

`--trusted` takes a comma-separated list of trusted post-quantum public keys
(ML-DSA-65: 3904 hex characters; ML-DSA-87 and SLH-DSA-SHA2-256s are verified
too when an entry declares them); `--key` reads
`publicKeyHex` out of a keypair JSON instead. Signature requirement defaults to
true. Output reports `verified`, `signed`, `signer` (`test` or `other`, from the
verified key), `publicKeyHex`, `unsignedKeyId` (a label the file carries about
itself) and `statementDomain`, the form verified; check `statementDomain`, not a
scope. The process exits non-zero unless
verification succeeded. An artifact signed in the bare module digest form is
refused with `legacy_module_signature`, one in the whole-bundle form with
`legacy_bundle_signature`; sign it again. An Ed25519 module signature, or a
64-character (Ed25519) trusted key, is refused with
`classical_signature_refused`.

Update manifests (`SDN-UPDATE-MANIFEST-V1`) and update signals
(`SDN-UPDATE-SIGNAL-V1`) are signed with the same ML-DSA-65 key through
`signUpdateStatement` and checked with `verifyUpdateStatement`; the statement
domain keeps each kind out of the others' message space.

## Key custody

Signing keys are HD-derived from a node's root identity by default; supplying an
external key is an explicit opt-in. Never commit a private key or a mnemonic to
a repository, and never paste one into a build log. The dev keypair that
appears in the SDK's own test fixtures,
`test/support/dev-module-signing-keypair.json` (keyId `sdm-dev-test-pqc-2026`,
ML-DSA-65, seed `sha256("sdm-dev-test-pqc-2026")`), is public test material:
`verify` reports it as `signer: test`, and it is not valid for a published
module.

## Honest gaps

- There is no `license` CLI verb. A `src/licensing/` module exists in the tree
  and is used programmatically, but it is not wired to a `space-data-module`
  subcommand.
- `protect`, `sign` and `verify` are artifact-level primitives. There is no
  single end-to-end "release this module" command; see
  [Publication and listing](publication-submission.html).
