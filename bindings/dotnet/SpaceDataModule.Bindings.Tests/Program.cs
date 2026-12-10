using SpaceDataModule.Bindings;

if (args.Length < 1)
{
    Console.Error.WriteLine("Usage: SpaceDataModule.Bindings.Tests <fixture_dir>");
    return 2;
}

string dir = args[0];

static void Require(bool condition, string message)
{
    if (!condition)
    {
        throw new InvalidOperationException($"ASSERTION FAILED: {message}");
    }
}

static SdmStatus ExpectError(Action action)
{
    try
    {
        action();
    }
    catch (SdmNativeException ex)
    {
        return ex.Status;
    }
    throw new InvalidOperationException("Expected SdmNativeException, but call succeeded.");
}

// 1. NIST SHA-256 vectors via P/Invoke
Require(
    SdmRuntime.Sha256Hex(ReadOnlySpan<byte>.Empty) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "SHA-256 empty mismatch");
Require(
    SdmRuntime.Sha256Hex("abc"u8) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "SHA-256 'abc' mismatch");

byte[] oemFb = File.ReadAllBytes(Path.Combine(dir, "iss.oem.fb"));
byte[] ommFb = File.ReadAllBytes(Path.Combine(dir, "iss.omm.fb"));
byte[] pceFb = File.ReadAllBytes(Path.Combine(dir, "eval.pce.fb"));
byte[] batchStream = File.ReadAllBytes(Path.Combine(dir, "batch_3.stream"));
byte[] badIdFb = File.ReadAllBytes(Path.Combine(dir, "bad_id.fb"));
byte[] truncatedStream = File.ReadAllBytes(Path.Combine(dir, "truncated.stream"));
byte[] corruptVtableFb = File.ReadAllBytes(Path.Combine(dir, "corrupt_vtable.fb"));
byte[] minimalWasm = File.ReadAllBytes(Path.Combine(dir, "minimal.wasm"));

using var runtime = new SdmRuntime();

// 2. Manifest inspection
var manifest = runtime.GetManifest();
Require(manifest.PluginId == "com.digitalarsenal.sdm.native", "manifest plugin_id mismatch");
Require(manifest.Version == "0.15.1", "manifest version mismatch");
Require(manifest.AbiVersion == 1u, "manifest abi_version mismatch");
Require(manifest.MethodCount == 5u, "manifest method_count mismatch");

// 3. $OEM round-trip & field verification
var oemEcho = runtime.Invoke("sds.echo", oemFb);
var oemFilter = runtime.Invoke("sds.filter_oem", oemFb);
Require(oemEcho.EnvelopeBytes.AsSpan().SequenceEqual(oemFilter.EnvelopeBytes), "OEM echo vs filter_oem mismatch");
Require(oemEcho.RecordCount == 1u && oemEcho.PrimaryFileId == "$OEM", "OEM header mismatch");
var oemOutFb = oemEcho.GetFramePayloadSpan(0);
int oemRoot = (int)oemEcho.Frames[0].RootTableOffset;
string oemClass = SdsFlatBufferReader.ReadString(oemOutFb, oemRoot, 4);
double oemVers = SdsFlatBufferReader.ReadFloat64(oemOutFb, oemRoot, 6);
string oemOriginator = SdsFlatBufferReader.ReadString(oemOutFb, oemRoot, 10);
Require(oemClass == "UNCLASSIFIED", "OEM CLASSIFICATION mismatch");
Require(Math.Abs(oemVers - 3.0) < 1e-12, "OEM CCSDS_OEM_VERS mismatch");
Require(oemOriginator == "DIGITAL_ARSENAL", "OEM ORIGINATOR mismatch");

