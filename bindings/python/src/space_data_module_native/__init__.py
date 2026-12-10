from __future__ import annotations

import ctypes
from dataclasses import dataclass
from enum import IntEnum
import os
from pathlib import Path
import struct
import sys
from typing import Callable, List, Optional, Sequence


class SdmStatus(IntEnum):
    OK = 0
    INVALID_ARGUMENT = 1
    NULL_HANDLE = 2
    INVALID_FRAME = 3
    TRUNCATED_FRAME = 4
    BAD_FILE_IDENTIFIER = 5
    BAD_FLATBUFFER = 6
    METHOD_NOT_FOUND = 7
    MODULE_NOT_FOUND = 8
    INVOCATION_FAILED = 9
    CHECKSUM_MISMATCH = 10
    WASMEDGE_UNAVAILABLE = 11
    CALLBACK_FAILED = 12
    OUT_OF_MEMORY = 13
    BUFFER_TOO_SMALL = 14


class SdmNativeError(RuntimeError):
    def __init__(self, status: SdmStatus, native_message: str) -> None:
        super().__init__(f"SDM native error {int(status)} ({status.name}): {native_message}")
        self.status = status
        self.native_message = native_message


class _SdmFrameInfoC(ctypes.Structure):
    _fields_ = [
        ("frame_offset", ctypes.c_uint32),
        ("payload_offset", ctypes.c_uint32),
        ("payload_length", ctypes.c_uint32),
        ("root_table_offset", ctypes.c_uint32),
        ("file_identifier", ctypes.c_char * 8),
        ("sha256", ctypes.c_uint8 * 32),
    ]


class _SdmMethodDescriptorC(ctypes.Structure):
    _fields_ = [
        ("method_id", ctypes.c_char * 64),
        ("input_file_id", ctypes.c_char * 8),
        ("output_file_id", ctypes.c_char * 8),
        ("flags", ctypes.c_uint32),
        ("reserved", ctypes.c_uint32),
    ]


class _SdmManifestInfoC(ctypes.Structure):
    _fields_ = [
        ("plugin_id", ctypes.c_char * 128),
        ("name", ctypes.c_char * 128),
        ("version", ctypes.c_char * 32),
        ("runtime_backend", ctypes.c_char * 32),
        ("method_count", ctypes.c_uint32),
        ("abi_version", ctypes.c_uint32),
    ]


class _SdmEnvelopeHeaderC(ctypes.Structure):
    _fields_ = [
        ("magic", ctypes.c_char * 4),
        ("version", ctypes.c_uint16),
        ("flags", ctypes.c_uint16),
        ("status", ctypes.c_uint32),
        ("record_count", ctypes.c_uint32),
        ("primary_file_id", ctypes.c_char * 8),
        ("payload_length", ctypes.c_uint32),
        ("reserved", ctypes.c_uint32),
        ("payload_sha256", ctypes.c_uint8 * 32),
    ]


_CALLBACK_TYPE = ctypes.CFUNCTYPE(
    ctypes.c_int,
    ctypes.c_char_p,
    ctypes.POINTER(ctypes.c_uint8),
    ctypes.c_size_t,
    ctypes.POINTER(ctypes.POINTER(ctypes.c_uint8)),
    ctypes.POINTER(ctypes.c_size_t),
    ctypes.c_void_p,
)


@dataclass(frozen=True)
class SdmFrameInfo:
    frame_offset: int
    payload_offset: int
    payload_length: int
    root_table_offset: int
    file_identifier: str
    sha256: bytes
    sha256_hex: str


@dataclass(frozen=True)
class SdmMethodDescriptor:
    method_id: str
    input_file_id: str
    output_file_id: str
    flags: int


@dataclass(frozen=True)
class SdmManifest:
    plugin_id: str
    name: str
    version: str
    runtime_backend: str
    method_count: int
    abi_version: int
    methods: List[SdmMethodDescriptor]


@dataclass(frozen=True)
class SdmEnvelope:
    version: int
    flags: int
    status: SdmStatus
    record_count: int
    primary_file_id: str
    payload_length: int
    payload_sha256: bytes
    payload_sha256_hex: str
    envelope_bytes: bytes
    payload_bytes: bytes
    frames: List[SdmFrameInfo]

    def frame_payload(self, index: int) -> bytes:
        f = self.frames[index]
        return self.payload_bytes[f.payload_offset : f.payload_offset + f.payload_length]


def _default_lib_name() -> str:
    if sys.platform == "darwin":
        return "libsdm_native.dylib"
    if sys.platform.startswith("win"):
        return "sdm_native.dll"
    return "libsdm_native.so"


