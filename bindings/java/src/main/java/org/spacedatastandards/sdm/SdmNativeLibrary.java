package org.spacedatastandards.sdm;

import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.SymbolLookup;
import java.lang.foreign.ValueLayout;
import java.lang.invoke.MethodHandle;
import java.nio.file.Files;
import java.nio.file.Path;

final class SdmNativeLibrary {
    static final long SIZEOF_FRAME_INFO = 56L;
    static final long SIZEOF_METHOD_DESCRIPTOR = 88L;
    static final long SIZEOF_MANIFEST_INFO = 328L;
    static final long SIZEOF_ENVELOPE_HEADER = 64L;

    static final FunctionDescriptor CALLBACK_DESCRIPTOR = FunctionDescriptor.of(
            ValueLayout.JAVA_INT,
            ValueLayout.ADDRESS,  /* const char* method_id */
            ValueLayout.ADDRESS,  /* const uint8_t* input_bytes */
            ValueLayout.JAVA_LONG, /* size_t input_len */
            ValueLayout.ADDRESS,  /* uint8_t** out_bytes */
            ValueLayout.ADDRESS,  /* size_t* out_len */
            ValueLayout.ADDRESS   /* void* user_data */
    );

    private static final Arena LIBRARY_ARENA = Arena.global();
    private static final Linker LINKER = Linker.nativeLinker();
    private static final SymbolLookup LOOKUP = loadLibrary();

    static final MethodHandle ABI_VERSION = downcall(
            "sdm_abi_version",
            FunctionDescriptor.of(ValueLayout.JAVA_INT));
    static final MethodHandle LIBRARY_VERSION = downcall(
            "sdm_library_version",
            FunctionDescriptor.of(ValueLayout.ADDRESS));
    static final MethodHandle RUNTIME_CREATE = downcall(
            "sdm_runtime_create",
            FunctionDescriptor.of(ValueLayout.ADDRESS));
    static final MethodHandle RUNTIME_DESTROY = downcall(
            "sdm_runtime_destroy",
            FunctionDescriptor.ofVoid(ValueLayout.ADDRESS));
    static final MethodHandle ALLOC = downcall(
            "sdm_alloc",
            FunctionDescriptor.of(ValueLayout.ADDRESS, ValueLayout.JAVA_LONG));
    static final MethodHandle FREE = downcall(
            "sdm_free",
            FunctionDescriptor.ofVoid(ValueLayout.ADDRESS));
    static final MethodHandle LAST_ERROR_MESSAGE = downcall(
            "sdm_last_error_message",
            FunctionDescriptor.of(ValueLayout.ADDRESS, ValueLayout.ADDRESS));
    static final MethodHandle STATUS_STRING = downcall(
            "sdm_status_string",
            FunctionDescriptor.of(ValueLayout.ADDRESS, ValueLayout.JAVA_INT));
    static final MethodHandle GET_MANIFEST = downcall(
            "sdm_get_manifest",
            FunctionDescriptor.of(ValueLayout.JAVA_INT, ValueLayout.ADDRESS, ValueLayout.ADDRESS));
    static final MethodHandle GET_METHOD_DESCRIPTOR = downcall(
            "sdm_get_method_descriptor",
            FunctionDescriptor.of(ValueLayout.JAVA_INT, ValueLayout.ADDRESS, ValueLayout.JAVA_INT, ValueLayout.ADDRESS));
    static final MethodHandle SHA256_HEX = downcall(
            "sdm_sha256_hex",
            FunctionDescriptor.of(ValueLayout.JAVA_INT, ValueLayout.ADDRESS, ValueLayout.JAVA_LONG, ValueLayout.ADDRESS));
    static final MethodHandle VERIFY_FLATBUFFER = downcall(
            "sdm_verify_flatbuffer",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS));
    static final MethodHandle FRAME_ENCODE = downcall(
            "sdm_frame_encode",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS));
    static final MethodHandle FRAME_ENCODE_BATCH = downcall(
            "sdm_frame_encode_batch",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS));
    static final MethodHandle FRAME_DECODE_STREAM = downcall(
            "sdm_frame_decode_stream",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS));
    static final MethodHandle ENVELOPE_VERIFY = downcall(
            "sdm_envelope_verify",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS));
    static final MethodHandle INVOKE = downcall(
            "sdm_invoke",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS));
    static final MethodHandle REGISTER_CALLBACK = downcall(
            "sdm_register_callback",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS));
    static final MethodHandle WASMEDGE_AVAILABLE = downcall(
            "sdm_wasmedge_available",
            FunctionDescriptor.of(ValueLayout.JAVA_INT));
    static final MethodHandle INSPECT_WASM_MANIFEST = downcall(
            "sdm_inspect_wasm_manifest",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS));
    static final MethodHandle LOAD_WASM_MODULE = downcall(
            "sdm_load_wasm_module",
            FunctionDescriptor.of(
                    ValueLayout.JAVA_INT,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.ADDRESS,
                    ValueLayout.JAVA_LONG));

    private SdmNativeLibrary() {}

    static Linker linker() {
        return LINKER;
    }

    private static SymbolLookup loadLibrary() {
        String explicit = System.getProperty("sdm.native.lib");
        if (explicit == null || explicit.isBlank()) {
            explicit = System.getenv("SDM_NATIVE_LIB_PATH");
        }
        if (explicit != null && !explicit.isBlank()) {
            Path p = Path.of(explicit).toAbsolutePath();
            if (Files.exists(p)) {
                return SymbolLookup.libraryLookup(p, LIBRARY_ARENA);
            }
        }
        String os = System.getProperty("os.name", "").toLowerCase();
        String libFile = os.contains("mac")
                ? "libsdm_native.dylib"
                : os.contains("win")
                        ? "sdm_native.dll"
                        : "libsdm_native.so";
        return SymbolLookup.libraryLookup(libFile, LIBRARY_ARENA);
    }

    private static MethodHandle downcall(String name, FunctionDescriptor descriptor) {
        MemorySegment sym = LOOKUP.find(name)
                .orElseThrow(() -> new UnsatisfiedLinkError("Missing native symbol: " + name));
        return LINKER.downcallHandle(sym, descriptor);
    }
}
