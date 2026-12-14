import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as flatbuffers from "flatbuffers/mjs/flatbuffers.js";
import { REC as SdsREC, RECT as SdsRECT } from "spacedatastandards.org/lib/js/REC/REC.js";
import { Record as SdsRecord, RecordT as SdsRecordT } from "spacedatastandards.org/lib/js/REC/Record.js";
import { RecordType as SdsRecordType } from "spacedatastandards.org/lib/js/REC/RecordType.js";
import { PNM, PNMT } from "spacedatastandards.org/lib/js/PNM/main.js";

import { REC, RECT, Record, RecordT, RecordType } from "../src/transport/recEnvelope.js";
import {
  decodePublicationRecordCollection,
  encodePublicationRecordCollection,
} from "../src/transport/records.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..", "src");

function walkJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (/\.(m?js|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("recEnvelope frozen ordinals match canonical spacedatastandards.org RecordType", () => {
  assert.equal(RecordType.NONE, SdsRecordType.NONE);
  assert.equal(RecordType.ENC, SdsRecordType.ENC);
  assert.equal(RecordType.MBL, SdsRecordType.MBL);
  assert.equal(RecordType.PNM, SdsRecordType.PNM);
  assert.equal(RecordType.BPF, SdsRecordType.BPF);
});

test("recEnvelope produces byte-for-byte identical $REC FlatBuffers to spacedatastandards.org REC", () => {
  const pnmObject = {
    multiformatAddress: "/ip4/127.0.0.1/tcp/4001",
    publishTimestamp: "2026-12-14T13:00:00Z",
    cid: "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
    fileName: "module.wasm",
    fileId: "$PNM",
    signature: "deadbeef",
    timestampSignature: "cafebabe",
    signatureType: "ED25519",
    timestampSignatureType: "ED25519",
  };

  const sdkBytes = encodePublicationRecordCollection({
    version: "1.0.0",
    pnm: pnmObject,
  });

  const pnmT = new PNMT(
    pnmObject.multiformatAddress,
    pnmObject.publishTimestamp,
    pnmObject.cid,
    pnmObject.fileName,
    pnmObject.fileId,
    pnmObject.signature,
    pnmObject.timestampSignature,
    pnmObject.signatureType,
    pnmObject.timestampSignatureType,
  );
  const sdsBuilder = new flatbuffers.Builder(1024);
  const sdsRoot = new SdsRECT("1.0.0", [new SdsRecordT(SdsRecordType.PNM, pnmT, "PNM")]).pack(sdsBuilder);
  SdsREC.finishRECBuffer(sdsBuilder, sdsRoot);
  const sdsBytes = sdsBuilder.asUint8Array();

  assert.equal(Buffer.compare(Buffer.from(sdkBytes), Buffer.from(sdsBytes)), 0);

  // Canonical SDS REC reader decodes SDK-emitted bytes identically
  const bb = new flatbuffers.ByteBuffer(sdkBytes);
  assert.equal(SdsREC.bufferHasIdentifier(bb), true);
  const sdsRec = SdsREC.getRootAsREC(bb);
  assert.equal(sdsRec.version(), "1.0.0");
  assert.equal(sdsRec.recordsLength(), 1);
  const sdsRow = sdsRec.RECORDS(0, new SdsRecord());
  assert.equal(sdsRow.value_type(), SdsRecordType.PNM);
  assert.equal(sdsRow.standard(), "PNM");
  const sdsPnm = sdsRow.value(new PNM());
  assert.equal(sdsPnm.CID(), pnmObject.cid);

  // SDK decoder decodes canonical SDS REC bytes identically
  const decoded = decodePublicationRecordCollection(sdsBytes);
  assert.equal(decoded.version, "1.0.0");
  assert.equal(decoded.pnm?.cid, pnmObject.cid);
  assert.equal(decoded.pnm?.fileName, pnmObject.fileName);

  // Direct REC/RECT/Record/RecordT parity check
  const directBuilder = new flatbuffers.Builder(256);
  const directRoot = new RECT("1.0.0", [new RecordT(RecordType.PNM, pnmT, "PNM")]).pack(directBuilder);
  REC.finishRECBuffer(directBuilder, directRoot);
  const directBytes = directBuilder.asUint8Array();
  assert.equal(Buffer.compare(Buffer.from(directBytes), Buffer.from(sdsBytes)), 0);
  const directRec = REC.getRootAsREC(new flatbuffers.ByteBuffer(directBytes));
  assert.equal(directRec.RECORDS(0, new Record()).standard(), "PNM");
});

test("SDK src/ has zero static imports of spacedatastandards.org/lib/js/REC union", () => {
  const offenders = [];
  for (const file of walkJs(srcRoot)) {
    const content = fs.readFileSync(file, "utf8");
    if (/\bfrom\s+["']spacedatastandards\.org\/lib\/js\/REC\//.test(content)) {
      offenders.push(path.relative(srcRoot, file));
    }
  }
  assert.deepEqual(offenders, []);
});
