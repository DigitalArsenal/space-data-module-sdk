using System.Runtime.InteropServices;
using System.Text;

namespace SpaceDataModule.Bindings;

public sealed class SdmRuntime : IDisposable
{
    private readonly SdmRuntimeHandle _handle;
    private readonly List<SdmNativeCallbackDelegate> _pinnedCallbacks = new();
    private bool _disposed;

    public SdmRuntime()
    {
        nint ptr = SdmNativeMethods.RuntimeCreate();
        if (ptr == nint.Zero)
        {
            throw new SdmNativeException(SdmStatus.OutOfMemory, "sdm_runtime_create returned null.");
        }
        _handle = new SdmRuntimeHandle(ptr);
    }

    public static uint AbiVersion => SdmNativeMethods.AbiVersion();

    public static string LibraryVersion =>
        Marshal.PtrToStringUTF8(SdmNativeMethods.LibraryVersion()) ?? string.Empty;

    public static bool IsWasmEdgeAvailable => SdmNativeMethods.WasmEdgeAvailable() != 0;

    public SdmManifest GetManifest()
    {
        EnsureNotDisposed();
        unsafe
        {
            SdmManifestInfoNative raw = default;
            ThrowIfError(SdmNativeMethods.GetManifest(_handle.DangerousGetHandle(), &raw));
            var methods = new List<SdmMethodDescriptor>((int)raw.MethodCount);
            for (uint i = 0; i < raw.MethodCount; i++)
            {
                SdmMethodDescriptorNative md = default;
                ThrowIfError(SdmNativeMethods.GetMethodDescriptor(_handle.DangerousGetHandle(), i, &md));
                methods.Add(new SdmMethodDescriptor(
                    ReadFixedAscii(md.MethodId, 64),
                    ReadFixedAscii(md.InputFileId, 8),
                    ReadFixedAscii(md.OutputFileId, 8),
                    md.Flags));
            }

            return new SdmManifest(
                ReadFixedAscii(raw.PluginId, 128),
                ReadFixedAscii(raw.Name, 128),
                ReadFixedAscii(raw.Version, 32),
                ReadFixedAscii(raw.RuntimeBackend, 32),
                raw.MethodCount,
                raw.AbiVersion,
                methods);
        }
    }

    public static string Sha256Hex(ReadOnlySpan<byte> data)
    {
        unsafe
        {
            byte* hexBuf = stackalloc byte[65];
            fixed (byte* ptr = data)
            {
                var st = SdmNativeMethods.Sha256Hex(ptr, (nuint)data.Length, hexBuf);
                ThrowStaticIfError(st);
            }
            return Encoding.ASCII.GetString(hexBuf, 64);
        }
    }

    public static SdmFrameInfo VerifyFlatBuffer(ReadOnlySpan<byte> flatBuffer, string? expectedFileId = null)
    {
        unsafe
        {
            SdmFrameInfoNative raw = default;
            fixed (byte* ptr = flatBuffer)
            {
                var st = SdmNativeMethods.VerifyFlatBuffer(ptr, (nuint)flatBuffer.Length, expectedFileId, &raw);
                ThrowStaticIfError(st);
            }
            return ToManagedFrameInfo(in raw);
        }
    }

    public static byte[] PackFrame(ReadOnlySpan<byte> flatBuffer)
    {
        unsafe
        {
            byte* outPtr = null;
            nuint outLen = 0;
            fixed (byte* ptr = flatBuffer)
            {
                var st = SdmNativeMethods.FrameEncode(ptr, (nuint)flatBuffer.Length, &outPtr, &outLen);
                ThrowStaticIfError(st);
            }
            try
            {
                return CopyNativeBytes(outPtr, outLen);
            }
            finally
            {
                SdmNativeMethods.Free(outPtr);
            }
        }
    }

