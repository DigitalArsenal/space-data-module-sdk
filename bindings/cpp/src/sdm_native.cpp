#include "sdm_c_api.h"
#include "sdm_sha256.hpp"
#include "sdm_wasmedge_adapter.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace {

static_assert(sizeof(sdm_frame_info_t) == 56, "sdm_frame_info_t ABI layout must be 56 bytes");
static_assert(sizeof(sdm_method_descriptor_t) == 88, "sdm_method_descriptor_t ABI layout must be 88 bytes");
static_assert(sizeof(sdm_manifest_info_t) == 328, "sdm_manifest_info_t ABI layout must be 328 bytes");
static_assert(sizeof(sdm_envelope_header_t) == 64, "sdm_envelope_header_t ABI layout must be 64 bytes");

inline uint16_t read_u16_le(const uint8_t* p) noexcept {
  return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

inline uint32_t read_u32_le(const uint8_t* p) noexcept {
  return static_cast<uint32_t>(p[0]) |
         (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) |
         (static_cast<uint32_t>(p[3]) << 24);
}

inline int32_t read_i32_le(const uint8_t* p) noexcept {
  return static_cast<int32_t>(read_u32_le(p));
}

inline void write_u16_le(uint8_t* p, uint16_t v) noexcept {
  p[0] = static_cast<uint8_t>(v & 0xFFU);
  p[1] = static_cast<uint8_t>((v >> 8) & 0xFFU);
}

inline void write_u32_le(uint8_t* p, uint32_t v) noexcept {
  p[0] = static_cast<uint8_t>(v & 0xFFU);
  p[1] = static_cast<uint8_t>((v >> 8) & 0xFFU);
  p[2] = static_cast<uint8_t>((v >> 16) & 0xFFU);
  p[3] = static_cast<uint8_t>((v >> 24) & 0xFFU);
}

inline void copy_cstr_zero_pad(char* dst, size_t cap, const char* src) noexcept {
  std::memset(dst, 0, cap);
  if (!src || cap == 0) {
    return;
  }
  const size_t n = std::min(cap - 1, std::strlen(src));
  std::memcpy(dst, src, n);
}

bool is_valid_sds_file_id_bytes(const uint8_t id[4]) noexcept {
  if (id[0] != static_cast<uint8_t>('$')) {
    return false;
  }
  for (int i = 1; i < 4; ++i) {
    const unsigned char ch = id[i];
    const bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_';
    if (!ok) {
      return false;
    }
  }
  return true;
}

bool is_valid_file_id_pattern(const char* pattern) noexcept {
  if (!pattern || pattern[0] == '\0') {
    return false;
  }
  if (std::strcmp(pattern, "*") == 0) {
    return true;
  }
  if (std::strlen(pattern) != 4) {
    return false;
  }
  uint8_t raw[4];
  std::memcpy(raw, pattern, 4);
  return is_valid_sds_file_id_bytes(raw);
}

sdm_status_t verify_flatbuffer_table(const uint8_t* fb, size_t fb_len, uint32_t table_offset) noexcept {
  if (!fb || fb_len < 12) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  if (table_offset < 8 || static_cast<size_t>(table_offset) + 4 > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  const int32_t vtable_soffset = read_i32_le(fb + table_offset);
  const int64_t vtable_pos = static_cast<int64_t>(table_offset) - static_cast<int64_t>(vtable_soffset);
  if (vtable_pos < 8 || static_cast<size_t>(vtable_pos) + 4 > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  const uint16_t vtable_size = read_u16_le(fb + vtable_pos);
  const uint16_t table_size = read_u16_le(fb + vtable_pos + 2);
  if (vtable_size < 4 || (vtable_size % 2U) != 0 ||
      static_cast<size_t>(vtable_pos) + vtable_size > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  if (table_size < 4 || static_cast<size_t>(table_offset) + table_size > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  for (uint16_t off = 4; off < vtable_size; off = static_cast<uint16_t>(off + 2U)) {
    const uint16_t field_off = read_u16_le(fb + vtable_pos + off);
    if (field_off != 0 && field_off >= table_size) {
      return SDM_ERR_BAD_FLATBUFFER;
    }
  }
  return SDM_OK;
}

sdm_status_t lookup_field_offset(
    const uint8_t* fb,
    size_t fb_len,
    uint32_t table_offset,
    uint16_t vtable_slot,
    uint32_t& field_pos_out) noexcept {
  sdm_status_t st = verify_flatbuffer_table(fb, fb_len, table_offset);
  if (st != SDM_OK) {
    return st;
  }
  if (vtable_slot < 4 || (vtable_slot % 2U) != 0) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  const int32_t vtable_soffset = read_i32_le(fb + table_offset);
  const size_t vtable_pos = static_cast<size_t>(static_cast<int64_t>(table_offset) - static_cast<int64_t>(vtable_soffset));
  const uint16_t vtable_size = read_u16_le(fb + vtable_pos);
  if (vtable_slot >= vtable_size) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  const uint16_t rel = read_u16_le(fb + vtable_pos + vtable_slot);
  if (rel == 0) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  field_pos_out = table_offset + rel;
  return SDM_OK;
}

sdm_status_t verify_single_sds_fb(
    const uint8_t* fb,
    size_t fb_len,
    const char* expected_file_id,
    sdm_frame_info_t* out_info) noexcept {
  if (!fb || fb_len < 12) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  if (!is_valid_sds_file_id_bytes(fb + 4)) {
    return SDM_ERR_BAD_FILE_IDENTIFIER;
  }
  if (expected_file_id && expected_file_id[0] != '\0' && std::strcmp(expected_file_id, "*") != 0) {
    if (std::strlen(expected_file_id) != 4 || std::memcmp(fb + 4, expected_file_id, 4) != 0) {
      return SDM_ERR_BAD_FILE_IDENTIFIER;
    }
  }
  const uint32_t root_offset = read_u32_le(fb);
  sdm_status_t st = verify_flatbuffer_table(fb, fb_len, root_offset);
  if (st != SDM_OK) {
    return st;
  }
  if (out_info) {
    std::memset(out_info, 0, sizeof(*out_info));
    out_info->frame_offset = 0;
    out_info->payload_offset = 0;
    out_info->payload_length = static_cast<uint32_t>(fb_len);
    out_info->root_table_offset = root_offset;
    std::memcpy(out_info->file_identifier, fb + 4, 4);
    sdm::detail::sha256_compute(fb, fb_len, out_info->sha256);
  }
  return SDM_OK;
}

sdm_status_t decode_stream_internal(
    const uint8_t* stream_bytes,
    size_t stream_len,
    std::vector<sdm_frame_info_t>& frames_out) {
  frames_out.clear();
  if (!stream_bytes || stream_len < 4) {
    return SDM_ERR_TRUNCATED_FRAME;
  }
  size_t pos = 0;
  while (pos < stream_len) {
    if (stream_len - pos < 4) {
      return SDM_ERR_TRUNCATED_FRAME;
    }
    const uint32_t payload_len = read_u32_le(stream_bytes + pos);
    if (payload_len < 12) {
      return SDM_ERR_INVALID_FRAME;
    }
    if (static_cast<size_t>(payload_len) > stream_len - pos - 4) {
      return SDM_ERR_TRUNCATED_FRAME;
    }
    const uint8_t* fb = stream_bytes + pos + 4;
    sdm_frame_info_t info{};
    sdm_status_t st = verify_single_sds_fb(fb, payload_len, nullptr, &info);
    if (st != SDM_OK) {
      return st;
    }
    info.frame_offset = static_cast<uint32_t>(pos);
    info.payload_offset = static_cast<uint32_t>(pos + 4);
    frames_out.push_back(info);
    pos += 4 + static_cast<size_t>(payload_len);
  }
  return frames_out.empty() ? SDM_ERR_INVALID_FRAME : SDM_OK;
}

bool has_envelope_magic(const uint8_t* bytes, size_t len) noexcept {
  return bytes && len >= 4 &&
         bytes[0] == static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_0) &&
         bytes[1] == static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_1) &&
         bytes[2] == static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_2) &&
         bytes[3] == static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_3);
}

sdm_status_t pack_envelope_from_stream(
    const uint8_t* sds_stream,
    size_t stream_len,
    std::vector<uint8_t>& env_out) {
  std::vector<sdm_frame_info_t> frames;
  sdm_status_t st = decode_stream_internal(sds_stream, stream_len, frames);
  if (st != SDM_OK) {
    return st;
  }

  char primary_id[8];
  std::memset(primary_id, 0, sizeof(primary_id));
  std::memcpy(primary_id, frames[0].file_identifier, 4);
  for (size_t i = 1; i < frames.size(); ++i) {
    if (std::memcmp(primary_id, frames[i].file_identifier, 4) != 0) {
      std::memcpy(primary_id, "$MIX", 4);
      break;
    }
  }

  uint8_t digest[32];
  sdm::detail::sha256_compute(sds_stream, stream_len, digest);

  env_out.assign(SDM_ENVELOPE_HEADER_SIZE + stream_len, 0);
  env_out[0] = static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_0);
  env_out[1] = static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_1);
  env_out[2] = static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_2);
  env_out[3] = static_cast<uint8_t>(SDM_ENVELOPE_MAGIC_3);
  write_u16_le(env_out.data() + 4, static_cast<uint16_t>(SDM_ENVELOPE_VERSION));
  write_u16_le(env_out.data() + 6, static_cast<uint16_t>(SDM_ENVELOPE_FLAG_STREAM));
  write_u32_le(env_out.data() + 8, static_cast<uint32_t>(SDM_OK));
  write_u32_le(env_out.data() + 12, static_cast<uint32_t>(frames.size()));
  std::memcpy(env_out.data() + 16, primary_id, 8);
  write_u32_le(env_out.data() + 24, static_cast<uint32_t>(stream_len));
  write_u32_le(env_out.data() + 28, 0U);
  std::memcpy(env_out.data() + 32, digest, 32);
  std::memcpy(env_out.data() + SDM_ENVELOPE_HEADER_SIZE, sds_stream, stream_len);
  return SDM_OK;
}

