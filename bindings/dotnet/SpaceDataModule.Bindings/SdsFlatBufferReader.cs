using System.Buffers.Binary;
using System.Text;

namespace SpaceDataModule.Bindings;

public static class SdsFlatBufferReader
{
    public static int LookupFieldOffset(ReadOnlySpan<byte> fb, int tableOffset, ushort vtableSlot)
    {
        int vtableSoffset = BinaryPrimitives.ReadInt32LittleEndian(fb.Slice(tableOffset, 4));
        int vtablePos = tableOffset - vtableSoffset;
        ushort vtableSize = BinaryPrimitives.ReadUInt16LittleEndian(fb.Slice(vtablePos, 2));
        if (vtableSlot >= vtableSize)
        {
            throw new InvalidDataException($"Vtable slot {vtableSlot} absent (vtable size {vtableSize}).");
        }
        ushort rel = BinaryPrimitives.ReadUInt16LittleEndian(fb.Slice(vtablePos + vtableSlot, 2));
        if (rel == 0)
        {
            throw new InvalidDataException($"Field at vtable slot {vtableSlot} is unset.");
        }
        return tableOffset + rel;
    }

    public static string ReadString(ReadOnlySpan<byte> fb, int tableOffset, ushort vtableSlot)
    {
        int fieldPos = LookupFieldOffset(fb, tableOffset, vtableSlot);
        int strPos = fieldPos + (int)BinaryPrimitives.ReadUInt32LittleEndian(fb.Slice(fieldPos, 4));
        int strLen = (int)BinaryPrimitives.ReadUInt32LittleEndian(fb.Slice(strPos, 4));
        return Encoding.UTF8.GetString(fb.Slice(strPos + 4, strLen));
    }

    public static double ReadFloat64(ReadOnlySpan<byte> fb, int tableOffset, ushort vtableSlot)
    {
        int fieldPos = LookupFieldOffset(fb, tableOffset, vtableSlot);
        return BinaryPrimitives.ReadDoubleLittleEndian(fb.Slice(fieldPos, 8));
    }

    public static uint ReadUInt32(ReadOnlySpan<byte> fb, int tableOffset, ushort vtableSlot)
    {
        int fieldPos = LookupFieldOffset(fb, tableOffset, vtableSlot);
        return BinaryPrimitives.ReadUInt32LittleEndian(fb.Slice(fieldPos, 4));
    }

    public static int ReadNestedTableOffset(ReadOnlySpan<byte> fb, int tableOffset, ushort vtableSlot)
    {
        int fieldPos = LookupFieldOffset(fb, tableOffset, vtableSlot);
        return fieldPos + (int)BinaryPrimitives.ReadUInt32LittleEndian(fb.Slice(fieldPos, 4));
    }
}