    public static byte[] PackBatch(IReadOnlyList<byte[]> records)
    {
        ArgumentNullException.ThrowIfNull(records);
        if (records.Count == 0)
        {
            throw new SdmNativeException(SdmStatus.InvalidArgument, "PackBatch requires at least one record.");
        }

        unsafe
        {
            var handles = new GCHandle[records.Count];
            var ptrs = new byte*[records.Count];
            var lens = new nuint[records.Count];
            try
            {
                for (int i = 0; i < records.Count; i++)
                {
                    handles[i] = GCHandle.Alloc(records[i], GCHandleType.Pinned);
                    ptrs[i] = (byte*)handles[i].AddrOfPinnedObject();
                    lens[i] = (nuint)records[i].Length;
                }

                byte* outPtr = null;
                nuint outLen = 0;
                fixed (byte** ptrsBase = ptrs)
                fixed (nuint* lensBase = lens)
                {
                    var st = SdmNativeMethods.FrameEncodeBatch(
                        ptrsBase,
                        lensBase,
                        (nuint)records.Count,
                        &outPtr,
                        &outLen);
                    ThrowStaticIfError(st);
                }
                try
                {
                    return CopyNativeBytes(outPtr, outLen);
                }
                finally
                {
                    SdmNativeMethods.Free(outPtr);
                }
            }
            finally
            {
                for (int i = 0; i < handles.Length; i++)
                {
                    if (handles[i].IsAllocated)
                    {
                        handles[i].Free();
                    }
                }
            }
        }
    }

    public static IReadOnlyList<SdmFrameInfo> DecodeStream(ReadOnlySpan<byte> stream)
    {
        unsafe
        {
            fixed (byte* ptr = stream)
            {
                nuint count = 0;
                var st = SdmNativeMethods.FrameDecodeStream(ptr, (nuint)stream.Length, null, 0, &count);
                ThrowStaticIfError(st);

                var nativeInfos = new SdmFrameInfoNative[(int)count];
                fixed (SdmFrameInfoNative* outPtr = nativeInfos)
                {
                    nuint actual = 0;
                    st = SdmNativeMethods.FrameDecodeStream(ptr, (nuint)stream.Length, outPtr, count, &actual);
                    ThrowStaticIfError(st);
                    var result = new List<SdmFrameInfo>((int)actual);
                    for (int i = 0; i < (int)actual; i++)
                    {
                        result.Add(ToManagedFrameInfo(in nativeInfos[i]));
                    }
                    return result;
                }
            }
        }
    }

    public static SdmEnvelope VerifyEnvelope(ReadOnlySpan<byte> envelopeBytes)
    {
        unsafe
        {
            fixed (byte* ptr = envelopeBytes)
            {
                SdmEnvelopeHeaderNative hdr = default;
                byte* payloadPtr = null;
                nuint payloadLen = 0;
                var st = SdmNativeMethods.EnvelopeVerify(
                    ptr,
                    (nuint)envelopeBytes.Length,
                    &hdr,
                    &payloadPtr,
                    &payloadLen);
                ThrowStaticIfError(st);

                var envCopy = envelopeBytes.ToArray();
                var payloadCopy = CopyNativeBytes(payloadPtr, payloadLen);
                var sha = new byte[32];
                for (int i = 0; i < 32; i++)
                {
                    sha[i] = hdr.PayloadSha256[i];
                }
                var frames = DecodeStream(payloadCopy);

                return new SdmEnvelope(
                    hdr.Version,
                    hdr.Flags,
                    (SdmStatus)hdr.Status,
                    hdr.RecordCount,
                    ReadFixedAscii(hdr.PrimaryFileId, 8),
                    hdr.PayloadLength,
                    sha,
                    Convert.ToHexString(sha).ToLowerInvariant(),
                    envCopy,
                    payloadCopy,
                    frames);
            }
        }
    }

    public SdmEnvelope Invoke(string methodId, ReadOnlySpan<byte> input)
    {
        EnsureNotDisposed();
        unsafe
        {
            byte* outPtr = null;
            nuint outLen = 0;
            fixed (byte* inPtr = input)
            {
                var st = SdmNativeMethods.Invoke(
                    _handle.DangerousGetHandle(),
                    methodId,
                    inPtr,
                    (nuint)input.Length,
                    &outPtr,
                    &outLen);
                ThrowIfError(st);
            }
            try
            {
                var envSpan = new ReadOnlySpan<byte>(outPtr, checked((int)outLen));
                return VerifyEnvelope(envSpan);
            }
            finally
            {
                SdmNativeMethods.Free(outPtr);
            }
        }
    }

