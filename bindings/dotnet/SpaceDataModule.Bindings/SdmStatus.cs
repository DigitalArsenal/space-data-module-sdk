namespace SpaceDataModule.Bindings;

public enum SdmStatus
{
    Ok = 0,
    InvalidArgument = 1,
    NullHandle = 2,
    InvalidFrame = 3,
    TruncatedFrame = 4,
    BadFileIdentifier = 5,
    BadFlatBuffer = 6,
    MethodNotFound = 7,
    ModuleNotFound = 8,
    InvocationFailed = 9,
    ChecksumMismatch = 10,
    WasmEdgeUnavailable = 11,
    CallbackFailed = 12,
    OutOfMemory = 13,
    BufferTooSmall = 14
}
