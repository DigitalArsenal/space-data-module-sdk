from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).parent / "src"))

from space_data_module_native import (  # noqa: E402
    SdmNativeError,
    SdmRuntime,
    SdmStatus,
    SdsFlatBufferReader,
    decode_stream,
    inspect_wasm_manifest,
    pack_batch,
    sha256_hex,
    wasmedge_available,
)


def require(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(f"ASSERTION FAILED: {msg}")


def expect_error(fn) -> SdmStatus:
    try:
        fn()
    except SdmNativeError as exc:
        return exc.status
    raise AssertionError("Expected SdmNativeError, but call succeeded")


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: test_bindings_e2e.py <fixture_dir>\n")
        return 2
    d = Path(sys.argv[1])

    require(
        sha256_hex(b"") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "SHA-256 empty mismatch",
    )
    require(
        sha256_hex(b"abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "SHA-256 abc mismatch",
    )

    oem_fb = (d / "iss.oem.fb").read_bytes()
    omm_fb = (d / "iss.omm.fb").read_bytes()
    pce_fb = (d / "eval.pce.fb").read_bytes()
    batch_stream = (d / "batch_3.stream").read_bytes()
    bad_id_fb = (d / "bad_id.fb").read_bytes()
    truncated_stream = (d / "truncated.stream").read_bytes()
    corrupt_vtable_fb = (d / "corrupt_vtable.fb").read_bytes()
    minimal_wasm = (d / "minimal.wasm").read_bytes()

    with SdmRuntime() as rt:
        m = rt.manifest()
        require(m.plugin_id == "com.digitalarsenal.sdm.native", "manifest plugin_id mismatch")
        require(m.version == "0.15.1", "manifest version mismatch")
        require(m.abi_version == 1 and m.method_count == 5, "manifest metadata mismatch")

        oem_echo = rt.invoke("sds.echo", oem_fb)
        oem_filter = rt.invoke("sds.filter_oem", oem_fb)
        require(oem_echo.envelope_bytes == oem_filter.envelope_bytes, "OEM filter mismatch")
        oem_out = oem_echo.frame_payload(0)
        oem_root = oem_echo.frames[0].root_table_offset
        oem_class = SdsFlatBufferReader.read_string(oem_out, oem_root, 4)
        oem_originator = SdsFlatBufferReader.read_string(oem_out, oem_root, 10)

        omm_echo = rt.invoke("sds.echo", omm_fb)
        omm_filter = rt.invoke("sds.filter_omm", omm_fb)
        require(omm_echo.envelope_bytes == omm_filter.envelope_bytes, "OMM filter mismatch")
        omm_out = omm_echo.frame_payload(0)
        omm_root = omm_echo.frames[0].root_table_offset
        omm_name = SdsFlatBufferReader.read_string(omm_out, omm_root, 10)
        omm_id = SdsFlatBufferReader.read_string(omm_out, omm_root, 12)
        omm_norad = SdsFlatBufferReader.read_u32(omm_out, omm_root, 58)

        pce_echo = rt.invoke("sds.echo", pce_fb)
        pce_filter = rt.invoke("sds.filter_pce", pce_fb)
        require(pce_echo.envelope_bytes == pce_filter.envelope_bytes, "PCE filter mismatch")
        pce_out = pce_echo.frame_payload(0)
        pce_root = pce_echo.frames[0].root_table_offset
        cat_table = SdsFlatBufferReader.read_nested_table_offset(pce_out, pce_root, 4)
        pce_cat_id = SdsFlatBufferReader.read_string(pce_out, cat_table, 4)
        pce_provider = SdsFlatBufferReader.read_string(pce_out, cat_table, 6)

        packed = pack_batch([oem_fb, omm_fb, pce_fb])
        require(packed == batch_stream, "pack_batch mismatch")
        batch_env = rt.invoke("sds.normalize_batch", packed)

        def reverse_handler(_method_id: str, stream: bytes) -> bytes:
            frames = decode_stream(stream)
            rev = [
                stream[f.payload_offset : f.payload_offset + f.payload_length]
                for f in reversed(frames)
            ]
            return pack_batch(rev)

        rt.register_callback("host.reverse_batch", "*", "*", reverse_handler)
        cb_env = rt.invoke("host.reverse_batch", batch_env.envelope_bytes)
        require(
            [f.file_identifier for f in cb_env.frames] == ["$PCE", "$OMM", "$OEM"],
            "Python callback order mismatch",
        )

        wasm_manifest_sha = sha256_hex(inspect_wasm_manifest(minimal_wasm))
        if not wasmedge_available():
            require(
                expect_error(lambda: rt.load_wasm_module("wasm.minimal", minimal_wasm))
                == SdmStatus.WASMEDGE_UNAVAILABLE,
                "expected WASMEDGE_UNAVAILABLE",
            )

        err_bad_id = expect_error(lambda: rt.invoke("sds.echo", bad_id_fb))
        err_truncated = expect_error(lambda: rt.invoke("sds.echo", truncated_stream))
        err_corrupt = expect_error(lambda: rt.invoke("sds.echo", corrupt_vtable_fb))
        err_wrong_schema = expect_error(lambda: rt.invoke("sds.filter_oem", omm_fb))
        err_unknown_method = expect_error(lambda: rt.invoke("sds.does_not_exist", oem_fb))
        tampered = bytearray(oem_echo.envelope_bytes)
        tampered[-1] ^= 0xFF
        err_tampered = expect_error(lambda: rt.invoke("sds.echo", bytes(tampered)))

        print("lang=python")
        print(f"manifest.plugin_id={m.plugin_id}")
        print(f"manifest.version={m.version}")
        print(f"manifest.abi_version={m.abi_version}")
        print(f"manifest.method_count={m.method_count}")
        print(f"field.oem.classification={oem_class}")
        print(f"field.oem.originator={oem_originator}")
        print(f"field.omm.object_name={omm_name}")
        print(f"field.omm.object_id={omm_id}")
        print(f"field.omm.norad_cat_id={omm_norad}")
        print(f"field.pce.catalog_id={pce_cat_id}")
        print(f"field.pce.provider_id={pce_provider}")
        print(f"sha256.oem_echo={sha256_hex(oem_echo.envelope_bytes)}")
        print(f"sha256.oem_payload={oem_echo.payload_sha256_hex}")
        print(f"sha256.omm_echo={sha256_hex(omm_echo.envelope_bytes)}")
        print(f"sha256.omm_payload={omm_echo.payload_sha256_hex}")
        print(f"sha256.pce_echo={sha256_hex(pce_echo.envelope_bytes)}")
        print(f"sha256.pce_payload={pce_echo.payload_sha256_hex}")
        print(f"sha256.batch_normalize={sha256_hex(batch_env.envelope_bytes)}")
        print(f"sha256.batch_payload={batch_env.payload_sha256_hex}")
        print(f"sha256.callback_reverse={sha256_hex(cb_env.envelope_bytes)}")
        print(f"sha256.callback_payload={cb_env.payload_sha256_hex}")
        print(f"sha256.wasm_manifest={wasm_manifest_sha}")
        print(f"err.bad_id={int(err_bad_id)}")
        print(f"err.truncated={int(err_truncated)}")
        print(f"err.corrupt_vtable={int(err_corrupt)}")
        print(f"err.wrong_schema={int(err_wrong_schema)}")
        print(f"err.unknown_method={int(err_unknown_method)}")
        print(f"err.tampered={int(err_tampered)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