def _load_library() -> ctypes.CDLL:
    candidates: List[str] = []
    env_path = os.environ.get("SDM_NATIVE_LIB_PATH")
    if env_path:
        candidates.append(env_path)
    bundled = Path(__file__).parent / "_libs" / _default_lib_name()
    if bundled.is_file():
        candidates.append(str(bundled))
    candidates.append(_default_lib_name())

    last_err: Optional[Exception] = None
    for candidate in candidates:
        try:
            lib = ctypes.CDLL(candidate)
            _configure_lib(lib)
            return lib
        except OSError as exc:
            last_err = exc
    raise OSError(f"Failed to load libsdm_native from {candidates}: {last_err}")


def _configure_lib(lib: ctypes.CDLL) -> None:
    lib.sdm_abi_version.argtypes = []
    lib.sdm_abi_version.restype = ctypes.c_uint32

    lib.sdm_library_version.argtypes = []
    lib.sdm_library_version.restype = ctypes.c_char_p

    lib.sdm_runtime_create.argtypes = []
    lib.sdm_runtime_create.restype = ctypes.c_void_p

    lib.sdm_runtime_destroy.argtypes = [ctypes.c_void_p]
    lib.sdm_runtime_destroy.restype = None

    lib.sdm_alloc.argtypes = [ctypes.c_size_t]
    lib.sdm_alloc.restype = ctypes.c_void_p

    lib.sdm_free.argtypes = [ctypes.c_void_p]
    lib.sdm_free.restype = None

    lib.sdm_last_error_message.argtypes = [ctypes.c_void_p]
    lib.sdm_last_error_message.restype = ctypes.c_char_p

    lib.sdm_status_string.argtypes = [ctypes.c_int]
    lib.sdm_status_string.restype = ctypes.c_char_p

    lib.sdm_get_manifest.argtypes = [ctypes.c_void_p, ctypes.POINTER(_SdmManifestInfoC)]
    lib.sdm_get_manifest.restype = ctypes.c_int

    lib.sdm_get_method_descriptor.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.POINTER(_SdmMethodDescriptorC),
    ]
    lib.sdm_get_method_descriptor.restype = ctypes.c_int

    lib.sdm_sha256_hex.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_char_p]
    lib.sdm_sha256_hex.restype = ctypes.c_int

    lib.sdm_verify_flatbuffer.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_char_p,
        ctypes.POINTER(_SdmFrameInfoC),
    ]
    lib.sdm_verify_flatbuffer.restype = ctypes.c_int

    lib.sdm_frame_encode.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_size_t),
    ]
    lib.sdm_frame_encode.restype = ctypes.c_int

    lib.sdm_frame_encode_batch.argtypes = [
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_size_t),
        ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_size_t),
    ]
    lib.sdm_frame_encode_batch.restype = ctypes.c_int

    lib.sdm_frame_decode_stream.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(_SdmFrameInfoC),
        ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_size_t),
    ]
    lib.sdm_frame_decode_stream.restype = ctypes.c_int

    lib.sdm_envelope_verify.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(_SdmEnvelopeHeaderC),
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_size_t),
    ]
    lib.sdm_envelope_verify.restype = ctypes.c_int

    lib.sdm_invoke.argtypes = [
        ctypes.c_void_p,
        ctypes.c_char_p,
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_size_t),
    ]
    lib.sdm_invoke.restype = ctypes.c_int

    lib.sdm_register_callback.argtypes = [
        ctypes.c_void_p,
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_char_p,
        _CALLBACK_TYPE,
        ctypes.c_void_p,
    ]
    lib.sdm_register_callback.restype = ctypes.c_int

    lib.sdm_wasmedge_available.argtypes = []
    lib.sdm_wasmedge_available.restype = ctypes.c_int32

    lib.sdm_inspect_wasm_manifest.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_size_t),
    ]
    lib.sdm_inspect_wasm_manifest.restype = ctypes.c_int

    lib.sdm_load_wasm_module.argtypes = [
        ctypes.c_void_p,
        ctypes.c_char_p,
        ctypes.c_void_p,
        ctypes.c_size_t,
    ]
    lib.sdm_load_wasm_module.restype = ctypes.c_int


_LIB: Optional[ctypes.CDLL] = None


def _lib() -> ctypes.CDLL:
    global _LIB
    if _LIB is None:
        _LIB = _load_library()
    return _LIB


def _check_static(code: int) -> None:
    if code != SdmStatus.OK:
        st = SdmStatus(code)
        msg = _lib().sdm_status_string(code).decode("utf-8", errors="replace")
        raise SdmNativeError(st, msg)


def _to_frame_info(raw: _SdmFrameInfoC) -> SdmFrameInfo:
    sha = bytes(raw.sha256)
    return SdmFrameInfo(
        frame_offset=int(raw.frame_offset),
        payload_offset=int(raw.payload_offset),
        payload_length=int(raw.payload_length),
        root_table_offset=int(raw.root_table_offset),
        file_identifier=raw.file_identifier.decode("utf-8"),
        sha256=sha,
        sha256_hex=sha.hex(),
    )


