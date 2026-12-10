namespace SpaceDataModule.Bindings;

public sealed class SdmNativeException : Exception
{
    public SdmStatus Status { get; }
    public string NativeMessage { get; }

    public SdmNativeException(SdmStatus status, string nativeMessage)
        : base($"SDM native error {(int)status} ({status}): {nativeMessage}")
    {
        Status = status;
        NativeMessage = nativeMessage;
    }
}