sdm_status_t normalize_input_to_stream(
    const uint8_t* input_bytes,
    size_t input_len,
    std::vector<uint8_t>& stream_out,
    std::vector<sdm_frame_info_t>& frames_out) {
  if (!input_bytes || input_len < 4) {
    return SDM_ERR_TRUNCATED_FRAME;
  }

  /* Case 1: SDN1 binary invocation envelope (verify magic, length, SHA-256, and frames). */
  if (has_envelope_magic(input_bytes, input_len)) {
    sdm_envelope_header_t hdr{};
    const uint8_t* payload_ptr = nullptr;
    size_t payload_len = 0;
    sdm_status_t st = sdm_envelope_verify(input_bytes, input_len, &hdr, &payload_ptr, &payload_len);
    if (st != SDM_OK) {
      return st;
    }
    st = decode_stream_internal(payload_ptr, payload_len, frames_out);
    if (st != SDM_OK) {
      return st;
    }
    stream_out.assign(payload_ptr, payload_ptr + payload_len);
    return SDM_OK;
  }

  /* Case 2: Raw single SDS FlatBuffer (bytes [4..7] carry a valid "$XXX" file identifier). */
  if (input_len >= 12 && is_valid_sds_file_id_bytes(input_bytes + 4)) {
    sdm_frame_info_t info{};
    sdm_status_t st = verify_single_sds_fb(input_bytes, input_len, nullptr, &info);
    if (st != SDM_OK) {
      return st;
    }
    stream_out.resize(4 + input_len);
    write_u32_le(stream_out.data(), static_cast<uint32_t>(input_len));
    std::memcpy(stream_out.data() + 4, input_bytes, input_len);
    info.frame_offset = 0;
    info.payload_offset = 4;
    frames_out = {info};
    return SDM_OK;
  }

  /* Case 3: Canonical size-prefixed SDS binary stream starting with a valid "$XXX" frame. */
  if (input_len >= 16) {
    const uint32_t first_len = read_u32_le(input_bytes);
    if (first_len >= 12 && static_cast<size_t>(first_len) <= input_len - 4 &&
        is_valid_sds_file_id_bytes(input_bytes + 8)) {
      sdm_status_t st = decode_stream_internal(input_bytes, input_len, frames_out);
      if (st != SDM_OK) {
        return st;
      }
      stream_out.assign(input_bytes, input_bytes + input_len);
      return SDM_OK;
    }
  }

  /* Case 4: Structurally valid raw FlatBuffer whose file identifier is not a valid "$XXX" ID. */
  if (input_len >= 12 && verify_flatbuffer_table(input_bytes, input_len, read_u32_le(input_bytes)) == SDM_OK) {
    return verify_single_sds_fb(input_bytes, input_len, nullptr, nullptr);
  }

  /* Case 5: Remaining inputs (e.g. truncated or malformed size-prefixed streams). */
  sdm_status_t st = decode_stream_internal(input_bytes, input_len, frames_out);
  if (st != SDM_OK) {
    return st;
  }
  stream_out.assign(input_bytes, input_bytes + input_len);
  return SDM_OK;
}

