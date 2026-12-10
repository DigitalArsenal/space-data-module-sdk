package org.spacedatastandards.sdm;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

public final class SdsFlatBufferReader {
    private SdsFlatBufferReader() {}

    public static int lookupFieldOffset(byte[] fb, int tableOffset, int vtableSlot) {
        ByteBuffer bb = ByteBuffer.wrap(fb).order(ByteOrder.LITTLE_ENDIAN);
        int vtableSoffset = bb.getInt(tableOffset);
        int vtablePos = tableOffset - vtableSoffset;
        int vtableSize = Short.toUnsignedInt(bb.getShort(vtablePos));
        if (vtableSlot >= vtableSize) {
            throw new IllegalArgumentException("Vtable slot " + vtableSlot + " absent (size " + vtableSize + ")");
        }
        int rel = Short.toUnsignedInt(bb.getShort(vtablePos + vtableSlot));
        if (rel == 0) {
            throw new IllegalArgumentException("Field at vtable slot " + vtableSlot + " is unset");
        }
        return tableOffset + rel;
    }

    public static String readString(byte[] fb, int tableOffset, int vtableSlot) {
        ByteBuffer bb = ByteBuffer.wrap(fb).order(ByteOrder.LITTLE_ENDIAN);
        int fieldPos = lookupFieldOffset(fb, tableOffset, vtableSlot);
        int strPos = fieldPos + bb.getInt(fieldPos);
        int strLen = bb.getInt(strPos);
        return new String(fb, strPos + 4, strLen, StandardCharsets.UTF_8);
    }

    public static double readFloat64(byte[] fb, int tableOffset, int vtableSlot) {
        ByteBuffer bb = ByteBuffer.wrap(fb).order(ByteOrder.LITTLE_ENDIAN);
        int fieldPos = lookupFieldOffset(fb, tableOffset, vtableSlot);
        return bb.getDouble(fieldPos);
    }

    public static long readUInt32(byte[] fb, int tableOffset, int vtableSlot) {
        ByteBuffer bb = ByteBuffer.wrap(fb).order(ByteOrder.LITTLE_ENDIAN);
        int fieldPos = lookupFieldOffset(fb, tableOffset, vtableSlot);
        return Integer.toUnsignedLong(bb.getInt(fieldPos));
    }

    public static int readNestedTableOffset(byte[] fb, int tableOffset, int vtableSlot) {
        ByteBuffer bb = ByteBuffer.wrap(fb).order(ByteOrder.LITTLE_ENDIAN);
        int fieldPos = lookupFieldOffset(fb, tableOffset, vtableSlot);
        return fieldPos + bb.getInt(fieldPos);
    }
}
