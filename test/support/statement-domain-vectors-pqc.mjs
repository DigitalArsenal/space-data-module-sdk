#!/usr/bin/env node
// Post-quantum regeneration of the shared statement-domain vectors
// (DigitalArsenal/spacedatanetwork-stack#1628).
//
// The vector SET (names, reasons, preimages, envelopes) is the one the node's
// Go suite generated (see statement-domain-vectors.mjs). Module signatures are
// pure ML-DSA-65 now, so every signature entry is re-signed here:
//
//   1. each Ed25519 signature in the input is matched to the preimage it
//      covers by VERIFYING it against every candidate preimage (the
//      domain-separated statements, the bare digest, the recorded hash), so
//      no vector changes what it signs;
//   2. that preimage is signed with ML-DSA-65 (FIPS 204, deterministic, empty
//      context) from the same 32-byte signer seed, and the algorithm label
//      keeps its spelling variant ("  ED25519 " becomes "  ML-DSA-65 ");
//   3. the envelope is rebuilt by the SDK's own writer.
//
// One vector is added: the ORIGINAL Ed25519 domain-signed-ok entry, which must
// now be refused by name (classical_signature_refused).
//
//   node test/support/statement-domain-vectors-pqc.mjs <ed25519-vectors.json> <out.json>
//
// The node's copies (sdn-server and kubo testdata) must be replaced with the
// output, byte-identical, when the node verifies ML-DSA-65.

import { readFile, writeFile } from "node:fs/promises";
import { createSingleFileBundle } from "../../src/bundle/wasm.js";
import { statement } from "../../src/bundle/sigdomain.js";
import {
  ed25519Verify,
  mldsa65PublicKey,
  mldsa65Sign,
  sha256Bytes,
} from "../../src/utils/wasmCrypto.js";

const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
const bytesToHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error("usage: node test/support/statement-domain-vectors-pqc.mjs <ed25519-vectors.json> <out.json>");
  process.exit(2);
}
const input = JSON.parse(await readFile(inPath, "utf8"));
const seed = hexToBytes(input.signerSeedHex);
const ed25519PublicKey = hexToBytes(input.signerPublicKeyHex);
const pqPublicKeyHex = bytesToHex(await mldsa65PublicKey(seed));

function rawStatement(domain, hash) {
  const label = new TextEncoder().encode(domain);
  const out = new Uint8Array(label.length + 1 + hash.length);
  out.set(label, 0);
  out.set(hash, label.length + 1);
  return out;
}

async function preimageOf(vector) {
  const entry = vector.signatureEntry;
  const portableHash = await sha256Bytes(hexToBytes(vector.portableHex));
  // The ORIGINAL signed-ok portable for the tampered vector: its signature
  // covers the untampered bytes' hash, which the entry records.
  const recorded = hexToBytes(entry.signedHashHex ?? "");
  const domains = ["SDN-MODULE-PUBLICATION-V1", "SDN-UPDATE-MANIFEST-V1", "SDN-UPDATE-SIGNAL-V1", "SDN-MADE-UP-DOMAIN"];
  const candidates = [];
  for (const hash of [portableHash, recorded]) {
    if (hash.length !== 32) continue;
    for (const domain of domains) candidates.push(rawStatement(domain, hash));
    candidates.push(hash);
  }
  // Bundle-scope signatures cover the bundle statement digest, which the
  // entry records as signedHashHex.
  for (const candidate of candidates) {
    if (await ed25519Verify(candidate, hexToBytes(entry.signatureHex), ed25519PublicKey)) {
      return candidate;
    }
  }
  return null;
}

const artifacts = [];
for (const vector of input.artifacts) {
  const preimage = await preimageOf(vector);
  const entry = { ...vector.signatureEntry };
  entry.algorithm = entry.algorithm.replace(/ed25519/i, (m) => (m === m.toUpperCase() ? "ML-DSA-65" : "ml-dsa-65"));
  entry.publicKeyHex = pqPublicKeyHex;
  if (preimage) {
    entry.signatureHex = bytesToHex(await mldsa65Sign(preimage, seed));
  } else {
    // Bundle-scope entries sign a statement this SDK no longer builds (it
    // refuses the form by name before the signature is read); sign the
    // recorded digest so the entry is still a well-formed ML-DSA-65 one.
    entry.signatureHex = bytesToHex(await mldsa65Sign(hexToBytes(entry.signedHashHex), seed));
  }
  const trustedPublicKeysHex = vector.trustedPublicKeysHex.map(() => pqPublicKeyHex);
  const built = await createSingleFileBundle({ wasmBytes: hexToBytes(vector.portableHex), signature: entry });
  artifacts.push({
    ...vector,
    signatureEntry: entry,
    trustedPublicKeysHex,
    sdkArtifactHex: bytesToHex(new Uint8Array(built.wasmBytes)),
  });
}

const classical = input.artifacts.find((vector) => vector.name === "domain-signed-ok");
const classicalBuilt = await createSingleFileBundle({
  wasmBytes: hexToBytes(classical.portableHex),
  signature: classical.signatureEntry,
});
artifacts.push({
  ...classical,
  name: "classical-ed25519-signature-is-refused",
  why: "zero backward compatibility (spacedatanetwork-stack#1628): a correct Ed25519 domain signature from a key the policy names is refused by name before anything else about it is read",
  trustedPublicKeysHex: [pqPublicKeyHex],
  expect: {
    verified: false,
    reason: "classical_signature_refused",
    statementDomain: "",
    contentHashHex: classical.expect.contentHashHex,
    signatureScope: "",
    signedHashHex: "",
    flowNodeAdmissible: false,
  },
  sdkArtifactHex: bytesToHex(new Uint8Array(classicalBuilt.wasmBytes)),
});

const out = {
  schemaVersion: 2,
  note: "Post-quantum regeneration (spacedatanetwork-stack#1628) of the vector set generated by TestWriteStatementDomainSignatureMaterial (sdn-server/internal/modulert): every signature is pure ML-DSA-65 (FIPS 204, deterministic, empty context) over the same preimage the Go Ed25519 signature covered, from the same 32-byte signer seed; envelopes are the SDK writer's.",
  signatureAlgorithm: "ml-dsa-65",
  portableHex: input.portableHex,
  signerSeedHex: input.signerSeedHex,
  signerPublicKeyHex: pqPublicKeyHex,
  registry: input.registry,
  statements: input.statements,
  artifacts,
};
await writeFile(outPath, `${JSON.stringify(out, null, 2)}\n`);
console.error(`wrote ${artifacts.length} ML-DSA-65 artifact vectors to ${outPath}`);
