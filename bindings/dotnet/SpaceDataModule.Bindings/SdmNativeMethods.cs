using System.Reflection;
using System.Runtime.InteropServices;

namespace SpaceDataModule.Bindings;

[StructLayout(LayoutKind.Sequential)]
internal unsafe struct SdmFrameInfoNative
{
    public uint FrameOffset;
    public uint PayloadOffset;
    public uint PayloadLength;
    public uint RootTableOffset;
    public fixed byte FileIdentifier[8];
    public fixed byte Sha256[32];
}

[StructLayout(LayoutKind.Sequential)]
internal unsafe struct SdmMethodDescriptorNative
{
    public fixed byte MethodId[64];
    public fixed byte InputFileId[8];
    public fixed byte OutputFileId[8];
    public uint Flags;
    public uint Reserved;
}

[StructLayout(LayoutKind.Sequential)]
internal unsafe struct SdmManifestInfoNative
{
    public fixed byte PluginId[128];
    public fixed byte Name[128];
    public fixed byte Version[32];
    public fixed byte RuntimeBackend[32];
    public uint MethodCount;
    public uint AbiVersion;
}

[StructLayout(LayoutKind.Sequential)]
internal unsafe struct SdmEnvelopeHeaderNative
{
    public fixed byte Magic[4];
    public ushort Version;
    public ushort Flags;
    public uint Status;
    public uint RecordCount;
    public fixed byte PrimaryFileId[8];
    public uint PayloadLength;
    public uint Reserved;
    public fixed byte PayloadSha256[32];
}

[UnmanagedFunctionPointer(CallingConvention.Cdecl)]
internal unsafe delegate SdmStatus SdmNativeCallbackDelegate(
    nint methodIdPtr,
    byte* inputBytes,
    nuint inputLen,
    byte** outBytes,
    nuint* outLen,
    nint userData
);

internal static unsafe partial class SdmNativeMethods
{
    private const string LibraryName = "sdm_native";

    static SdmNativeMethods()
    {
        NativeLibrary.SetDllImportResolver(typeof(SdmNativeMethods).Assembly, ResolveNativeLibrary);
    }

    private static nint ResolveNativeLibrary(string libraryName, Assembly assembly, DllImportSearchPath? searchPath)
    {
        if (!string.Equals(libraryName, LibraryName, StringComparison.Ordinal))
        {
            return nint.Zero;
        }

        var explicitPath = Environment.GetEnvironmentVariable("SDM_NATIVE_LIB_PATH");
        if (!string.IsNullOrWhiteSpace(explicitPath) && File.Exists(explicitPath))
        {
            return NativeLibrary.Load(explicitPath);
        }

        string fileName = OperatingSystem.IsMacOS()
            ? "libsdm_native.dylib"
            : OperatingSystem.IsWindows()
                ? "sdm_native.dll"
                : "libsdm_native.so";

        var localCandidate = Path.Combine(AppContext.BaseDirectory, fileName);
        if (File.Exists(localCandidate))
        {
            return NativeLibrary.Load(localCandidate);
        }

        if (NativeLibrary.TryLoad(fileName, assembly, searchPath, out var handle))
        {
            return handle;
        }

        return nint.Zero;
    }

    [LibraryImport(LibraryName, EntryPoint = "sdm_abi_version")]
    internal static partial uint AbiVersion();

    [LibraryImport(LibraryName, EntryPoint = "sdm_library_version")]
    internal static partial nint LibraryVersion();

    [LibraryImport(LibraryName, EntryPoint = "sdm_runtime_create")]
    internal static partial nint RuntimeCreate();

    [LibraryImport(LibraryName, EntryPoint = "sdm_runtime_destroy")]
    internal static partial void RuntimeDestroy(nint runtime);

    [LibraryImport(LibraryName, EntryPoint = "sdm_alloc")]
    internal static partial byte* Alloc(nuint size);

    [LibraryImport(LibraryName, EntryPoint = "sdm_free")]
    internal static partial void Free(void* ptr);

