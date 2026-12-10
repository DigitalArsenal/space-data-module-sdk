package org.spacedatastandards.sdm;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public final class SdmBindingsE2ETest {
    private static void require(boolean cond, String message) {
        if (!cond) {
            throw new AssertionError("ASSERTION FAILED: " + message);
        }
    }

    private static SdmStatus expectError(Runnable action) {
        try {
            action.run();
        } catch (SdmException ex) {
            return ex.status();
        }
        throw new AssertionError("Expected SdmException, but call succeeded.");
    }

    public static void main(String[] args) throws Exception {
        if (args.length < 1) {
            System.err.println("Usage: SdmBindingsE2ETest <fixture_dir>");
            System.exit(2);
        }
        Path dir = Path.of(args[0]);

        // 1. FIPS 180-4 SHA-256 verification via FFM
        require(
                SdmRuntime.sha256Hex(new byte[0])
                        .equals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
                "SHA-256 empty vector mismatch");
        require(
                SdmRuntime.sha256Hex("abc".getBytes(StandardCharsets.US_ASCII))
                        .equals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
                "SHA-256 'abc' vector mismatch");

        byte[] oemFb = Files.readAllBytes(dir.resolve("iss.oem.fb"));
        byte[] ommFb = Files.readAllBytes(dir.resolve("iss.omm.fb"));
        byte[] pceFb = Files.readAllBytes(dir.resolve("eval.pce.fb"));
        byte[] batchStream = Files.readAllBytes(dir.resolve("batch_3.stream"));
        byte[] badIdFb = Files.readAllBytes(dir.resolve("bad_id.fb"));
        byte[] truncatedStream = Files.readAllBytes(dir.resolve("truncated.stream"));
        byte[] corruptVtableFb = Files.readAllBytes(dir.resolve("corrupt_vtable.fb"));
        byte[] minimalWasm = Files.readAllBytes(dir.resolve("minimal.wasm"));

        try (SdmRuntime runtime = new SdmRuntime()) {
            // 2. Manifest inspection
            SdmManifest manifest = runtime.getManifest();
            require(manifest.pluginId().equals("com.digitalarsenal.sdm.native"), "manifest plugin_id mismatch");
            require(manifest.version().equals("0.15.1"), "manifest version mismatch");
            require(manifest.abiVersion() == 1, "manifest abi_version mismatch");
            require(manifest.methodCount() == 5, "manifest method_count mismatch");

            // 3. $OEM round-trip & field verification
            SdmEnvelope oemEcho = runtime.invoke("sds.echo", oemFb);
            SdmEnvelope oemFilter = runtime.invoke("sds.filter_oem", oemFb);
            require(Arrays.equals(oemEcho.envelopeBytes(), oemFilter.envelopeBytes()), "OEM echo vs filter_oem mismatch");
            require(oemEcho.recordCount() == 1 && oemEcho.primaryFileId().equals("$OEM"), "OEM header mismatch");
            byte[] oemOutFb = oemEcho.framePayload(0);
            int oemRoot = oemEcho.frames().get(0).rootTableOffset();
            String oemClass = SdsFlatBufferReader.readString(oemOutFb, oemRoot, 4);
            double oemVers = SdsFlatBufferReader.readFloat64(oemOutFb, oemRoot, 6);
            String oemOriginator = SdsFlatBufferReader.readString(oemOutFb, oemRoot, 10);
            require(oemClass.equals("UNCLASSIFIED"), "OEM CLASSIFICATION mismatch");
            require(Math.abs(oemVers - 3.0) < 1e-12, "OEM CCSDS_OEM_VERS mismatch");
            require(oemOriginator.equals("DIGITAL_ARSENAL"), "OEM ORIGINATOR mismatch");

            // 4. $OMM round-trip & field verification
            SdmEnvelope ommEcho = runtime.invoke("sds.echo", ommFb);
            SdmEnvelope ommFilter = runtime.invoke("sds.filter_omm", ommFb);
            require(Arrays.equals(ommEcho.envelopeBytes(), ommFilter.envelopeBytes()), "OMM echo vs filter_omm mismatch");
            require(ommEcho.primaryFileId().equals("$OMM"), "OMM header mismatch");
            byte[] ommOutFb = ommEcho.framePayload(0);
            int ommRoot = ommEcho.frames().get(0).rootTableOffset();
            String ommName = SdsFlatBufferReader.readString(ommOutFb, ommRoot, 10);
            String ommId = SdsFlatBufferReader.readString(ommOutFb, ommRoot, 12);
            String ommCenter = SdsFlatBufferReader.readString(ommOutFb, ommRoot, 14);
            long ommNorad = SdsFlatBufferReader.readUInt32(ommOutFb, ommRoot, 58);
            require(ommName.equals("ISS (ZARYA)"), "OMM OBJECT_NAME mismatch");
            require(ommId.equals("1998-067A"), "OMM OBJECT_ID mismatch");
            require(ommCenter.equals("EARTH"), "OMM CENTER_NAME mismatch");
            require(ommNorad == 25544L, "OMM NORAD_CAT_ID mismatch");

            // 5. $PCE round-trip & nested catalog field verification
            SdmEnvelope pceEcho = runtime.invoke("sds.echo", pceFb);
            SdmEnvelope pceFilter = runtime.invoke("sds.filter_pce", pceFb);
            require(Arrays.equals(pceEcho.envelopeBytes(), pceFilter.envelopeBytes()), "PCE echo vs filter_pce mismatch");
            require(pceEcho.primaryFileId().equals("$PCE"), "PCE header mismatch");
            byte[] pceOutFb = pceEcho.framePayload(0);
            int pceRoot = pceEcho.frames().get(0).rootTableOffset();
            int catTable = SdsFlatBufferReader.readNestedTableOffset(pceOutFb, pceRoot, 4);
            String pceCatId = SdsFlatBufferReader.readString(pceOutFb, catTable, 4);
            String pceProvider = SdsFlatBufferReader.readString(pceOutFb, catTable, 6);
            require(pceCatId.equals("sdn-pce-bindings-v1"), "PCE CATALOG_ID mismatch");
            require(pceProvider.equals("com.digitalarsenal.sdm.native"), "PCE PROVIDER_ID mismatch");

            // 6. Multi-record batch framing + normalize_batch
            byte[] packedBatch = SdmRuntime.packBatch(List.of(oemFb, ommFb, pceFb));
            require(Arrays.equals(packedBatch, batchStream), "packBatch mismatch against batch_3.stream");
            SdmEnvelope batchEnv = runtime.invoke("sds.normalize_batch", packedBatch);
            require(batchEnv.recordCount() == 3 && batchEnv.primaryFileId().equals("$MIX"), "batch header mismatch");
            require(batchEnv.frames().get(0).fileIdentifier().equals("$OEM"), "batch frame 0 mismatch");
            require(batchEnv.frames().get(1).fileIdentifier().equals("$OMM"), "batch frame 1 mismatch");
            require(batchEnv.frames().get(2).fileIdentifier().equals("$PCE"), "batch frame 2 mismatch");

            // 7. Two-way Java FFM upcall callback registration & invocation
            runtime.registerCallback("host.reverse_batch", "*", "*", (methodId, input) -> {
                List<SdmFrameInfo> frames = SdmRuntime.decodeStream(input);
                List<byte[]> reversed = new ArrayList<>(frames.size());
                for (int i = frames.size() - 1; i >= 0; i--) {
                    SdmFrameInfo f = frames.get(i);
                    reversed.add(Arrays.copyOfRange(input, f.payloadOffset(), f.payloadOffset() + f.payloadLength()));
                }
                return SdmRuntime.packBatch(reversed);
            });

            SdmEnvelope cbEnv = runtime.invoke("host.reverse_batch", batchEnv.envelopeBytes());
            require(cbEnv.recordCount() == 3, "callback record_count != 3");
            require(cbEnv.frames().get(0).fileIdentifier().equals("$PCE"), "callback frame 0 != $PCE");
            require(cbEnv.frames().get(1).fileIdentifier().equals("$OMM"), "callback frame 1 != $OMM");
            require(cbEnv.frames().get(2).fileIdentifier().equals("$OEM"), "callback frame 2 != $OEM");

            // 8. WASM custom section manifest inspection
            byte[] wasmManifest = SdmRuntime.inspectWasmManifest(minimalWasm);
            String wasmManifestSha = SdmRuntime.sha256Hex(wasmManifest);
            if (!SdmRuntime.isWasmEdgeAvailable()) {
                SdmStatus loadErr = expectError(() -> runtime.loadWasmModule("wasm.minimal", minimalWasm));
                require(loadErr == SdmStatus.WASMEDGE_UNAVAILABLE, "expected WASMEDGE_UNAVAILABLE");
            }

            // 9. Negative error refusals
            SdmStatus errBadId = expectError(() -> runtime.invoke("sds.echo", badIdFb));
            SdmStatus errTruncated = expectError(() -> runtime.invoke("sds.echo", truncatedStream));
            SdmStatus errCorrupt = expectError(() -> runtime.invoke("sds.echo", corruptVtableFb));
            SdmStatus errWrongSchema = expectError(() -> runtime.invoke("sds.filter_oem", ommFb));
            SdmStatus errUnknownMethod = expectError(() -> runtime.invoke("sds.does_not_exist", oemFb));

            byte[] tampered = Arrays.copyOf(oemEcho.envelopeBytes(), oemEcho.envelopeBytes().length);
            tampered[tampered.length - 1] ^= (byte) 0xFF;
            SdmStatus errTampered = expectError(() -> runtime.invoke("sds.echo", tampered));

            require(errBadId == SdmStatus.BAD_FILE_IDENTIFIER, "bad_id error mismatch");
            require(errTruncated == SdmStatus.TRUNCATED_FRAME, "truncated error mismatch");
            require(errCorrupt == SdmStatus.BAD_FLATBUFFER, "corrupt error mismatch");
            require(errWrongSchema == SdmStatus.BAD_FILE_IDENTIFIER, "wrong_schema error mismatch");
            require(errUnknownMethod == SdmStatus.METHOD_NOT_FOUND, "unknown_method error mismatch");
            require(errTampered == SdmStatus.CHECKSUM_MISMATCH, "tampered error mismatch");

            // Emit deterministic parity report
            System.out.println("lang=java");
            System.out.println("manifest.plugin_id=" + manifest.pluginId());
            System.out.println("manifest.version=" + manifest.version());
            System.out.println("manifest.abi_version=" + manifest.abiVersion());
            System.out.println("manifest.method_count=" + manifest.methodCount());
            System.out.println("field.oem.classification=" + oemClass);
            System.out.println("field.oem.originator=" + oemOriginator);
            System.out.println("field.omm.object_name=" + ommName);
            System.out.println("field.omm.object_id=" + ommId);
            System.out.println("field.omm.norad_cat_id=" + ommNorad);
            System.out.println("field.pce.catalog_id=" + pceCatId);
            System.out.println("field.pce.provider_id=" + pceProvider);
            System.out.println("sha256.oem_echo=" + SdmRuntime.sha256Hex(oemEcho.envelopeBytes()));
            System.out.println("sha256.oem_payload=" + oemEcho.payloadSha256Hex());
            System.out.println("sha256.omm_echo=" + SdmRuntime.sha256Hex(ommEcho.envelopeBytes()));
            System.out.println("sha256.omm_payload=" + ommEcho.payloadSha256Hex());
            System.out.println("sha256.pce_echo=" + SdmRuntime.sha256Hex(pceEcho.envelopeBytes()));
            System.out.println("sha256.pce_payload=" + pceEcho.payloadSha256Hex());
            System.out.println("sha256.batch_normalize=" + SdmRuntime.sha256Hex(batchEnv.envelopeBytes()));
            System.out.println("sha256.batch_payload=" + batchEnv.payloadSha256Hex());
            System.out.println("sha256.callback_reverse=" + SdmRuntime.sha256Hex(cbEnv.envelopeBytes()));
            System.out.println("sha256.callback_payload=" + cbEnv.payloadSha256Hex());
            System.out.println("sha256.wasm_manifest=" + wasmManifestSha);
            System.out.println("err.bad_id=" + errBadId.code());
            System.out.println("err.truncated=" + errTruncated.code());
            System.out.println("err.corrupt_vtable=" + errCorrupt.code());
            System.out.println("err.wrong_schema=" + errWrongSchema.code());
            System.out.println("err.unknown_method=" + errUnknownMethod.code());
            System.out.println("err.tampered=" + errTampered.code());
        }
    }
}