def sha256_hex(data: bytes) -> str:
    buf = ctypes.create_string_buffer(65)
    ptr = ctypes.c_char_p(data) if len(data) > 0 else None
    code = _lib().sdm_sha256_hex(ptr, len(data), buf)
    _check_static(code)
    return buf.value.decode("ascii")


def pack_batch(records: Sequence[bytes]) -> bytes:
    if not records:
        raise SdmNativeError(SdmStatus.INVALID_ARGUMENT, "pack_batch requires at least one record.")
    n = len(records)
    buffers = [ctypes.create_string_buffer(r, len(r)) for r in records]
    ptrs = (ctypes.c_void_p * n)(*[ctypes.cast(b, ctypes.c_void_p) for b in buffers])
    lens = (ctypes.c_size_t * n)(*[len(r) for r in records])
    out_ptr = ctypes.c_void_p()
    out_len = ctypes.c_size_t()
    code = _lib().sdm_frame_encode_batch(
        ptrs, lens, n, ctypes.byref(out_ptr), ctypes.byref(out_len)
    )
    _check_static(code)
    try:
        return ctypes.string_at(out_ptr.value, out_len.value)
    finally:
        _lib().sdm_free(out_ptr)


def decode_stream(stream_bytes: bytes) -> List[SdmFrameInfo]:
    count = ctypes.c_size_t(0)
    code = _lib().sdm_frame_decode_stream(
        stream_bytes, len(stream_bytes), None, 0, ctypes.byref(count)
    )
    _check_static(code)
    arr = (_SdmFrameInfoC * count.value)()
    actual = ctypes.c_size_t(0)
    code = _lib().sdm_frame_decode_stream(
        stream_bytes, len(stream_bytes), arr, count.value, ctypes.byref(actual)
    )
    _check_static(code)
    return [_to_frame_info(arr[i]) for i in range(actual.value)]


def verify_envelope(env_bytes: bytes) -> SdmEnvelope:
    hdr = _SdmEnvelopeHeaderC()
    payload_ptr = ctypes.c_void_p()
    payload_len = ctypes.c_size_t()
    code = _lib().sdm_envelope_verify(
        env_bytes,
        len(env_bytes),
        ctypes.byref(hdr),
        ctypes.byref(payload_ptr),
        ctypes.byref(payload_len),
    )
    _check_static(code)
    payload_bytes = ctypes.string_at(payload_ptr.value, payload_len.value)
    sha = bytes(hdr.payload_sha256)
    return SdmEnvelope(
        version=int(hdr.version),
        flags=int(hdr.flags),
        status=SdmStatus(hdr.status),
        record_count=int(hdr.record_count),
        primary_file_id=hdr.primary_file_id.decode("utf-8"),
        payload_length=int(hdr.payload_length),
        payload_sha256=sha,
        payload_sha256_hex=sha.hex(),
        envelope_bytes=bytes(env_bytes),
        payload_bytes=payload_bytes,
        frames=decode_stream(payload_bytes),
    )


def inspect_wasm_manifest(wasm_bytes: bytes) -> bytes:
    out_ptr = ctypes.c_void_p()
    out_len = ctypes.c_size_t()
    code = _lib().sdm_inspect_wasm_manifest(
        wasm_bytes, len(wasm_bytes), ctypes.byref(out_ptr), ctypes.byref(out_len)
    )
    _check_static(code)
    try:
        return ctypes.string_at(out_ptr.value, out_len.value)
    finally:
        _lib().sdm_free(out_ptr)


def wasmedge_available() -> bool:
    return bool(_lib().sdm_wasmedge_available())


class SdsFlatBufferReader:
    @staticmethod
    def lookup_field_offset(fb: bytes, table_offset: int, vtable_slot: int) -> int:
        vtable_soffset = struct.unpack_from("<i", fb, table_offset)[0]
        vtable_pos = table_offset - vtable_soffset
        vtable_size = struct.unpack_from("<H", fb, vtable_pos)[0]
        if vtable_slot >= vtable_size:
            raise ValueError(f"Vtable slot {vtable_slot} absent")
        rel = struct.unpack_from("<H", fb, vtable_pos + vtable_slot)[0]
        if rel == 0:
            raise ValueError(f"Field at slot {vtable_slot} unset")
        return table_offset + rel

    @classmethod
    def read_string(cls, fb: bytes, table_offset: int, vtable_slot: int) -> str:
        field_pos = cls.lookup_field_offset(fb, table_offset, vtable_slot)
        str_pos = field_pos + struct.unpack_from("<I", fb, field_pos)[0]
        str_len = struct.unpack_from("<I", fb, str_pos)[0]
        return fb[str_pos + 4 : str_pos + 4 + str_len].decode("utf-8")

    @classmethod
    def read_u32(cls, fb: bytes, table_offset: int, vtable_slot: int) -> int:
        field_pos = cls.lookup_field_offset(fb, table_offset, vtable_slot)
        return int(struct.unpack_from("<I", fb, field_pos)[0])

    @classmethod
    def read_nested_table_offset(cls, fb: bytes, table_offset: int, vtable_slot: int) -> int:
        field_pos = cls.lookup_field_offset(fb, table_offset, vtable_slot)
        return field_pos + int(struct.unpack_from("<I", fb, field_pos)[0])


