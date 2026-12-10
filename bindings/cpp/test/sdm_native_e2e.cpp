#include "sdm_cpp.hpp"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

std::vector<uint8_t> read_file_bytes(const std::string& path) {
  std::ifstream ifs(path, std::ios::binary | std::ios::ate);
  if (!ifs) {
    throw std::runtime_error("Failed to open fixture: " + path);
  }
  const auto size = ifs.tellg();
  if (size < 0) {
    throw std::runtime_error("Failed to size fixture: " + path);
  }
  std::vector<uint8_t> buf(static_cast<size_t>(size));
  ifs.seekg(0, std::ios::beg);
  if (size > 0 && !ifs.read(reinterpret_cast<char*>(buf.data()), size)) {
    throw std::runtime_error("Failed to read fixture: " + path);
  }
  return buf;
}

std::string read_fb_string(const std::vector<uint8_t>& fb, uint32_t table_offset, uint16_t slot) {
  size_t len = 0;
  sdm_status_t st = sdm_fb_read_string(fb.data(), fb.size(), table_offset, slot, nullptr, 0, &len);
  if (st != SDM_OK) {
    throw sdm::Error(st, "sdm_fb_read_string size probe failed");
  }
  std::string out(len, '\0');
  std::vector<char> buf(len + 1, '\0');
  st = sdm_fb_read_string(fb.data(), fb.size(), table_offset, slot, buf.data(), buf.size(), &len);
  if (st != SDM_OK) {
    throw sdm::Error(st, "sdm_fb_read_string read failed");
  }
  out.assign(buf.data(), len);
  return out;
}

double read_fb_f64(const std::vector<uint8_t>& fb, uint32_t table_offset, uint16_t slot) {
  double val = 0.0;
  sdm_status_t st = sdm_fb_read_f64(fb.data(), fb.size(), table_offset, slot, &val);
  if (st != SDM_OK) {
    throw sdm::Error(st, "sdm_fb_read_f64 failed");
  }
  return val;
}

uint32_t read_fb_u32(const std::vector<uint8_t>& fb, uint32_t table_offset, uint16_t slot) {
  uint32_t val = 0;
  sdm_status_t st = sdm_fb_read_u32(fb.data(), fb.size(), table_offset, slot, &val);
  if (st != SDM_OK) {
    throw sdm::Error(st, "sdm_fb_read_u32 failed");
  }
  return val;
}

uint32_t read_fb_table(const std::vector<uint8_t>& fb, uint32_t table_offset, uint16_t slot) {
  uint32_t nested = 0;
  sdm_status_t st = sdm_fb_read_table_offset(fb.data(), fb.size(), table_offset, slot, &nested);
  if (st != SDM_OK) {
    throw sdm::Error(st, "sdm_fb_read_table_offset failed");
  }
  return nested;
}

std::vector<uint8_t> extract_frame_payload(const sdm::Envelope& env, size_t index) {
  const auto& f = env.frames.at(index);
  return std::vector<uint8_t>(
      env.payload_bytes.begin() + f.payload_offset,
      env.payload_bytes.begin() + f.payload_offset + f.payload_length);
}

void require_true(bool cond, const std::string& msg) {
  if (!cond) {
    throw std::runtime_error("ASSERTION FAILED: " + msg);
  }
}

sdm_status_t expect_error(const std::function<void()>& fn) {
  try {
    fn();
  } catch (const sdm::Error& err) {
    return err.status();
  }
  throw std::runtime_error("Expected sdm::Error but call succeeded");
}

}  // namespace