struct RegisteredMethod {
  std::string method_id;
  std::string input_file_id;
  std::string output_file_id;
  uint32_t flags = 0;
  sdm_host_callback_fn callback = nullptr;
  void* user_data = nullptr;
  std::shared_ptr<sdm::detail::WasmEdgeModuleInstance> wasm_instance;
};

}  // namespace

struct sdm_runtime {
  std::vector<RegisteredMethod> methods;
  sdm_status_t last_error_code = SDM_OK;
  std::string last_error_message;

  void clear_error() {
    last_error_code = SDM_OK;
    last_error_message.clear();
  }

  sdm_status_t set_error(sdm_status_t code, const std::string& msg) {
    last_error_code = code;
    last_error_message = msg;
    return code;
  }
};

namespace {

void register_builtin_methods(sdm_runtime* rt) {
  rt->methods.push_back(RegisteredMethod{"sds.echo", "*", "*", SDM_METHOD_FLAG_BUILTIN, nullptr, nullptr, nullptr});
  rt->methods.push_back(RegisteredMethod{"sds.filter_oem", "$OEM", "$OEM", SDM_METHOD_FLAG_BUILTIN, nullptr, nullptr, nullptr});
  rt->methods.push_back(RegisteredMethod{"sds.filter_omm", "$OMM", "$OMM", SDM_METHOD_FLAG_BUILTIN, nullptr, nullptr, nullptr});
  rt->methods.push_back(RegisteredMethod{"sds.filter_pce", "$PCE", "$PCE", SDM_METHOD_FLAG_BUILTIN, nullptr, nullptr, nullptr});
  rt->methods.push_back(RegisteredMethod{"sds.normalize_batch", "*", "*", SDM_METHOD_FLAG_BUILTIN, nullptr, nullptr, nullptr});
}

uint8_t* alloc_copy(const std::vector<uint8_t>& bytes, size_t* out_len) noexcept {
  auto* mem = static_cast<uint8_t*>(sdm_alloc(bytes.size()));
  if (!mem) {
    return nullptr;
  }
  if (!bytes.empty()) {
    std::memcpy(mem, bytes.data(), bytes.size());
  }
  *out_len = bytes.size();
  return mem;
}

}  // namespace