class SdmRuntime:
    def __init__(self) -> None:
        self._handle = _lib().sdm_runtime_create()
        if not self._handle:
            raise SdmNativeError(SdmStatus.OUT_OF_MEMORY, "sdm_runtime_create returned NULL")
        self._callbacks: List[ctypes._CFuncPtr] = []

    def __enter__(self) -> "SdmRuntime":
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def close(self) -> None:
        if self._handle:
            _lib().sdm_runtime_destroy(self._handle)
            self._handle = None
            self._callbacks.clear()

    def _check(self, code: int) -> None:
        if code == SdmStatus.OK:
            return
        st = SdmStatus(code)
        msg_raw = _lib().sdm_last_error_message(self._handle)
        msg = msg_raw.decode("utf-8", errors="replace") if msg_raw else ""
        if not msg:
            msg = _lib().sdm_status_string(code).decode("utf-8", errors="replace")
        raise SdmNativeError(st, msg)

    def manifest(self) -> SdmManifest:
        raw = _SdmManifestInfoC()
        self._check(_lib().sdm_get_manifest(self._handle, ctypes.byref(raw)))
        methods: List[SdmMethodDescriptor] = []
        for i in range(raw.method_count):
            md = _SdmMethodDescriptorC()
            self._check(_lib().sdm_get_method_descriptor(self._handle, i, ctypes.byref(md)))
            methods.append(
                SdmMethodDescriptor(
                    method_id=md.method_id.decode("utf-8"),
                    input_file_id=md.input_file_id.decode("utf-8"),
                    output_file_id=md.output_file_id.decode("utf-8"),
                    flags=int(md.flags),
                )
            )
        return SdmManifest(
            plugin_id=raw.plugin_id.decode("utf-8"),
            name=raw.name.decode("utf-8"),
            version=raw.version.decode("utf-8"),
            runtime_backend=raw.runtime_backend.decode("utf-8"),
            method_count=int(raw.method_count),
            abi_version=int(raw.abi_version),
            methods=methods,
        )

    def invoke(self, method_id: str, input_bytes: bytes) -> SdmEnvelope:
        out_ptr = ctypes.c_void_p()
        out_len = ctypes.c_size_t()
        code = _lib().sdm_invoke(
            self._handle,
            method_id.encode("utf-8"),
            input_bytes,
            len(input_bytes),
            ctypes.byref(out_ptr),
            ctypes.byref(out_len),
        )
        self._check(code)
        try:
            env_bytes = ctypes.string_at(out_ptr.value, out_len.value)
        finally:
            _lib().sdm_free(out_ptr)
        return verify_envelope(env_bytes)

    def register_callback(
        self,
        method_id: str,
        input_file_id: str,
        output_file_id: str,
        handler: Callable[[str, bytes], bytes],
    ) -> None:
        @_CALLBACK_TYPE
        def _trampoline(m_ptr, in_ptr, in_len, out_bytes_ptr, out_len_ptr, _user):
            try:
                m_str = m_ptr.decode("utf-8") if m_ptr else ""
                in_bytes = ctypes.string_at(in_ptr, in_len)
                produced = handler(m_str, in_bytes)
                if not produced:
                    return int(SdmStatus.CALLBACK_FAILED)
                mem = _lib().sdm_alloc(len(produced))
                if not mem:
                    return int(SdmStatus.OUT_OF_MEMORY)
                ctypes.memmove(mem, produced, len(produced))
                out_bytes_ptr[0] = ctypes.cast(mem, ctypes.POINTER(ctypes.c_uint8))
                out_len_ptr[0] = len(produced)
                return int(SdmStatus.OK)
            except Exception:
                return int(SdmStatus.CALLBACK_FAILED)

        code = _lib().sdm_register_callback(
            self._handle,
            method_id.encode("utf-8"),
            input_file_id.encode("utf-8"),
            output_file_id.encode("utf-8"),
            _trampoline,
            None,
        )
        self._check(code)
        self._callbacks.append(_trampoline)

    def load_wasm_module(self, module_id: str, wasm_bytes: bytes) -> None:
        code = _lib().sdm_load_wasm_module(
            self._handle, module_id.encode("utf-8"), wasm_bytes, len(wasm_bytes)
        )
        self._check(code)
