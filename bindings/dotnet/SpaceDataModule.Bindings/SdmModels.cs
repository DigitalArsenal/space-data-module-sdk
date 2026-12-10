namespace SpaceDataModule.Bindings;

public sealed record SdmFrameInfo(
    uint FrameOffset,
    uint PayloadOffset,
    uint PayloadLength,
    uint RootTableOffset,
    string FileIdentifier,
    byte[] Sha256,
    string Sha256Hex
);

public sealed record SdmMethodDescriptor(
    string MethodId,
    string InputFileId,
    string OutputFileId,
    uint Flags
);

public sealed record SdmManifest(
    string PluginId,
    string Name,
    string Version,
    string RuntimeBackend,
    uint MethodCount,
    uint AbiVersion,
    IReadOnlyList<SdmMethodDescriptor> Methods
);

public sealed record SdmEnvelope(
    ushort Version,
    ushort Flags,
    SdmStatus Status,
    uint RecordCount,
    string PrimaryFileId,
    uint PayloadLength,
    byte[] PayloadSha256,
    string PayloadSha256Hex,
    byte[] EnvelopeBytes,
    byte[] PayloadBytes,
    IReadOnlyList<SdmFrameInfo> Frames
)
{
    public ReadOnlySpan<byte> GetFramePayloadSpan(int index)
    {
        var frame = Frames[index];
        return PayloadBytes.AsSpan((int)frame.PayloadOffset, (int)frame.PayloadLength);
    }
}