int main(int argc, char** argv) {
  try {
    if (argc < 2) {
      std::cerr << "Usage: sdm_native_e2e <fixture_dir>\n";
      return 2;
    }
    const std::string dir = argv[1];

    /* 1. FIPS 180-4 SHA-256 verification */
    {
      const std::string empty_hex = sdm::sha256_hex(nullptr, 0);
      require_true(
          empty_hex == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          "SHA-256 empty vector mismatch");
      const uint8_t abc[3] = {'a', 'b', 'c'};
      const std::string abc_hex = sdm::sha256_hex(abc, 3);
      require_true(
          abc_hex == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
          "SHA-256 'abc' vector mismatch");
    }

    const auto oem_fb = read_file_bytes(dir + "/iss.oem.fb");
    const auto omm_fb = read_file_bytes(dir + "/iss.omm.fb");
    const auto pce_fb = read_file_bytes(dir + "/eval.pce.fb");
    const auto batch_stream = read_file_bytes(dir + "/batch_3.stream");
    const auto bad_id_fb = read_file_bytes(dir + "/bad_id.fb");
    const auto truncated_stream = read_file_bytes(dir + "/truncated.stream");
    const auto corrupt_vtable_fb = read_file_bytes(dir + "/corrupt_vtable.fb");
    const auto minimal_wasm = read_file_bytes(dir + "/minimal.wasm");

    sdm::Runtime rt;
    const auto manifest = rt.manifest();
    require_true(manifest.plugin_id == "com.digitalarsenal.sdm.native", "manifest plugin_id mismatch");
    require_true(manifest.version == "0.15.1", "manifest version mismatch");
    require_true(manifest.abi_version == 1U, "manifest abi_version mismatch");
    require_true(manifest.method_count == 5U, "manifest method_count mismatch");

    /* 2. $OEM round-trip + field verification */
    const auto oem_echo = rt.invoke("sds.echo", oem_fb);
    const auto oem_filter = rt.invoke("sds.filter_oem", oem_fb);
    require_true(oem_echo.envelope_bytes == oem_filter.envelope_bytes, "OEM echo vs filter_oem mismatch");
    require_true(oem_echo.record_count == 1U, "OEM record_count != 1");
    require_true(oem_echo.primary_file_id == "$OEM", "OEM primary_file_id mismatch");
    const auto oem_out_fb = extract_frame_payload(oem_echo, 0);
    const uint32_t oem_root = oem_echo.frames[0].root_table_offset;
    const std::string oem_class = read_fb_string(oem_out_fb, oem_root, 4);
    const double oem_vers = read_fb_f64(oem_out_fb, oem_root, 6);
    const std::string oem_originator = read_fb_string(oem_out_fb, oem_root, 10);
    require_true(oem_class == "UNCLASSIFIED", "OEM CLASSIFICATION mismatch");
    require_true(std::fabs(oem_vers - 3.0) < 1e-12, "OEM CCSDS_OEM_VERS mismatch");
    require_true(oem_originator == "DIGITAL_ARSENAL", "OEM ORIGINATOR mismatch");

    /* 3. $OMM round-trip + field verification */
    const auto omm_echo = rt.invoke("sds.echo", omm_fb);
    const auto omm_filter = rt.invoke("sds.filter_omm", omm_fb);
    require_true(omm_echo.envelope_bytes == omm_filter.envelope_bytes, "OMM echo vs filter_omm mismatch");
    require_true(omm_echo.primary_file_id == "$OMM", "OMM primary_file_id mismatch");
    const auto omm_out_fb = extract_frame_payload(omm_echo, 0);
    const uint32_t omm_root = omm_echo.frames[0].root_table_offset;
    const std::string omm_name = read_fb_string(omm_out_fb, omm_root, 10);
    const std::string omm_id = read_fb_string(omm_out_fb, omm_root, 12);
    const std::string omm_center = read_fb_string(omm_out_fb, omm_root, 14);
    const uint32_t omm_norad = read_fb_u32(omm_out_fb, omm_root, 58);
    require_true(omm_name == "ISS (ZARYA)", "OMM OBJECT_NAME mismatch");
    require_true(omm_id == "1998-067A", "OMM OBJECT_ID mismatch");
    require_true(omm_center == "EARTH", "OMM CENTER_NAME mismatch");
    require_true(omm_norad == 25544U, "OMM NORAD_CAT_ID mismatch");

    /* 4. $PCE round-trip + nested catalog field verification */
    const auto pce_echo = rt.invoke("sds.echo", pce_fb);
    const auto pce_filter = rt.invoke("sds.filter_pce", pce_fb);
    require_true(pce_echo.envelope_bytes == pce_filter.envelope_bytes, "PCE echo vs filter_pce mismatch");
    require_true(pce_echo.primary_file_id == "$PCE", "PCE primary_file_id mismatch");
    const auto pce_out_fb = extract_frame_payload(pce_echo, 0);
    const uint32_t pce_root = pce_echo.frames[0].root_table_offset;
    const uint32_t cat_table = read_fb_table(pce_out_fb, pce_root, 4);
    const std::string pce_cat_id = read_fb_string(pce_out_fb, cat_table, 4);
    const std::string pce_provider = read_fb_string(pce_out_fb, cat_table, 6);
    require_true(pce_cat_id == "sdn-pce-bindings-v1", "PCE CATALOG_ID mismatch");
    require_true(pce_provider == "com.digitalarsenal.sdm.native", "PCE PROVIDER_ID mismatch");

    /* 5. Multi-record batch framing + normalize_batch */
    const auto packed_batch = sdm::frame_encode_batch({oem_fb, omm_fb, pce_fb});
    require_true(packed_batch == batch_stream, "packed batch differs from fixture batch_3.stream");
    const auto batch_env = rt.invoke("sds.normalize_batch", packed_batch);
    require_true(batch_env.record_count == 3U, "batch record_count != 3");
    require_true(batch_env.primary_file_id == "$MIX", "batch primary_file_id != $MIX");
    require_true(batch_env.frames[0].file_identifier == "$OEM", "batch frame 0 != $OEM");
    require_true(batch_env.frames[1].file_identifier == "$OMM", "batch frame 1 != $OMM");
    require_true(batch_env.frames[2].file_identifier == "$PCE", "batch frame 2 != $PCE");

    /* 6. Two-way host callback registration & invocation (reverses frame order) */
    rt.register_callback(
        "host.reverse_batch",
        "*",
        "*",
        [](std::string_view, const uint8_t* input_bytes, size_t input_len) -> std::vector<uint8_t> {
          auto frames = sdm::frame_decode_stream(input_bytes, input_len);
          std::vector<std::vector<uint8_t>> reversed;
          reversed.reserve(frames.size());
          for (size_t i = frames.size(); i > 0; --i) {
            const auto& f = frames[i - 1];
            reversed.emplace_back(
                input_bytes + f.payload_offset,
                input_bytes + f.payload_offset + f.payload_length);
          }
          return sdm::frame_encode_batch(reversed);
        });
    const auto cb_env = rt.invoke("host.reverse_batch", batch_env.envelope_bytes);
    require_true(cb_env.record_count == 3U, "callback record_count != 3");
    require_true(cb_env.frames[0].file_identifier == "$PCE", "callback frame 0 != $PCE");
    require_true(cb_env.frames[1].file_identifier == "$OMM", "callback frame 1 != $OMM");
    require_true(cb_env.frames[2].file_identifier == "$OEM", "callback frame 2 != $OEM");

    /* 7. WASM custom section manifest inspection */
    uint8_t* wasm_manifest_ptr = nullptr;
    size_t wasm_manifest_len = 0;
    sdm_status_t wasm_inspect_st = sdm_inspect_wasm_manifest(
        minimal_wasm.data(),
        minimal_wasm.size(),
        &wasm_manifest_ptr,
        &wasm_manifest_len);
    require_true(wasm_inspect_st == SDM_OK && wasm_manifest_ptr != nullptr && wasm_manifest_len > 0,
                 "sdm_inspect_wasm_manifest failed");
    const std::string wasm_manifest_sha = sdm::sha256_hex(wasm_manifest_ptr, wasm_manifest_len);
    sdm_free(wasm_manifest_ptr);

    if (!sdm::Runtime::wasmedge_available()) {
      const sdm_status_t load_st = expect_error([&] {
        rt.load_wasm_module("wasm.minimal", minimal_wasm.data(), minimal_wasm.size());
      });
      require_true(load_st == SDM_ERR_WASMEDGE_UNAVAILABLE, "expected SDM_ERR_WASMEDGE_UNAVAILABLE");
    }

    /* 8. Negative error refusals */
    const sdm_status_t err_bad_id = expect_error([&] { rt.invoke("sds.echo", bad_id_fb); });
    const sdm_status_t err_truncated = expect_error([&] { rt.invoke("sds.echo", truncated_stream); });
    const sdm_status_t err_corrupt = expect_error([&] { rt.invoke("sds.echo", corrupt_vtable_fb); });
    const sdm_status_t err_wrong_schema = expect_error([&] { rt.invoke("sds.filter_oem", omm_fb); });
    const sdm_status_t err_unknown_method = expect_error([&] { rt.invoke("sds.does_not_exist", oem_fb); });

    std::vector<uint8_t> tampered = oem_echo.envelope_bytes;
    tampered.back() ^= 0xFFU;
    const sdm_status_t err_tampered = expect_error([&] { rt.invoke("sds.echo", tampered); });

    require_true(err_bad_id == SDM_ERR_BAD_FILE_IDENTIFIER, "bad_id wrong error code");
    require_true(err_truncated == SDM_ERR_TRUNCATED_FRAME, "truncated wrong error code");
    require_true(err_corrupt == SDM_ERR_BAD_FLATBUFFER, "corrupt wrong error code");
    require_true(err_wrong_schema == SDM_ERR_BAD_FILE_IDENTIFIER, "wrong_schema wrong error code");
    require_true(err_unknown_method == SDM_ERR_METHOD_NOT_FOUND, "unknown_method wrong error code");
    require_true(err_tampered == SDM_ERR_CHECKSUM_MISMATCH, "tampered wrong error code");

    /* Emit deterministic parity report */
    std::cout << "lang=cpp\n";
    std::cout << "manifest.plugin_id=" << manifest.plugin_id << "\n";
    std::cout << "manifest.version=" << manifest.version << "\n";
    std::cout << "manifest.abi_version=" << manifest.abi_version << "\n";
    std::cout << "manifest.method_count=" << manifest.method_count << "\n";
    std::cout << "field.oem.classification=" << oem_class << "\n";
    std::cout << "field.oem.originator=" << oem_originator << "\n";
    std::cout << "field.omm.object_name=" << omm_name << "\n";
    std::cout << "field.omm.object_id=" << omm_id << "\n";
    std::cout << "field.omm.norad_cat_id=" << omm_norad << "\n";
    std::cout << "field.pce.catalog_id=" << pce_cat_id << "\n";
    std::cout << "field.pce.provider_id=" << pce_provider << "\n";
    std::cout << "sha256.oem_echo=" << sdm::sha256_hex(oem_echo.envelope_bytes) << "\n";
    std::cout << "sha256.oem_payload=" << oem_echo.payload_sha256_hex << "\n";
    std::cout << "sha256.omm_echo=" << sdm::sha256_hex(omm_echo.envelope_bytes) << "\n";
    std::cout << "sha256.omm_payload=" << omm_echo.payload_sha256_hex << "\n";
    std::cout << "sha256.pce_echo=" << sdm::sha256_hex(pce_echo.envelope_bytes) << "\n";
    std::cout << "sha256.pce_payload=" << pce_echo.payload_sha256_hex << "\n";
    std::cout << "sha256.batch_normalize=" << sdm::sha256_hex(batch_env.envelope_bytes) << "\n";
    std::cout << "sha256.batch_payload=" << batch_env.payload_sha256_hex << "\n";
    std::cout << "sha256.callback_reverse=" << sdm::sha256_hex(cb_env.envelope_bytes) << "\n";
    std::cout << "sha256.callback_payload=" << cb_env.payload_sha256_hex << "\n";
    std::cout << "sha256.wasm_manifest=" << wasm_manifest_sha << "\n";
    std::cout << "err.bad_id=" << static_cast<int>(err_bad_id) << "\n";
    std::cout << "err.truncated=" << static_cast<int>(err_truncated) << "\n";
    std::cout << "err.corrupt_vtable=" << static_cast<int>(err_corrupt) << "\n";
    std::cout << "err.wrong_schema=" << static_cast<int>(err_wrong_schema) << "\n";
    std::cout << "err.unknown_method=" << static_cast<int>(err_unknown_method) << "\n";
    std::cout << "err.tampered=" << static_cast<int>(err_tampered) << "\n";
    return 0;
  } catch (const std::exception& ex) {
    std::cerr << "CPP E2E ERROR: " << ex.what() << "\n";
    return 1;
  }
}