    [LibraryImport(LibraryName, EntryPoint = "sdm_last_error_code")]
    internal static partial SdmStatus LastErrorCode(nint runtime);

    [LibraryImport(LibraryName, EntryPoint = "sdm_last_error_message")]
    internal static partial nint LastErrorMessage(nint runtime);

    [LibraryImport(LibraryName, EntryPoint = "sdm_status_string")]
    internal static partial nint StatusString(SdmStatus status);

    [LibraryImport(LibraryName, EntryPoint = "sdm_get_manifest")]
    internal static partial SdmStatus GetManifest(nint runtime, SdmManifestInfoNative* outManifest);

    [LibraryImport(LibraryName, EntryPoint = "sdm_get_method_descriptor")]
    internal static partial SdmStatus GetMethodDescriptor(nint runtime, uint index, SdmMethodDescriptorNative* outMethod);

    [LibraryImport(LibraryName, EntryPoint = "sdm_sha256_hex")]
    internal static partial SdmStatus Sha256Hex(byte* data, nuint len, byte* outHex65);

    [LibraryImport(LibraryName, EntryPoint = "sdm_verify_flatbuffer", StringMarshalling = StringMarshalling.Utf8)]
    internal static partial SdmStatus VerifyFlatBuffer(
        byte* fbBytes,
        nuint fbLen,
        string? expectedFileId,
        SdmFrameInfoNative* outInfo);

    [LibraryImport(LibraryName, EntryPoint = "sdm_frame_encode")]
    internal static partial SdmStatus FrameEncode(
        byte* fbBytes,
        nuint fbLen,
        byte** outFramed,
        nuint* outFramedLen);

    [LibraryImport(LibraryName, EntryPoint = "sdm_frame_encode_batch")]
    internal static partial SdmStatus FrameEncodeBatch(
        byte** payloads,
        nuint* lengths,
        nuint count,
        byte** outStream,
        nuint* outStreamLen);

    [LibraryImport(LibraryName, EntryPoint = "sdm_frame_decode_stream")]
    internal static partial SdmStatus FrameDecodeStream(
        byte* streamBytes,
        nuint streamLen,
        SdmFrameInfoNative* outInfos,
        nuint maxInfos,
        nuint* outCount);

    [LibraryImport(LibraryName, EntryPoint = "sdm_envelope_verify")]
    internal static partial SdmStatus EnvelopeVerify(
        byte* envBytes,
        nuint envLen,
        SdmEnvelopeHeaderNative* outHeader,
        byte** outPayloadPtr,
        nuint* outPayloadLen);

    [LibraryImport(LibraryName, EntryPoint = "sdm_invoke", StringMarshalling = StringMarshalling.Utf8)]
    internal static partial SdmStatus Invoke(
        nint runtime,
        string methodId,
        byte* inputBytes,
        nuint inputLen,
        byte** outBytes,
        nuint* outLen);

    [LibraryImport(LibraryName, EntryPoint = "sdm_register_callback", StringMarshalling = StringMarshalling.Utf8)]
    internal static partial SdmStatus RegisterCallback(
        nint runtime,
        string methodId,
        string inputFileId,
        string outputFileId,
        nint callbackFnPtr,
        nint userData);

    [LibraryImport(LibraryName, EntryPoint = "sdm_wasmedge_available")]
    internal static partial int WasmEdgeAvailable();

    [LibraryImport(LibraryName, EntryPoint = "sdm_inspect_wasm_manifest")]
    internal static partial SdmStatus InspectWasmManifest(
        byte* wasmBytes,
        nuint wasmLen,
        byte** outManifestBytes,
        nuint* outManifestLen);

    [LibraryImport(LibraryName, EntryPoint = "sdm_load_wasm_module", StringMarshalling = StringMarshalling.Utf8)]
    internal static partial SdmStatus LoadWasmModule(
        nint runtime,
        string moduleId,
        byte* wasmBytes,
        nuint wasmLen);
}