// 4. $OMM round-trip & field verification
var ommEcho = runtime.Invoke("sds.echo", ommFb);
var ommFilter = runtime.Invoke("sds.filter_omm", ommFb);
Require(ommEcho.EnvelopeBytes.AsSpan().SequenceEqual(ommFilter.EnvelopeBytes), "OMM echo vs filter_omm mismatch");
Require(ommEcho.PrimaryFileId == "$OMM", "OMM header mismatch");
var ommOutFb = ommEcho.GetFramePayloadSpan(0);
int ommRoot = (int)ommEcho.Frames[0].RootTableOffset;
string ommName = SdsFlatBufferReader.ReadString(ommOutFb, ommRoot, 10);
string ommId = SdsFlatBufferReader.ReadString(ommOutFb, ommRoot, 12);
string ommCenter = SdsFlatBufferReader.ReadString(ommOutFb, ommRoot, 14);
uint ommNorad = SdsFlatBufferReader.ReadUInt32(ommOutFb, ommRoot, 58);
Require(ommName == "ISS (ZARYA)", "OMM OBJECT_NAME mismatch");
Require(ommId == "1998-067A", "OMM OBJECT_ID mismatch");
Require(ommCenter == "EARTH", "OMM CENTER_NAME mismatch");
Require(ommNorad == 25544u, "OMM NORAD_CAT_ID mismatch");

// 5. $PCE round-trip & nested catalog field verification
var pceEcho = runtime.Invoke("sds.echo", pceFb);
var pceFilter = runtime.Invoke("sds.filter_pce", pceFb);
Require(pceEcho.EnvelopeBytes.AsSpan().SequenceEqual(pceFilter.EnvelopeBytes), "PCE echo vs filter_pce mismatch");
Require(pceEcho.PrimaryFileId == "$PCE", "PCE header mismatch");
var pceOutFb = pceEcho.GetFramePayloadSpan(0);
int pceRoot = (int)pceEcho.Frames[0].RootTableOffset;
int catTable = SdsFlatBufferReader.ReadNestedTableOffset(pceOutFb, pceRoot, 4);
string pceCatId = SdsFlatBufferReader.ReadString(pceOutFb, catTable, 4);
string pceProvider = SdsFlatBufferReader.ReadString(pceOutFb, catTable, 6);
Require(pceCatId == "sdn-pce-bindings-v1", "PCE CATALOG_ID mismatch");
Require(pceProvider == "com.digitalarsenal.sdm.native", "PCE PROVIDER_ID mismatch");

// 6. Multi-record batch framing + normalize_batch
byte[] packedBatch = SdmRuntime.PackBatch([oemFb, ommFb, pceFb]);
Require(packedBatch.AsSpan().SequenceEqual(batchStream), "PackBatch mismatch against batch_3.stream");
var batchEnv = runtime.Invoke("sds.normalize_batch", packedBatch);
Require(batchEnv.RecordCount == 3u && batchEnv.PrimaryFileId == "$MIX", "batch envelope header mismatch");
Require(batchEnv.Frames[0].FileIdentifier == "$OEM", "batch frame 0 mismatch");
Require(batchEnv.Frames[1].FileIdentifier == "$OMM", "batch frame 1 mismatch");
Require(batchEnv.Frames[2].FileIdentifier == "$PCE", "batch frame 2 mismatch");

// 7. Two-way C# host callback registration & invocation
runtime.RegisterCallback("host.reverse_batch", "*", "*", (_, input) =>
{
    var span = input.Span;
    var frames = SdmRuntime.DecodeStream(span);
    var reversed = new List<byte[]>(frames.Count);
    for (int i = frames.Count - 1; i >= 0; i--)
    {
        var f = frames[i];
        reversed.Add(span.Slice((int)f.PayloadOffset, (int)f.PayloadLength).ToArray());
    }
    return SdmRuntime.PackBatch(reversed);
});

var cbEnv = runtime.Invoke("host.reverse_batch", batchEnv.EnvelopeBytes);
Require(cbEnv.RecordCount == 3u, "callback record_count != 3");
Require(cbEnv.Frames[0].FileIdentifier == "$PCE", "callback frame 0 != $PCE");
Require(cbEnv.Frames[1].FileIdentifier == "$OMM", "callback frame 1 != $OMM");
Require(cbEnv.Frames[2].FileIdentifier == "$OEM", "callback frame 2 != $OEM");

// 8. WASM custom section manifest inspection
byte[] wasmManifest = SdmRuntime.InspectWasmManifest(minimalWasm);
string wasmManifestSha = SdmRuntime.Sha256Hex(wasmManifest);
if (!SdmRuntime.IsWasmEdgeAvailable)
{
    var loadErr = ExpectError(() => runtime.LoadWasmModule("wasm.minimal", minimalWasm));
    Require(loadErr == SdmStatus.WasmEdgeUnavailable, "expected WasmEdgeUnavailable");
}

