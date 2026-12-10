package org.spacedatastandards.sdm;

import java.lang.foreign.Arena;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.ValueLayout;
import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;

public final class SdmRuntime implements AutoCloseable {
    private static final HexFormat HEX = HexFormat.of();
    private static final MethodHandle TRAMPOLINE_HANDLE;

    static {
        try {
            TRAMPOLINE_HANDLE = MethodHandles.lookup().findVirtual(
                    CallbackTrampoline.class,
                    "call",
                    MethodType.methodType(
                            int.class,
                            MemorySegment.class,
                            MemorySegment.class,
                            long.class,
                            MemorySegment.class,
                            MemorySegment.class,
                            MemorySegment.class));
        } catch (ReflectiveOperationException ex) {
            throw new ExceptionInInitializerError(ex);
        }
    }

    private MemorySegment handle;
    private final Arena callbackArena = Arena.ofShared();
    private boolean closed = false;

    public SdmRuntime() {
        try {
            MemorySegment ptr = (MemorySegment) SdmNativeLibrary.RUNTIME_CREATE.invokeExact();
            if (ptr.equals(MemorySegment.NULL)) {
                throw new SdmException(SdmStatus.OUT_OF_MEMORY, "sdm_runtime_create returned NULL.");
            }
            this.handle = ptr;
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException("Failed to create native SDM runtime", t);
        }
    }