extern "C" {

SDM_API uint32_t sdm_abi_version(void) {
  return SDM_C_API_ABI_VERSION;
}

SDM_API const char* sdm_library_version(void) {
  return "0.15.1";
}

SDM_API sdm_runtime_t* sdm_runtime_create(void) {
  try {
    auto* rt = new sdm_runtime();
    register_builtin_methods(rt);
    return rt;
  } catch (...) {
    return nullptr;
  }
}

SDM_API void sdm_runtime_destroy(sdm_runtime_t* runtime) {
  delete runtime;
}

SDM_API void* sdm_alloc(size_t size) {
  return std::malloc(size == 0 ? 1U : size);
}

SDM_API void sdm_free(void* ptr) {
  std::free(ptr);
}

SDM_API sdm_status_t sdm_last_error_code(const sdm_runtime_t* runtime) {
  if (!runtime) {
    return SDM_ERR_NULL_HANDLE;
  }
  return runtime->last_error_code;
}

SDM_API const char* sdm_last_error_message(const sdm_runtime_t* runtime) {
  if (!runtime) {
    return "Runtime handle is null.";
  }
  return runtime->last_error_message.c_str();
}

SDM_API const char* sdm_status_string(sdm_status_t status) {
  switch (status) {
    case SDM_OK: return "SDM_OK";
    case SDM_ERR_INVALID_ARGUMENT: return "SDM_ERR_INVALID_ARGUMENT";
    case SDM_ERR_NULL_HANDLE: return "SDM_ERR_NULL_HANDLE";
    case SDM_ERR_INVALID_FRAME: return "SDM_ERR_INVALID_FRAME";
    case SDM_ERR_TRUNCATED_FRAME: return "SDM_ERR_TRUNCATED_FRAME";
    case SDM_ERR_BAD_FILE_IDENTIFIER: return "SDM_ERR_BAD_FILE_IDENTIFIER";
    case SDM_ERR_BAD_FLATBUFFER: return "SDM_ERR_BAD_FLATBUFFER";
    case SDM_ERR_METHOD_NOT_FOUND: return "SDM_ERR_METHOD_NOT_FOUND";
    case SDM_ERR_MODULE_NOT_FOUND: return "SDM_ERR_MODULE_NOT_FOUND";
    case SDM_ERR_INVOCATION_FAILED: return "SDM_ERR_INVOCATION_FAILED";
    case SDM_ERR_CHECKSUM_MISMATCH: return "SDM_ERR_CHECKSUM_MISMATCH";
    case SDM_ERR_WASMEDGE_UNAVAILABLE: return "SDM_ERR_WASMEDGE_UNAVAILABLE";
    case SDM_ERR_CALLBACK_FAILED: return "SDM_ERR_CALLBACK_FAILED";
    case SDM_ERR_OUT_OF_MEMORY: return "SDM_ERR_OUT_OF_MEMORY";
    case SDM_ERR_BUFFER_TOO_SMALL: return "SDM_ERR_BUFFER_TOO_SMALL";
    default: return "SDM_ERR_UNKNOWN";
  }
}

SDM_API sdm_status_t sdm_get_manifest(
    const sdm_runtime_t* runtime,
    sdm_manifest_info_t* out_manifest) {
  if (!runtime) {
    return SDM_ERR_NULL_HANDLE;
  }
  if (!out_manifest) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  std::memset(out_manifest, 0, sizeof(*out_manifest));
  copy_cstr_zero_pad(out_manifest->plugin_id, sizeof(out_manifest->plugin_id), "com.digitalarsenal.sdm.native");
  copy_cstr_zero_pad(out_manifest->name, sizeof(out_manifest->name), "Space Data Module Native Runtime");
  copy_cstr_zero_pad(out_manifest->version, sizeof(out_manifest->version), sdm_library_version());
  copy_cstr_zero_pad(
      out_manifest->runtime_backend,
      sizeof(out_manifest->runtime_backend),
      sdm::detail::WasmEdgeModuleInstance::library_available() ? "native-cpp17+wasmedge" : "native-cpp17");
  out_manifest->method_count = static_cast<uint32_t>(runtime->methods.size());
  out_manifest->abi_version = SDM_C_API_ABI_VERSION;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_get_method_descriptor(
    const sdm_runtime_t* runtime,
    uint32_t index,
    sdm_method_descriptor_t* out_method) {
  if (!runtime) {
    return SDM_ERR_NULL_HANDLE;
  }
  if (!out_method || index >= runtime->methods.size()) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  const auto& m = runtime->methods[index];
  std::memset(out_method, 0, sizeof(*out_method));
  copy_cstr_zero_pad(out_method->method_id, sizeof(out_method->method_id), m.method_id.c_str());
  copy_cstr_zero_pad(out_method->input_file_id, sizeof(out_method->input_file_id), m.input_file_id.c_str());
  copy_cstr_zero_pad(out_method->output_file_id, sizeof(out_method->output_file_id), m.output_file_id.c_str());
  out_method->flags = m.flags;
  out_method->reserved = 0;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_sha256(
    const uint8_t* data,
    size_t len,
    uint8_t out_digest[32]) {
  if (!out_digest || (len > 0 && !data)) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  sdm::detail::sha256_compute(data, len, out_digest);
  return SDM_OK;
}

SDM_API sdm_status_t sdm_sha256_hex(
    const uint8_t* data,
    size_t len,
    char out_hex[65]) {
  if (!out_hex || (len > 0 && !data)) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  uint8_t digest[32];
  sdm::detail::sha256_compute(data, len, digest);
  sdm::detail::sha256_to_hex(digest, out_hex);
  return SDM_OK;
}

SDM_API sdm_status_t sdm_verify_flatbuffer(
    const uint8_t* fb_bytes,
    size_t fb_len,
    const char* expected_file_id,
    sdm_frame_info_t* out_info) {
  if (!fb_bytes) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  return verify_single_sds_fb(fb_bytes, fb_len, expected_file_id, out_info);
}

SDM_API sdm_status_t sdm_frame_encode(
    const uint8_t* fb_bytes,
    size_t fb_len,
    uint8_t** out_framed,
    size_t* out_framed_len) {
  if (!fb_bytes || !out_framed || !out_framed_len) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  *out_framed = nullptr;
  *out_framed_len = 0;
  sdm_status_t st = verify_single_sds_fb(fb_bytes, fb_len, nullptr, nullptr);
  if (st != SDM_OK) {
    return st;
  }
  auto* mem = static_cast<uint8_t*>(sdm_alloc(4 + fb_len));
  if (!mem) {
    return SDM_ERR_OUT_OF_MEMORY;
  }
  write_u32_le(mem, static_cast<uint32_t>(fb_len));
  std::memcpy(mem + 4, fb_bytes, fb_len);
  *out_framed = mem;
  *out_framed_len = 4 + fb_len;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_frame_encode_batch(
    const uint8_t* const* payloads,
    const size_t* lengths,
    size_t count,
    uint8_t** out_stream,
    size_t* out_stream_len) {
  if (!out_stream || !out_stream_len || count == 0 || !payloads || !lengths) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  *out_stream = nullptr;
  *out_stream_len = 0;

  size_t total = 0;
  for (size_t i = 0; i < count; ++i) {
    sdm_status_t st = verify_single_sds_fb(payloads[i], lengths[i], nullptr, nullptr);
    if (st != SDM_OK) {
      return st;
    }
    total += 4 + lengths[i];
  }

  auto* mem = static_cast<uint8_t*>(sdm_alloc(total));
  if (!mem) {
    return SDM_ERR_OUT_OF_MEMORY;
  }
  size_t pos = 0;
  for (size_t i = 0; i < count; ++i) {
    write_u32_le(mem + pos, static_cast<uint32_t>(lengths[i]));
    std::memcpy(mem + pos + 4, payloads[i], lengths[i]);
    pos += 4 + lengths[i];
  }
  *out_stream = mem;
  *out_stream_len = total;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_frame_decode_stream(
    const uint8_t* stream_bytes,
    size_t stream_len,
    sdm_frame_info_t* out_infos,
    size_t max_infos,
    size_t* out_count) {
  if (!stream_bytes || !out_count) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  *out_count = 0;
  std::vector<sdm_frame_info_t> frames;
  sdm_status_t st = decode_stream_internal(stream_bytes, stream_len, frames);
  if (st != SDM_OK) {
    return st;
  }
  *out_count = frames.size();
  if (out_infos) {
    if (max_infos < frames.size()) {
      return SDM_ERR_BUFFER_TOO_SMALL;
    }
    std::memcpy(out_infos, frames.data(), frames.size() * sizeof(sdm_frame_info_t));
  }
  return SDM_OK;
}

SDM_API sdm_status_t sdm_envelope_pack(
    const uint8_t* sds_stream,
    size_t stream_len,
    uint8_t** out_env,
    size_t* out_env_len) {
  if (!sds_stream || !out_env || !out_env_len) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  *out_env = nullptr;
  *out_env_len = 0;
  std::vector<uint8_t> env;
  sdm_status_t st = pack_envelope_from_stream(sds_stream, stream_len, env);
  if (st != SDM_OK) {
    return st;
  }
  uint8_t* mem = alloc_copy(env, out_env_len);
  if (!mem) {
    return SDM_ERR_OUT_OF_MEMORY;
  }
  *out_env = mem;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_envelope_verify(
    const uint8_t* env_bytes,
    size_t env_len,
    sdm_envelope_header_t* out_header,
    const uint8_t** out_payload_ptr,
    size_t* out_payload_len) {
  if (!env_bytes || env_len < SDM_ENVELOPE_HEADER_SIZE) {
    return SDM_ERR_TRUNCATED_FRAME;
  }
  if (!has_envelope_magic(env_bytes, env_len)) {
    return SDM_ERR_INVALID_FRAME;
  }
  const uint16_t version = read_u16_le(env_bytes + 4);
  if (version != SDM_ENVELOPE_VERSION) {
    return SDM_ERR_INVALID_FRAME;
  }
  const uint16_t flags = read_u16_le(env_bytes + 6);
  const uint32_t status = read_u32_le(env_bytes + 8);
  const uint32_t record_count = read_u32_le(env_bytes + 12);
  const uint32_t payload_len = read_u32_le(env_bytes + 24);
  const uint32_t reserved = read_u32_le(env_bytes + 28);
  if (reserved != 0U) {
    return SDM_ERR_INVALID_FRAME;
  }
  if (static_cast<size_t>(payload_len) != env_len - SDM_ENVELOPE_HEADER_SIZE) {
    return SDM_ERR_TRUNCATED_FRAME;
  }

  const uint8_t* payload = env_bytes + SDM_ENVELOPE_HEADER_SIZE;
  uint8_t computed[32];
  sdm::detail::sha256_compute(payload, payload_len, computed);
  if (std::memcmp(computed, env_bytes + 32, 32) != 0) {
    return SDM_ERR_CHECKSUM_MISMATCH;
  }

  std::vector<sdm_frame_info_t> frames;
  sdm_status_t st = decode_stream_internal(payload, payload_len, frames);
  if (st != SDM_OK) {
    return st;
  }
  if (frames.size() != record_count) {
    return SDM_ERR_INVALID_FRAME;
  }

  if (out_header) {
    std::memset(out_header, 0, sizeof(*out_header));
    std::memcpy(out_header->magic, env_bytes, 4);
    out_header->version = version;
    out_header->flags = flags;
    out_header->status = status;
    out_header->record_count = record_count;
    std::memcpy(out_header->primary_file_id, env_bytes + 16, 4);
    out_header->payload_length = payload_len;
    out_header->reserved = reserved;
    std::memcpy(out_header->payload_sha256, env_bytes + 32, 32);
  }
  if (out_payload_ptr) {
    *out_payload_ptr = payload;
  }
  if (out_payload_len) {
    *out_payload_len = payload_len;
  }
  return SDM_OK;
}

SDM_API sdm_status_t sdm_invoke(
    sdm_runtime_t* runtime,
    const char* method_id,
    const uint8_t* input_bytes,
    size_t input_len,
    uint8_t** out_bytes,
    size_t* out_len) {
  if (!runtime) {
    return SDM_ERR_NULL_HANDLE;
  }
  runtime->clear_error();
  if (!method_id || method_id[0] == '\0' || !input_bytes || !out_bytes || !out_len) {
    return runtime->set_error(SDM_ERR_INVALID_ARGUMENT, "Invalid argument passed to sdm_invoke.");
  }
  *out_bytes = nullptr;
  *out_len = 0;

  auto it = std::find_if(
      runtime->methods.begin(),
      runtime->methods.end(),
      [method_id](const RegisteredMethod& m) { return m.method_id == method_id; });
  if (it == runtime->methods.end()) {
    return runtime->set_error(
        SDM_ERR_METHOD_NOT_FOUND,
        std::string("Method not registered in runtime: ") + method_id);
  }

  std::vector<uint8_t> normalized_stream;
  std::vector<sdm_frame_info_t> frames;
  sdm_status_t st = normalize_input_to_stream(input_bytes, input_len, normalized_stream, frames);
  if (st != SDM_OK) {
    return runtime->set_error(
        st,
        std::string("SDS binary input verification failed: ") + sdm_status_string(st));
  }

  /* Enforce declared input schema file identifier. */
  if (it->input_file_id != "*") {
    for (const auto& f : frames) {
      if (std::memcmp(f.file_identifier, it->input_file_id.c_str(), 4) != 0) {
        return runtime->set_error(
            SDM_ERR_BAD_FILE_IDENTIFIER,
            std::string("Method '") + method_id + "' requires file identifier '" +
                it->input_file_id + "', got '" + f.file_identifier + "'.");
      }
    }
  }

  std::vector<uint8_t> output_stream;

  if ((it->flags & SDM_METHOD_FLAG_BUILTIN) != 0U) {
    /* Built-in canonical SDS stream transforms (zero JS, deterministic binary). */
    output_stream = std::move(normalized_stream);
  } else if ((it->flags & SDM_METHOD_FLAG_CALLBACK) != 0U && it->callback != nullptr) {
    uint8_t* cb_out = nullptr;
    size_t cb_out_len = 0;
    sdm_status_t cb_status = it->callback(
        method_id,
        normalized_stream.data(),
        normalized_stream.size(),
        &cb_out,
        &cb_out_len,
        it->user_data);
    if (cb_status != SDM_OK) {
      if (cb_out) {
        sdm_free(cb_out);
      }
      return runtime->set_error(
          cb_status,
          std::string("Host callback failed for method '") + method_id + "'.");
    }
    if (!cb_out || cb_out_len == 0) {
      return runtime->set_error(
          SDM_ERR_CALLBACK_FAILED,
          std::string("Host callback returned empty output for method '") + method_id + "'.");
    }
    std::vector<sdm_frame_info_t> cb_frames;
    sdm_status_t norm_st = normalize_input_to_stream(cb_out, cb_out_len, output_stream, cb_frames);
    sdm_free(cb_out);
    if (norm_st != SDM_OK) {
      return runtime->set_error(
          norm_st,
          std::string("Host callback returned invalid SDS binary payload: ") + sdm_status_string(norm_st));
    }
    if (it->output_file_id != "*") {
      for (const auto& f : cb_frames) {
        if (std::memcmp(f.file_identifier, it->output_file_id.c_str(), 4) != 0) {
          return runtime->set_error(
              SDM_ERR_BAD_FILE_IDENTIFIER,
              std::string("Callback output violated declared output schema '") + it->output_file_id + "'.");
        }
      }
    }
  } else if ((it->flags & SDM_METHOD_FLAG_WASMEDGE) != 0U && it->wasm_instance) {
    std::vector<uint8_t> raw_wasm_out;
    std::string wasm_err;
    sdm_status_t wasm_st = it->wasm_instance->invoke_direct(
        normalized_stream.data(),
        normalized_stream.size(),
        raw_wasm_out,
        wasm_err);
    if (wasm_st != SDM_OK) {
      return runtime->set_error(wasm_st, wasm_err);
    }
    std::vector<sdm_frame_info_t> wasm_frames;
    sdm_status_t norm_st = normalize_input_to_stream(raw_wasm_out.data(), raw_wasm_out.size(), output_stream, wasm_frames);
    if (norm_st != SDM_OK) {
      return runtime->set_error(norm_st, "WASM module returned invalid SDS binary payload.");
    }
  } else {
    return runtime->set_error(SDM_ERR_INVOCATION_FAILED, "Registered method has no active execution target.");
  }

  std::vector<uint8_t> envelope;
  st = pack_envelope_from_stream(output_stream.data(), output_stream.size(), envelope);
  if (st != SDM_OK) {
    return runtime->set_error(st, "Failed to pack output SDN1 invocation envelope.");
  }

  uint8_t* mem = alloc_copy(envelope, out_len);
  if (!mem) {
    return runtime->set_error(SDM_ERR_OUT_OF_MEMORY, "Failed to allocate output envelope.");
  }
  *out_bytes = mem;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_register_callback(
    sdm_runtime_t* runtime,
    const char* method_id,
    const char* input_file_id,
    const char* output_file_id,
    sdm_host_callback_fn callback,
    void* user_data) {
  if (!runtime) {
    return SDM_ERR_NULL_HANDLE;
  }
  runtime->clear_error();
  if (!method_id || method_id[0] == '\0' || std::strlen(method_id) >= 64 || !callback) {
    return runtime->set_error(SDM_ERR_INVALID_ARGUMENT, "Invalid method_id or null callback.");
  }
  const char* in_id = (input_file_id && input_file_id[0] != '\0') ? input_file_id : "*";
  const char* out_id = (output_file_id && output_file_id[0] != '\0') ? output_file_id : "*";
  if (!is_valid_file_id_pattern(in_id) || !is_valid_file_id_pattern(out_id)) {
    return runtime->set_error(SDM_ERR_BAD_FILE_IDENTIFIER, "Callback schema filter must be '*' or '$XXX'.");
  }

  auto it = std::find_if(
      runtime->methods.begin(),
      runtime->methods.end(),
      [method_id](const RegisteredMethod& m) { return m.method_id == method_id; });
  RegisteredMethod entry{
      method_id,
      in_id,
      out_id,
      SDM_METHOD_FLAG_CALLBACK,
      callback,
      user_data,
      nullptr,
  };
  if (it != runtime->methods.end()) {
    *it = std::move(entry);
  } else {
    runtime->methods.push_back(std::move(entry));
  }
  return SDM_OK;
}

SDM_API sdm_status_t sdm_unregister_method(
    sdm_runtime_t* runtime,
    const char* method_id) {
  if (!runtime) {
    return SDM_ERR_NULL_HANDLE;
  }
  runtime->clear_error();
  if (!method_id || method_id[0] == '\0') {
    return runtime->set_error(SDM_ERR_INVALID_ARGUMENT, "Invalid method_id.");
  }
  auto it = std::find_if(
      runtime->methods.begin(),
      runtime->methods.end(),
      [method_id](const RegisteredMethod& m) { return m.method_id == method_id; });
  if (it == runtime->methods.end()) {
    return runtime->set_error(SDM_ERR_METHOD_NOT_FOUND, "Method not found.");
  }
  runtime->methods.erase(it);
  return SDM_OK;
}

SDM_API int32_t sdm_wasmedge_available(void) {
  return sdm::detail::WasmEdgeModuleInstance::library_available() ? 1 : 0;
}

SDM_API sdm_status_t sdm_inspect_wasm_manifest(
    const uint8_t* wasm_bytes,
    size_t wasm_len,
    uint8_t** out_manifest_bytes,
    size_t* out_manifest_len) {
  if (!wasm_bytes || !out_manifest_bytes || !out_manifest_len) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  *out_manifest_bytes = nullptr;
  *out_manifest_len = 0;

  auto inspection = sdm::detail::inspect_wasm_binary(wasm_bytes, wasm_len);
  if (!inspection.valid_wasm) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  if (!inspection.found_manifest || inspection.manifest_bytes.empty()) {
    return SDM_ERR_MODULE_NOT_FOUND;
  }
  uint8_t* mem = alloc_copy(inspection.manifest_bytes, out_manifest_len);
  if (!mem) {
    return SDM_ERR_OUT_OF_MEMORY;
  }
  *out_manifest_bytes = mem;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_load_wasm_module(
    sdm_runtime_t* runtime,
    const char* module_id,
    const uint8_t* wasm_bytes,
    size_t wasm_len) {
  if (!runtime) {
    return SDM_ERR_NULL_HANDLE;
  }
  runtime->clear_error();
  if (!module_id || module_id[0] == '\0' || std::strlen(module_id) >= 64 || !wasm_bytes || wasm_len == 0) {
    return runtime->set_error(SDM_ERR_INVALID_ARGUMENT, "Invalid arguments to sdm_load_wasm_module.");
  }
  auto instance = std::make_shared<sdm::detail::WasmEdgeModuleInstance>();
  std::string err;
  sdm_status_t st = instance->load(module_id, wasm_bytes, wasm_len, err);
  if (st != SDM_OK) {
    return runtime->set_error(st, err);
  }
  RegisteredMethod entry{
      module_id,
      "*",
      "*",
      SDM_METHOD_FLAG_WASMEDGE,
      nullptr,
      nullptr,
      std::move(instance),
  };
  auto it = std::find_if(
      runtime->methods.begin(),
      runtime->methods.end(),
      [module_id](const RegisteredMethod& m) { return m.method_id == module_id; });
  if (it != runtime->methods.end()) {
    *it = std::move(entry);
  } else {
    runtime->methods.push_back(std::move(entry));
  }
  return SDM_OK;
}

SDM_API sdm_status_t sdm_fb_read_string(
    const uint8_t* fb_bytes,
    size_t fb_len,
    uint32_t table_offset,
    uint16_t vtable_slot,
    char* out_buf,
    size_t out_cap,
    size_t* out_len) {
  if (!fb_bytes || !out_len) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  *out_len = 0;
  uint32_t field_pos = 0;
  sdm_status_t st = lookup_field_offset(fb_bytes, fb_len, table_offset, vtable_slot, field_pos);
  if (st != SDM_OK) {
    return st;
  }
  if (static_cast<size_t>(field_pos) + 4 > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  const uint32_t str_rel = read_u32_le(fb_bytes + field_pos);
  const size_t str_pos = static_cast<size_t>(field_pos) + static_cast<size_t>(str_rel);
  if (str_pos + 4 > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  const uint32_t str_len = read_u32_le(fb_bytes + str_pos);
  if (str_pos + 4 + str_len > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  *out_len = str_len;
  if (out_buf) {
    if (out_cap <= str_len) {
      return SDM_ERR_BUFFER_TOO_SMALL;
    }
    std::memcpy(out_buf, fb_bytes + str_pos + 4, str_len);
    out_buf[str_len] = '\0';
  }
  return SDM_OK;
}

SDM_API sdm_status_t sdm_fb_read_f64(
    const uint8_t* fb_bytes,
    size_t fb_len,
    uint32_t table_offset,
    uint16_t vtable_slot,
    double* out_value) {
  if (!fb_bytes || !out_value) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  uint32_t field_pos = 0;
  sdm_status_t st = lookup_field_offset(fb_bytes, fb_len, table_offset, vtable_slot, field_pos);
  if (st != SDM_OK) {
    return st;
  }
  if (static_cast<size_t>(field_pos) + 8 > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  double val = 0.0;
  std::memcpy(&val, fb_bytes + field_pos, sizeof(double));
  *out_value = val;
  return SDM_OK;
}

SDM_API sdm_status_t sdm_fb_read_u32(
    const uint8_t* fb_bytes,
    size_t fb_len,
    uint32_t table_offset,
    uint16_t vtable_slot,
    uint32_t* out_value) {
  if (!fb_bytes || !out_value) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  uint32_t field_pos = 0;
  sdm_status_t st = lookup_field_offset(fb_bytes, fb_len, table_offset, vtable_slot, field_pos);
  if (st != SDM_OK) {
    return st;
  }
  if (static_cast<size_t>(field_pos) + 4 > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  *out_value = read_u32_le(fb_bytes + field_pos);
  return SDM_OK;
}

SDM_API sdm_status_t sdm_fb_read_table_offset(
    const uint8_t* fb_bytes,
    size_t fb_len,
    uint32_t table_offset,
    uint16_t vtable_slot,
    uint32_t* out_nested_table_offset) {
  if (!fb_bytes || !out_nested_table_offset) {
    return SDM_ERR_INVALID_ARGUMENT;
  }
  uint32_t field_pos = 0;
  sdm_status_t st = lookup_field_offset(fb_bytes, fb_len, table_offset, vtable_slot, field_pos);
  if (st != SDM_OK) {
    return st;
  }
  if (static_cast<size_t>(field_pos) + 4 > fb_len) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  const uint32_t rel = read_u32_le(fb_bytes + field_pos);
  const size_t nested = static_cast<size_t>(field_pos) + static_cast<size_t>(rel);
  if (nested > UINT32_MAX) {
    return SDM_ERR_BAD_FLATBUFFER;
  }
  st = verify_flatbuffer_table(fb_bytes, fb_len, static_cast<uint32_t>(nested));
  if (st != SDM_OK) {
    return st;
  }
  *out_nested_table_offset = static_cast<uint32_t>(nested);
  return SDM_OK;
}

}  // extern "C"
