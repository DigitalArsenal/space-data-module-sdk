// keyslot.sign's typed ALGORITHM ordinal -> the host handlers' algorithm name (stack #1652). licensing/core sends
// HostOps cryptoAlgorithm 9 (MlDsa65) for its ML-DSA-65 grant slot; the Go node's modulert maps it to "ml-dsa-65".
// An ordinal the SDK cannot name must be refused, never signed with the host default (ed25519).
import test from "node:test";
import assert from "node:assert/strict";

import { cryptoAlgorithm } from "../src/generated/runtime/aligned/HostOps_enums.js";
import { hostParamsOf } from "../src/host/typedDispatch.js";

const call = (ALGORITHM) => ({
  op: "keyslot.sign",
  params: { SLOT_ID: "grant", ALGORITHM },
  raw: { payload: new TextEncoder().encode("sign me") },
});

test("HostOps cryptoAlgorithm names MlDsa65 as ordinal 9", () => {
  assert.equal(cryptoAlgorithm.MlDsa65, 9);
  assert.equal(cryptoAlgorithm.HkdfSha256, 8);
});

test("keyslot.sign maps ALGORITHM 9 to ml-dsa-65", () => {
  const request = hostParamsOf(call(9));
  assert.equal(request.slotId, "grant");
  assert.equal(request.algorithm, "ml-dsa-65");
});

test("keyslot.sign keeps the existing ordinals and the default", () => {
  assert.equal(hostParamsOf(call(1)).algorithm, "ed25519");
  assert.equal(hostParamsOf(call(2)).algorithm, "secp256k1");
  assert.equal("algorithm" in hostParamsOf(call(0)), false);
  assert.equal("algorithm" in hostParamsOf(call(undefined)), false);
});

test("keyslot.sign refuses an ordinal it cannot name instead of signing with the default", () => {
  assert.throws(() => hostParamsOf(call(10)), (error) => error.hostcallCode === "unsupported");
  assert.throws(() => hostParamsOf(call(3)), (error) => error.hostcallCode === "unsupported"); // Secp256k1Digest: not a keyslot algorithm
});
