/**
 * Zero-union FlatBuffers wire codec for SDS `$REC` transport envelopes.
 *
 * `spacedatastandards.org/lib/js/REC/Record.js` statically imports
 * `unionToRecordType` from `RecordType.js`, which statically imports all 150+
 * SDS schema classes. Browser apps and Web Workers that only encode/decode the
 * `$REC` publication trailer (`$MBL`, `$ENC`, `$PNM`) or `$BPF` build profile
 * envelope would otherwise pull every unused SDS schema into every bundle and
 * worker.
 *
 * This module implements the exact canonical `$REC` / `Record` FlatBuffers wire
 * layout directly over `flatbuffers`, using the frozen `RecordType` ordinals
 * enforced by `spacedatastandards.org`'s `checkRecordTypeOrdinals.mjs`.
 * Wire-identity against `spacedatastandards.org/lib/js/REC/{REC,Record,RecordType}.js`
 * is verified byte-for-byte in `test/rec-envelope-wire-parity.test.js`.
 */
import * as flatbuffers from "flatbuffers/mjs/flatbuffers.js";

/** Frozen SDS `RecordType` ordinals used by SDK transport envelopes (1..255). */
export const RecordType = Object.freeze({
  NONE: 0,
  ENC: 39,
  MBL: 80,
  PNM: 114,
  BPF: 227,
});

const RECORD_TYPE_EXTENDED_NONE = 0;

export class Record {
  constructor() {
    this.bb = null;
    this.bb_pos = 0;
  }

  __init(i, bb) {
    this.bb_pos = i;
    this.bb = bb;
    return this;
  }

  value_type() {
    const offset = this.bb.__offset(this.bb_pos, 4);
    return offset ? this.bb.readUint8(this.bb_pos + offset) : RecordType.NONE;
  }

  value(obj) {
    const offset = this.bb.__offset(this.bb_pos, 6);
    return offset ? this.bb.__union(obj, this.bb_pos + offset) : null;
  }

  standard(optionalEncoding) {
    const offset = this.bb.__offset(this.bb_pos, 8);
    return offset ? this.bb.__string(this.bb_pos + offset, optionalEncoding) : null;
  }

  EXTENDED_TYPE() {
    const offset = this.bb.__offset(this.bb_pos, 10);
    return offset ? this.bb.readUint16(this.bb_pos + offset) : RECORD_TYPE_EXTENDED_NONE;
  }

  extendedValueLength() {
    const offset = this.bb.__offset(this.bb_pos, 12);
    return offset ? this.bb.__vector_len(this.bb_pos + offset) : 0;
  }

  extendedValueArray() {
    const offset = this.bb.__offset(this.bb_pos, 12);
    return offset
      ? new Uint8Array(
          this.bb.bytes().buffer,
          this.bb.bytes().byteOffset + this.bb.__vector(this.bb_pos + offset),
          this.bb.__vector_len(this.bb_pos + offset),
        )
      : null;
  }

  static startRecord(builder) {
    builder.startObject(5);
  }

  static addValueType(builder, value_type) {
    builder.addFieldInt8(0, value_type, RecordType.NONE);
  }

  static addValue(builder, valueOffset) {
    builder.addFieldOffset(1, valueOffset, 0);
  }

  static addStandard(builder, standardOffset) {
    builder.addFieldOffset(2, standardOffset, 0);
  }

  static addExtendedType(builder, extendedType) {
    builder.addFieldInt16(3, extendedType, RECORD_TYPE_EXTENDED_NONE);
  }

  static addExtendedValue(builder, extendedValueOffset) {
    builder.addFieldOffset(4, extendedValueOffset, 0);
  }

  static createExtendedValueVector(builder, data) {
    builder.startVector(1, data.length, 1);
    for (let i = data.length - 1; i >= 0; i -= 1) {
      builder.addInt8(data[i]);
    }
    return builder.endVector();
  }

  static endRecord(builder) {
    return builder.endObject();
  }

  static createRecord(
    builder,
    value_type,
    valueOffset,
    standardOffset,
    extendedType,
    extendedValueOffset,
  ) {
    Record.startRecord(builder);
    Record.addValueType(builder, value_type);
    Record.addValue(builder, valueOffset);
    Record.addStandard(builder, standardOffset);
    Record.addExtendedType(builder, extendedType);
    Record.addExtendedValue(builder, extendedValueOffset);
    return Record.endRecord(builder);
  }
}

export class RecordT {
  constructor(
    value_type = RecordType.NONE,
    value = null,
    standard = null,
    EXTENDED_TYPE = RECORD_TYPE_EXTENDED_NONE,
    EXTENDED_VALUE = [],
  ) {
    this.value_type = value_type;
    this.value = value;
    this.standard = standard;
    this.EXTENDED_TYPE = EXTENDED_TYPE;
    this.EXTENDED_VALUE = EXTENDED_VALUE;
  }

  pack(builder) {
    const value = builder.createObjectOffset(this.value);
    const standard = this.standard !== null ? builder.createString(this.standard) : 0;
    const extendedValue = Record.createExtendedValueVector(builder, this.EXTENDED_VALUE);
    return Record.createRecord(
      builder,
      this.value_type,
      value,
      standard,
      this.EXTENDED_TYPE,
      extendedValue,
    );
  }
}

export class REC {
  constructor() {
    this.bb = null;
    this.bb_pos = 0;
  }

  __init(i, bb) {
    this.bb_pos = i;
    this.bb = bb;
    return this;
  }

  static getRootAsREC(bb, obj) {
    return (obj || new REC()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
  }

  static bufferHasIdentifier(bb) {
    return bb.__has_identifier("$REC");
  }

  version(optionalEncoding) {
    const offset = this.bb.__offset(this.bb_pos, 4);
    return offset ? this.bb.__string(this.bb_pos + offset, optionalEncoding) : null;
  }

  RECORDS(index, obj) {
    const offset = this.bb.__offset(this.bb_pos, 6);
    return offset
      ? (obj || new Record()).__init(
          this.bb.__indirect(this.bb.__vector(this.bb_pos + offset) + index * 4),
          this.bb,
        )
      : null;
  }

  recordsLength() {
    const offset = this.bb.__offset(this.bb_pos, 6);
    return offset ? this.bb.__vector_len(this.bb_pos + offset) : 0;
  }

  static startREC(builder) {
    builder.startObject(2);
  }

  static addVersion(builder, versionOffset) {
    builder.addFieldOffset(0, versionOffset, 0);
  }

  static addRecords(builder, recordsOffset) {
    builder.addFieldOffset(1, recordsOffset, 0);
  }

  static createRecordsVector(builder, data) {
    builder.startVector(4, data.length, 4);
    for (let i = data.length - 1; i >= 0; i -= 1) {
      builder.addOffset(data[i]);
    }
    return builder.endVector();
  }

  static endREC(builder) {
    return builder.endObject();
  }

  static finishRECBuffer(builder, offset) {
    builder.finish(offset, "$REC");
  }

  static createREC(builder, versionOffset, recordsOffset) {
    REC.startREC(builder);
    REC.addVersion(builder, versionOffset);
    REC.addRecords(builder, recordsOffset);
    return REC.endREC(builder);
  }
}

export class RECT {
  constructor(version = null, RECORDS = []) {
    this.version = version;
    this.RECORDS = RECORDS;
  }

  pack(builder) {
    const version = this.version !== null ? builder.createString(this.version) : 0;
    const records = REC.createRecordsVector(builder, builder.createObjectOffsetList(this.RECORDS));
    return REC.createREC(builder, version, records);
  }
}