    public static int abiVersion() {
        try {
            return (int) SdmNativeLibrary.ABI_VERSION.invokeExact();
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static String libraryVersion() {
        try {
            MemorySegment ptr = (MemorySegment) SdmNativeLibrary.LIBRARY_VERSION.invokeExact();
            return readCString(ptr);
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static boolean isWasmEdgeAvailable() {
        try {
            return ((int) SdmNativeLibrary.WASMEDGE_AVAILABLE.invokeExact()) != 0;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static String sha256Hex(byte[] data) {
        Objects.requireNonNull(data, "data");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment inSeg = data.length == 0
                    ? MemorySegment.NULL
                    : arena.allocateFrom(ValueLayout.JAVA_BYTE, data);
            MemorySegment hexBuf = arena.allocate(65);
            int code = (int) SdmNativeLibrary.SHA256_HEX.invokeExact(inSeg, (long) data.length, hexBuf);
            throwStaticIfError(code);
            return hexBuf.getString(0, StandardCharsets.US_ASCII);
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static SdmFrameInfo verifyFlatBuffer(byte[] fbBytes, String expectedFileId) {
        Objects.requireNonNull(fbBytes, "fbBytes");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment fbSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, fbBytes);
            MemorySegment idSeg = expectedFileId == null
                    ? MemorySegment.NULL
                    : arena.allocateFrom(expectedFileId, StandardCharsets.UTF_8);
            MemorySegment infoSeg = arena.allocate(SdmNativeLibrary.SIZEOF_FRAME_INFO, 8);
            int code = (int) SdmNativeLibrary.VERIFY_FLATBUFFER.invokeExact(
                    fbSeg, (long) fbBytes.length, idSeg, infoSeg);
            throwStaticIfError(code);
            return readFrameInfo(infoSeg, 0L);
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static byte[] packFrame(byte[] fbBytes) {
        Objects.requireNonNull(fbBytes, "fbBytes");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment fbSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, fbBytes);
            MemorySegment outPtrSlot = arena.allocate(ValueLayout.ADDRESS);
            MemorySegment outLenSlot = arena.allocate(ValueLayout.JAVA_LONG);
            int code = (int) SdmNativeLibrary.FRAME_ENCODE.invokeExact(
                    fbSeg, (long) fbBytes.length, outPtrSlot, outLenSlot);
            throwStaticIfError(code);
            MemorySegment outPtr = outPtrSlot.get(ValueLayout.ADDRESS, 0);
            long outLen = outLenSlot.get(ValueLayout.JAVA_LONG, 0);
            try {
                return copyAndValidateNativeBytes(outPtr, outLen);
            } finally {
                SdmNativeLibrary.FREE.invokeExact(outPtr);
            }
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static byte[] packBatch(List<byte[]> records) {
        Objects.requireNonNull(records, "records");
        if (records.isEmpty()) {
            throw new SdmException(SdmStatus.INVALID_ARGUMENT, "packBatch requires at least one record.");
        }
        try (Arena arena = Arena.ofConfined()) {
            int n = records.size();
            MemorySegment ptrArray = arena.allocate(ValueLayout.ADDRESS, n);
            MemorySegment lenArray = arena.allocate(ValueLayout.JAVA_LONG, n);
            for (int i = 0; i < n; i++) {
                byte[] rec = records.get(i);
                MemorySegment recSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, rec);
                ptrArray.setAtIndex(ValueLayout.ADDRESS, i, recSeg);
                lenArray.setAtIndex(ValueLayout.JAVA_LONG, i, rec.length);
            }
            MemorySegment outPtrSlot = arena.allocate(ValueLayout.ADDRESS);
            MemorySegment outLenSlot = arena.allocate(ValueLayout.JAVA_LONG);
            int code = (int) SdmNativeLibrary.FRAME_ENCODE_BATCH.invokeExact(
                    ptrArray, lenArray, (long) n, outPtrSlot, outLenSlot);
            throwStaticIfError(code);
            MemorySegment outPtr = outPtrSlot.get(ValueLayout.ADDRESS, 0);
            long outLen = outLenSlot.get(ValueLayout.JAVA_LONG, 0);
            try {
                return copyAndValidateNativeBytes(outPtr, outLen);
            } finally {
                SdmNativeLibrary.FREE.invokeExact(outPtr);
            }
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static List<SdmFrameInfo> decodeStream(byte[] streamBytes) {
        Objects.requireNonNull(streamBytes, "streamBytes");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment streamSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, streamBytes);
            MemorySegment countSlot = arena.allocate(ValueLayout.JAVA_LONG);
            int code = (int) SdmNativeLibrary.FRAME_DECODE_STREAM.invokeExact(
                    streamSeg, (long) streamBytes.length, MemorySegment.NULL, 0L, countSlot);
            throwStaticIfError(code);
            long count = countSlot.get(ValueLayout.JAVA_LONG, 0);
            MemorySegment infosSeg = arena.allocate(count * SdmNativeLibrary.SIZEOF_FRAME_INFO, 8);
            code = (int) SdmNativeLibrary.FRAME_DECODE_STREAM.invokeExact(
                    streamSeg, (long) streamBytes.length, infosSeg, count, countSlot);
            throwStaticIfError(code);
            long actual = countSlot.get(ValueLayout.JAVA_LONG, 0);
            List<SdmFrameInfo> out = new ArrayList<>((int) actual);
            for (int i = 0; i < actual; i++) {
                out.add(readFrameInfo(infosSeg, i * SdmNativeLibrary.SIZEOF_FRAME_INFO));
            }
            return out;
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static SdmEnvelope verifyEnvelope(byte[] envelopeBytes) {
        Objects.requireNonNull(envelopeBytes, "envelopeBytes");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment envSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, envelopeBytes);
            MemorySegment hdrSeg = arena.allocate(SdmNativeLibrary.SIZEOF_ENVELOPE_HEADER, 8);
            MemorySegment payloadPtrSlot = arena.allocate(ValueLayout.ADDRESS);
            MemorySegment payloadLenSlot = arena.allocate(ValueLayout.JAVA_LONG);
            int code = (int) SdmNativeLibrary.ENVELOPE_VERIFY.invokeExact(
                    envSeg, (long) envelopeBytes.length, hdrSeg, payloadPtrSlot, payloadLenSlot);
            throwStaticIfError(code);

            int version = Short.toUnsignedInt(hdrSeg.get(ValueLayout.JAVA_SHORT_UNALIGNED, 4));
            int flags = Short.toUnsignedInt(hdrSeg.get(ValueLayout.JAVA_SHORT_UNALIGNED, 6));
            SdmStatus status = SdmStatus.fromCode(hdrSeg.get(ValueLayout.JAVA_INT_UNALIGNED, 8));
            int recordCount = hdrSeg.get(ValueLayout.JAVA_INT_UNALIGNED, 12);
            String primaryFileId = readFixedAscii(hdrSeg, 16, 8);
            int payloadLength = hdrSeg.get(ValueLayout.JAVA_INT_UNALIGNED, 24);
            byte[] sha = hdrSeg.asSlice(32, 32).toArray(ValueLayout.JAVA_BYTE);
            String shaHex = HEX.formatHex(sha);

            MemorySegment payloadPtr = payloadPtrSlot.get(ValueLayout.ADDRESS, 0);
            long payloadLen = payloadLenSlot.get(ValueLayout.JAVA_LONG, 0);
            byte[] payloadBytes = copyAndValidateNativeBytes(payloadPtr, payloadLen);
            List<SdmFrameInfo> frames = decodeStream(payloadBytes);

            return new SdmEnvelope(
                    version,
                    flags,
                    status,
                    recordCount,
                    primaryFileId,
                    payloadLength,
                    sha,
                    shaHex,
                    envelopeBytes,
                    payloadBytes,
                    frames);
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public static byte[] inspectWasmManifest(byte[] wasmBytes) {
        Objects.requireNonNull(wasmBytes, "wasmBytes");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment wasmSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, wasmBytes);
            MemorySegment outPtrSlot = arena.allocate(ValueLayout.ADDRESS);
            MemorySegment outLenSlot = arena.allocate(ValueLayout.JAVA_LONG);
            int code = (int) SdmNativeLibrary.INSPECT_WASM_MANIFEST.invokeExact(
                    wasmSeg, (long) wasmBytes.length, outPtrSlot, outLenSlot);
            throwStaticIfError(code);
            MemorySegment outPtr = outPtrSlot.get(ValueLayout.ADDRESS, 0);
            long outLen = outLenSlot.get(ValueLayout.JAVA_LONG, 0);
            try {
                return copyAndValidateNativeBytes(outPtr, outLen);
            } finally {
                SdmNativeLibrary.FREE.invokeExact(outPtr);
            }
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public SdmManifest getManifest() {
        ensureOpen();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment mSeg = arena.allocate(SdmNativeLibrary.SIZEOF_MANIFEST_INFO, 8);
            int code = (int) SdmNativeLibrary.GET_MANIFEST.invokeExact(handle, mSeg);
            throwIfError(code);

            String pluginId = readFixedAscii(mSeg, 0, 128);
            String name = readFixedAscii(mSeg, 128, 128);
            String version = readFixedAscii(mSeg, 256, 32);
            String backend = readFixedAscii(mSeg, 288, 32);
            int methodCount = mSeg.get(ValueLayout.JAVA_INT_UNALIGNED, 320);
            int abiVersion = mSeg.get(ValueLayout.JAVA_INT_UNALIGNED, 324);

            List<SdmMethodDescriptor> methods = new ArrayList<>(methodCount);
            MemorySegment mdSeg = arena.allocate(SdmNativeLibrary.SIZEOF_METHOD_DESCRIPTOR, 8);
            for (int i = 0; i < methodCount; i++) {
                code = (int) SdmNativeLibrary.GET_METHOD_DESCRIPTOR.invokeExact(handle, i, mdSeg);
                throwIfError(code);
                methods.add(new SdmMethodDescriptor(
                        readFixedAscii(mdSeg, 0, 64),
                        readFixedAscii(mdSeg, 64, 8),
                        readFixedAscii(mdSeg, 72, 8),
                        mdSeg.get(ValueLayout.JAVA_INT_UNALIGNED, 80)));
            }
            return new SdmManifest(pluginId, name, version, backend, methodCount, abiVersion, methods);
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public SdmEnvelope invoke(String methodId, byte[] inputBytes) {
        ensureOpen();
        Objects.requireNonNull(methodId, "methodId");
        Objects.requireNonNull(inputBytes, "inputBytes");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment methodSeg = arena.allocateFrom(methodId, StandardCharsets.UTF_8);
            MemorySegment inSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, inputBytes);
            MemorySegment outPtrSlot = arena.allocate(ValueLayout.ADDRESS);
            MemorySegment outLenSlot = arena.allocate(ValueLayout.JAVA_LONG);
            int code = (int) SdmNativeLibrary.INVOKE.invokeExact(
                    handle, methodSeg, inSeg, (long) inputBytes.length, outPtrSlot, outLenSlot);
            throwIfError(code);
            MemorySegment outPtr = outPtrSlot.get(ValueLayout.ADDRESS, 0);
            long outLen = outLenSlot.get(ValueLayout.JAVA_LONG, 0);
            byte[] envBytes;
            try {
                envBytes = copyAndValidateNativeBytes(outPtr, outLen);
            } finally {
                SdmNativeLibrary.FREE.invokeExact(outPtr);
            }
            return verifyEnvelope(envBytes);
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public void registerCallback(String methodId, String inputFileId, String outputFileId, SdmCallback callback) {
        ensureOpen();
        Objects.requireNonNull(methodId, "methodId");
        Objects.requireNonNull(callback, "callback");
        try (Arena arena = Arena.ofConfined()) {
            CallbackTrampoline trampoline = new CallbackTrampoline(callback);
            MethodHandle bound = TRAMPOLINE_HANDLE.bindTo(trampoline);
            MemorySegment upcallStub = SdmNativeLibrary.linker().upcallStub(
                    bound, SdmNativeLibrary.CALLBACK_DESCRIPTOR, callbackArena);

            MemorySegment methodSeg = arena.allocateFrom(methodId, StandardCharsets.UTF_8);
            MemorySegment inIdSeg = arena.allocateFrom(
                    inputFileId == null ? "*" : inputFileId, StandardCharsets.UTF_8);
            MemorySegment outIdSeg = arena.allocateFrom(
                    outputFileId == null ? "*" : outputFileId, StandardCharsets.UTF_8);

            int code = (int) SdmNativeLibrary.REGISTER_CALLBACK.invokeExact(
                    handle, methodSeg, inIdSeg, outIdSeg, upcallStub, MemorySegment.NULL);
            throwIfError(code);
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    public void loadWasmModule(String moduleId, byte[] wasmBytes) {
        ensureOpen();
        Objects.requireNonNull(moduleId, "moduleId");
        Objects.requireNonNull(wasmBytes, "wasmBytes");
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment idSeg = arena.allocateFrom(moduleId, StandardCharsets.UTF_8);
            MemorySegment wasmSeg = arena.allocateFrom(ValueLayout.JAVA_BYTE, wasmBytes);
            int code = (int) SdmNativeLibrary.LOAD_WASM_MODULE.invokeExact(
                    handle, idSeg, wasmSeg, (long) wasmBytes.length);
            throwIfError(code);
        } catch (SdmException ex) {
            throw ex;
        } catch (Throwable t) {
            throw new IllegalStateException(t);
        }
    }

    @Override
    public void close() {
        if (!closed) {
            closed = true;
            try {
                if (handle != null && !handle.equals(MemorySegment.NULL)) {
                    SdmNativeLibrary.RUNTIME_DESTROY.invokeExact(handle);
                    handle = MemorySegment.NULL;
                }
            } catch (Throwable t) {
                throw new IllegalStateException("Failed to destroy native SDM runtime", t);
            } finally {
                callbackArena.close();
            }
        }
    }

    private void ensureOpen() {
        if (closed) {
            throw new IllegalStateException("SdmRuntime has already been closed.");
        }
    }

    private void throwIfError(int code) {
        if (code == SdmStatus.OK.code()) {
            return;
        }
        SdmStatus status = SdmStatus.fromCode(code);
        String msg;
        try {
            MemorySegment msgPtr = (MemorySegment) SdmNativeLibrary.LAST_ERROR_MESSAGE.invokeExact(handle);
            msg = readCString(msgPtr);
            if (msg.isEmpty()) {
                msg = statusString(code);
            }
        } catch (Throwable t) {
            msg = status.name();
        }
        throw new SdmException(status, msg);
    }

    private static void throwStaticIfError(int code) {
        if (code == SdmStatus.OK.code()) {
            return;
        }
        SdmStatus status = SdmStatus.fromCode(code);
        throw new SdmException(status, statusString(code));
    }

    private static String statusString(int code) {
        try {
            MemorySegment ptr = (MemorySegment) SdmNativeLibrary.STATUS_STRING.invokeExact(code);
            return readCString(ptr);
        } catch (Throwable t) {
            return "SDM_ERR_" + code;
        }
    }

    private static String readCString(MemorySegment ptr) {
        if (ptr == null || ptr.equals(MemorySegment.NULL)) {
            return "";
        }
        return ptr.reinterpret(Long.MAX_VALUE).getString(0, StandardCharsets.UTF_8);
    }

    private static String readFixedAscii(MemorySegment seg, long offset, int maxLen) {
        byte[] raw = seg.asSlice(offset, maxLen).toArray(ValueLayout.JAVA_BYTE);
        int len = 0;
        while (len < raw.length && raw[len] != 0) {
            len++;
        }
        return new String(raw, 0, len, StandardCharsets.UTF_8);
    }

    private static byte[] copyAndValidateNativeBytes(MemorySegment ptr, long len) {
        if (len < 0 || len > Integer.MAX_VALUE) {
            throw new IllegalStateException("Invalid native buffer length: " + len);
        }
        if (len == 0) {
            return new byte[0];
        }
        return ptr.reinterpret(len).toArray(ValueLayout.JAVA_BYTE);
    }

    private static SdmFrameInfo readFrameInfo(MemorySegment seg, long base) {
        int frameOffset = seg.get(ValueLayout.JAVA_INT_UNALIGNED, base);
        int payloadOffset = seg.get(ValueLayout.JAVA_INT_UNALIGNED, base + 4);
        int payloadLength = seg.get(ValueLayout.JAVA_INT_UNALIGNED, base + 8);
        int rootTableOffset = seg.get(ValueLayout.JAVA_INT_UNALIGNED, base + 12);
        String fileId = readFixedAscii(seg, base + 16, 8);
        byte[] sha = seg.asSlice(base + 24, 32).toArray(ValueLayout.JAVA_BYTE);
        return new SdmFrameInfo(
                frameOffset,
                payloadOffset,
                payloadLength,
                rootTableOffset,
                fileId,
                sha,
                HEX.formatHex(sha));
    }

    private static final class CallbackTrampoline {
        private final SdmCallback callback;

        CallbackTrampoline(SdmCallback callback) {
            this.callback = callback;
        }

        int call(
                MemorySegment methodPtr,
                MemorySegment inputPtr,
                long inputLen,
                MemorySegment outBytesSlot,
                MemorySegment outLenSlot,
                MemorySegment userData) {
            try {
                String methodId = readCString(methodPtr);
                byte[] inputBytes = copyAndValidateNativeBytes(inputPtr, inputLen);
                byte[] produced = callback.invoke(methodId, inputBytes);
                if (produced == null || produced.length == 0) {
                    return SdmStatus.CALLBACK_FAILED.code();
                }
                MemorySegment nativeMem = (MemorySegment) SdmNativeLibrary.ALLOC.invokeExact((long) produced.length);
                if (nativeMem.equals(MemorySegment.NULL)) {
                    return SdmStatus.OUT_OF_MEMORY.code();
                }
                MemorySegment writable = nativeMem.reinterpret(produced.length);
                MemorySegment.copy(produced, 0, writable, ValueLayout.JAVA_BYTE, 0, produced.length);
                outBytesSlot.reinterpret(ValueLayout.ADDRESS.byteSize()).set(ValueLayout.ADDRESS, 0, nativeMem);
                outLenSlot.reinterpret(ValueLayout.JAVA_LONG.byteSize()).set(ValueLayout.JAVA_LONG, 0, produced.length);
                return SdmStatus.OK.code();
            } catch (Throwable t) {
                return SdmStatus.CALLBACK_FAILED.code();
            }
        }
    }
}