    public void RegisterCallback(
        string methodId,
        string inputFileId,
        string outputFileId,
        Func<string, ReadOnlyMemory<byte>, byte[]> handler)
    {
        EnsureNotDisposed();
        ArgumentNullException.ThrowIfNull(handler);

        unsafe
        {
            SdmNativeCallbackDelegate trampoline = (methodPtr, inputBytes, inputLen, outBytes, outLen, _) =>
            {
                try
                {
                    string m = Marshal.PtrToStringUTF8(methodPtr) ?? string.Empty;
                    byte[] inputCopy = CopyNativeBytes(inputBytes, inputLen);
                    byte[] produced = handler(m, inputCopy);
                    if (produced is null || produced.Length == 0)
                    {
                        return SdmStatus.CallbackFailed;
                    }
                    byte* mem = SdmNativeMethods.Alloc((nuint)produced.Length);
                    if (mem == null)
                    {
                        return SdmStatus.OutOfMemory;
                    }
                    produced.AsSpan().CopyTo(new Span<byte>(mem, produced.Length));
                    *outBytes = mem;
                    *outLen = (nuint)produced.Length;
                    return SdmStatus.Ok;
                }
                catch
                {
                    return SdmStatus.CallbackFailed;
                }
            };

            nint fnPtr = Marshal.GetFunctionPointerForDelegate(trampoline);
            var st = SdmNativeMethods.RegisterCallback(
                _handle.DangerousGetHandle(),
                methodId,
                inputFileId,
                outputFileId,
                fnPtr,
                nint.Zero);
            ThrowIfError(st);
            _pinnedCallbacks.Add(trampoline);
        }
    }

    public static byte[] InspectWasmManifest(ReadOnlySpan<byte> wasmBytes)
    {
        unsafe
        {
            byte* outPtr = null;
            nuint outLen = 0;
            fixed (byte* ptr = wasmBytes)
            {
                var st = SdmNativeMethods.InspectWasmManifest(ptr, (nuint)wasmBytes.Length, &outPtr, &outLen);
                ThrowStaticIfError(st);
            }
            try
            {
                return CopyNativeBytes(outPtr, outLen);
            }
            finally
            {
                SdmNativeMethods.Free(outPtr);
            }
        }
    }

    public void LoadWasmModule(string moduleId, ReadOnlySpan<byte> wasmBytes)
    {
        EnsureNotDisposed();
        unsafe
        {
            fixed (byte* ptr = wasmBytes)
            {
                var st = SdmNativeMethods.LoadWasmModule(
                    _handle.DangerousGetHandle(),
                    moduleId,
                    ptr,
                    (nuint)wasmBytes.Length);
                ThrowIfError(st);
            }
        }
    }

    public void Dispose()
    {
        if (!_disposed)
        {
            _handle.Dispose();
            _pinnedCallbacks.Clear();
            _disposed = true;
        }
    }

    private void EnsureNotDisposed()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
    }

    private void ThrowIfError(SdmStatus status)
    {
        if (status == SdmStatus.Ok)
        {
            return;
        }
        string? msg = Marshal.PtrToStringUTF8(SdmNativeMethods.LastErrorMessage(_handle.DangerousGetHandle()));
        if (string.IsNullOrEmpty(msg))
        {
            msg = Marshal.PtrToStringUTF8(SdmNativeMethods.StatusString(status)) ?? status.ToString();
        }
        throw new SdmNativeException(status, msg);
    }

    private static void ThrowStaticIfError(SdmStatus status)
    {
        if (status == SdmStatus.Ok)
        {
            return;
        }
        string msg = Marshal.PtrToStringUTF8(SdmNativeMethods.StatusString(status)) ?? status.ToString();
        throw new SdmNativeException(status, msg);
    }

    private static unsafe byte[] CopyNativeBytes(byte* ptr, nuint len)
    {
        int count = checked((int)len);
        var copy = new byte[count];
        if (count > 0)
        {
            new ReadOnlySpan<byte>(ptr, count).CopyTo(copy);
        }
        return copy;
    }

    private static unsafe string ReadFixedAscii(byte* ptr, int maxLen)
    {
        int len = 0;
        while (len < maxLen && ptr[len] != 0)
        {
            len++;
        }
        return Encoding.UTF8.GetString(ptr, len);
    }

    private static unsafe SdmFrameInfo ToManagedFrameInfo(in SdmFrameInfoNative raw)
    {
        fixed (byte* idPtr = raw.FileIdentifier)
        fixed (byte* shaPtr = raw.Sha256)
        {
            var sha = new byte[32];
            new ReadOnlySpan<byte>(shaPtr, 32).CopyTo(sha);
            return new SdmFrameInfo(
                raw.FrameOffset,
                raw.PayloadOffset,
                raw.PayloadLength,
                raw.RootTableOffset,
                ReadFixedAscii(idPtr, 8),
                sha,
                Convert.ToHexString(sha).ToLowerInvariant());
        }
    }
}