// 9. Negative error refusals
var errBadId = ExpectError(() => runtime.Invoke("sds.echo", badIdFb));
var errTruncated = ExpectError(() => runtime.Invoke("sds.echo", truncatedStream));
var errCorrupt = ExpectError(() => runtime.Invoke("sds.echo", corruptVtableFb));
var errWrongSchema = ExpectError(() => runtime.Invoke("sds.filter_oem", ommFb));
var errUnknownMethod = ExpectError(() => runtime.Invoke("sds.does_not_exist", oemFb));

byte[] tampered = (byte[])oemEcho.EnvelopeBytes.Clone();
tampered[^1] ^= 0xFF;
var errTampered = ExpectError(() => runtime.Invoke("sds.echo", tampered));

Require(errBadId == SdmStatus.BadFileIdentifier, "bad_id error mismatch");
Require(errTruncated == SdmStatus.TruncatedFrame, "truncated error mismatch");
Require(errCorrupt == SdmStatus.BadFlatBuffer, "corrupt error mismatch");
Require(errWrongSchema == SdmStatus.BadFileIdentifier, "wrong_schema error mismatch");
Require(errUnknownMethod == SdmStatus.MethodNotFound, "unknown_method error mismatch");
Require(errTampered == SdmStatus.ChecksumMismatch, "tampered error mismatch");

// Emit deterministic parity report
Console.WriteLine("lang=dotnet");
Console.WriteLine($"manifest.plugin_id={manifest.PluginId}");
Console.WriteLine($"manifest.version={manifest.Version}");
Console.WriteLine($"manifest.abi_version={manifest.AbiVersion}");
Console.WriteLine($"manifest.method_count={manifest.MethodCount}");
Console.WriteLine($"field.oem.classification={oemClass}");
Console.WriteLine($"field.oem.originator={oemOriginator}");
Console.WriteLine($"field.omm.object_name={ommName}");
Console.WriteLine($"field.omm.object_id={ommId}");
Console.WriteLine($"field.omm.norad_cat_id={ommNorad}");
Console.WriteLine($"field.pce.catalog_id={pceCatId}");
Console.WriteLine($"field.pce.provider_id={pceProvider}");
Console.WriteLine($"sha256.oem_echo={SdmRuntime.Sha256Hex(oemEcho.EnvelopeBytes)}");
Console.WriteLine($"sha256.oem_payload={oemEcho.PayloadSha256Hex}");
Console.WriteLine($"sha256.omm_echo={SdmRuntime.Sha256Hex(ommEcho.EnvelopeBytes)}");
Console.WriteLine($"sha256.omm_payload={ommEcho.PayloadSha256Hex}");
Console.WriteLine($"sha256.pce_echo={SdmRuntime.Sha256Hex(pceEcho.EnvelopeBytes)}");
Console.WriteLine($"sha256.pce_payload={pceEcho.PayloadSha256Hex}");
Console.WriteLine($"sha256.batch_normalize={SdmRuntime.Sha256Hex(batchEnv.EnvelopeBytes)}");
Console.WriteLine($"sha256.batch_payload={batchEnv.PayloadSha256Hex}");
Console.WriteLine($"sha256.callback_reverse={SdmRuntime.Sha256Hex(cbEnv.EnvelopeBytes)}");
Console.WriteLine($"sha256.callback_payload={cbEnv.PayloadSha256Hex}");
Console.WriteLine($"sha256.wasm_manifest={wasmManifestSha}");
Console.WriteLine($"err.bad_id={(int)errBadId}");
Console.WriteLine($"err.truncated={(int)errTruncated}");
Console.WriteLine($"err.corrupt_vtable={(int)errCorrupt}");
Console.WriteLine($"err.wrong_schema={(int)errWrongSchema}");
Console.WriteLine($"err.unknown_method={(int)errUnknownMethod}");
Console.WriteLine($"err.tampered={(int)errTampered}");
return 0;
