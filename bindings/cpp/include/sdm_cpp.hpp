#ifndef SDM_CPP_HPP
#define SDM_CPP_HPP

#include "sdm_c_api.h"

#include <array>
#include <cstdint>
#include <cstring>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace sdm {

class Error : public std::runtime_error {
 public:
  Error(sdm_status_t status, const std::string& message)
      : std::runtime_error(message), status_(status) {}

  sdm_status_t status() const noexcept { return status_; }

 private:
  sdm_status_t status_;
};

struct FrameInfo {
  uint32_t frame_offset = 0;
  uint32_t payload_offset = 0;
  uint32_t payload_length = 0;
  uint32_t root_table_offset = 0;
  std::string file_identifier;
  std::array<uint8_t, 32> sha256{};
  std::string sha256_hex;

  static FrameInfo from_c(const sdm_frame_info_t& raw) {
    FrameInfo info;
    info.frame_offset = raw.frame_offset;
    info.payload_offset = raw.payload_offset;
    info.payload_length = raw.payload_length;
    info.root_table_offset = raw.root_table_offset;
    info.file_identifier = std::string(raw.file_identifier);
    std::memcpy(info.sha256.data(), raw.sha256, 32);
    static constexpr char kHex[] = "0123456789abcdef";
    info.sha256_hex.resize(64);
    for (size_t i = 0; i < 32; ++i) {
      info.sha256_hex[i * 2] = kHex[(raw.sha256[i] >> 4) & 0x0F];
      info.sha256_hex[i * 2 + 1] = kHex[raw.sha256[i] & 0x0F];
    }
    return info;
  }
};

struct MethodDescriptor {
  std::string method_id;
  std::string input_file_id;
  std::string output_file_id;
  uint32_t flags = 0;
};

struct ManifestInfo {
  std::string plugin_id;
  std::string name;
  std::string version;
  std::string runtime_backend;
  uint32_t method_count = 0;
  uint32_t abi_version = 0;
  std::vector<MethodDescriptor> methods;
};

struct Envelope {
  uint16_t version = 0;
  uint16_t flags = 0;
  sdm_status_t status = SDM_OK;
  uint32_t record_count = 0;
  std::string primary_file_id;
  uint32_t payload_length = 0;
  std::array<uint8_t, 32> payload_sha256{};
  std::string payload_sha256_hex;
  std::vector<uint8_t> envelope_bytes;
  std::vector<uint8_t> payload_bytes;
  std::vector<FrameInfo> frames;
};

inline std::string bytes_to_hex(const uint8_t* data, size_t len) {
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out(len * 2, '0');
  for (size_t i = 0; i < len; ++i) {
    out[i * 2] = kHex[(data[i] >> 4) & 0x0F];
    out[i * 2 + 1] = kHex[data[i] & 0x0F];
  }
  return out;
}

inline std::string sha256_hex(const uint8_t* data, size_t len) {
  char hex[65];
  sdm_status_t st = sdm_sha256_hex(data, len, hex);
  if (st != SDM_OK) {
    throw Error(st, sdm_status_string(st));
  }
  return std::string(hex);
}

inline std::string sha256_hex(const std::vector<uint8_t>& data) {
  return sha256_hex(data.data(), data.size());
}

inline FrameInfo verify_flatbuffer(
    const uint8_t* data,
    size_t len,
    const char* expected_file_id = nullptr) {
  sdm_frame_info_t raw{};
  sdm_status_t st = sdm_verify_flatbuffer(data, len, expected_file_id, &raw);
  if (st != SDM_OK) {
    throw Error(st, sdm_status_string(st));
  }
  return FrameInfo::from_c(raw);
}

inline std::vector<uint8_t> frame_encode(const uint8_t* data, size_t len) {
  uint8_t* out_ptr = nullptr;
  size_t out_len = 0;
  sdm_status_t st = sdm_frame_encode(data, len, &out_ptr, &out_len);
  if (st != SDM_OK) {
    throw Error(st, sdm_status_string(st));
  }
  std::vector<uint8_t> result(out_ptr, out_ptr + out_len);
  sdm_free(out_ptr);
  return result;
}

inline std::vector<uint8_t> frame_encode_batch(
    const std::vector<std::vector<uint8_t>>& records) {
  std::vector<const uint8_t*> ptrs;
  std::vector<size_t> lens;
  ptrs.reserve(records.size());
  lens.reserve(records.size());
  for (const auto& rec : records) {
    ptrs.push_back(rec.data());
    lens.push_back(rec.size());
  }
  uint8_t* out_ptr = nullptr;
  size_t out_len = 0;
  sdm_status_t st = sdm_frame_encode_batch(
      ptrs.empty() ? nullptr : ptrs.data(),
      lens.empty() ? nullptr : lens.data(),
      records.size(),
      &out_ptr,
      &out_len);
  if (st != SDM_OK) {
    throw Error(st, sdm_status_string(st));
  }
  std::vector<uint8_t> result(out_ptr, out_ptr + out_len);
  sdm_free(out_ptr);
  return result;
}

inline std::vector<FrameInfo> frame_decode_stream(const uint8_t* data, size_t len) {
  size_t count = 0;
  sdm_status_t st = sdm_frame_decode_stream(data, len, nullptr, 0, &count);
  if (st != SDM_OK) {
    throw Error(st, sdm_status_string(st));
  }
  std::vector<sdm_frame_info_t> raw(count);
  size_t actual = 0;
  st = sdm_frame_decode_stream(data, len, raw.empty() ? nullptr : raw.data(), raw.size(), &actual);
  if (st != SDM_OK) {
    throw Error(st, sdm_status_string(st));
  }
  std::vector<FrameInfo> result;
  result.reserve(actual);
  for (size_t i = 0; i < actual; ++i) {
    result.push_back(FrameInfo::from_c(raw[i]));
  }
  return result;
}

inline Envelope verify_envelope(const uint8_t* env_bytes, size_t env_len) {
  sdm_envelope_header_t hdr{};
  const uint8_t* payload_ptr = nullptr;
  size_t payload_len = 0;
  sdm_status_t st = sdm_envelope_verify(env_bytes, env_len, &hdr, &payload_ptr, &payload_len);
  if (st != SDM_OK) {
    throw Error(st, sdm_status_string(st));
  }
  Envelope env;
  env.version = hdr.version;
  env.flags = hdr.flags;
  env.status = static_cast<sdm_status_t>(hdr.status);
  env.record_count = hdr.record_count;
  env.primary_file_id = std::string(hdr.primary_file_id);
  env.payload_length = hdr.payload_length;
  std::memcpy(env.payload_sha256.data(), hdr.payload_sha256, 32);
  env.payload_sha256_hex = bytes_to_hex(hdr.payload_sha256, 32);
  env.envelope_bytes.assign(env_bytes, env_bytes + env_len);
  env.payload_bytes.assign(payload_ptr, payload_ptr + payload_len);
  env.frames = frame_decode_stream(payload_ptr, payload_len);
  return env;
}

class Runtime {
 public:
  using Callback = std::function<std::vector<uint8_t>(std::string_view, const uint8_t*, size_t)>;

  Runtime() : handle_(sdm_runtime_create()) {
    if (!handle_) {
      throw Error(SDM_ERR_OUT_OF_MEMORY, "Failed to allocate sdm_runtime_t");
    }
  }

  ~Runtime() {
    if (handle_) {
      sdm_runtime_destroy(handle_);
      handle_ = nullptr;
    }
  }

  Runtime(const Runtime&) = delete;
  Runtime& operator=(const Runtime&) = delete;

  Runtime(Runtime&& other) noexcept
      : handle_(other.handle_), callbacks_(std::move(other.callbacks_)) {
    other.handle_ = nullptr;
  }

  Runtime& operator=(Runtime&& other) noexcept {
    if (this != &other) {
      if (handle_) {
        sdm_runtime_destroy(handle_);
      }
      handle_ = other.handle_;
      callbacks_ = std::move(other.callbacks_);
      other.handle_ = nullptr;
    }
    return *this;
  }

  sdm_runtime_t* raw() noexcept { return handle_; }
  const sdm_runtime_t* raw() const noexcept { return handle_; }

  static bool wasmedge_available() noexcept { return sdm_wasmedge_available() != 0; }

  ManifestInfo manifest() const {
    sdm_manifest_info_t raw{};
    sdm_status_t st = sdm_get_manifest(handle_, &raw);
    if (st != SDM_OK) {
      throw Error(st, last_error_or_default(st));
    }
    ManifestInfo info;
    info.plugin_id = raw.plugin_id;
    info.name = raw.name;
    info.version = raw.version;
    info.runtime_backend = raw.runtime_backend;
    info.method_count = raw.method_count;
    info.abi_version = raw.abi_version;
    info.methods.reserve(raw.method_count);
    for (uint32_t i = 0; i < raw.method_count; ++i) {
      sdm_method_descriptor_t md{};
      st = sdm_get_method_descriptor(handle_, i, &md);
      if (st != SDM_OK) {
        throw Error(st, last_error_or_default(st));
      }
      info.methods.push_back(MethodDescriptor{
          md.method_id,
          md.input_file_id,
          md.output_file_id,
          md.flags,
      });
    }
    return info;
  }

  Envelope invoke(std::string_view method_id, const uint8_t* input_bytes, size_t input_len) {
    std::string method(method_id);
    uint8_t* out_ptr = nullptr;
    size_t out_len = 0;
    sdm_status_t st = sdm_invoke(handle_, method.c_str(), input_bytes, input_len, &out_ptr, &out_len);
    if (st != SDM_OK) {
      throw Error(st, last_error_or_default(st));
    }
    struct Guard {
      uint8_t* p;
      ~Guard() { sdm_free(p); }
    } guard{out_ptr};
    return verify_envelope(out_ptr, out_len);
  }

  Envelope invoke(std::string_view method_id, const std::vector<uint8_t>& input) {
    return invoke(method_id, input.data(), input.size());
  }

  void register_callback(
      const std::string& method_id,
      const std::string& input_file_id,
      const std::string& output_file_id,
      Callback fn) {
    auto holder = std::make_unique<Callback>(std::move(fn));
    Callback* raw_ptr = holder.get();
    sdm_status_t st = sdm_register_callback(
        handle_,
        method_id.c_str(),
        input_file_id.c_str(),
        output_file_id.c_str(),
        &Runtime::trampoline,
        raw_ptr);
    if (st != SDM_OK) {
      throw Error(st, last_error_or_default(st));
    }
    callbacks_.push_back(std::move(holder));
  }

  void load_wasm_module(const std::string& module_id, const uint8_t* wasm_bytes, size_t wasm_len) {
    sdm_status_t st = sdm_load_wasm_module(handle_, module_id.c_str(), wasm_bytes, wasm_len);
    if (st != SDM_OK) {
      throw Error(st, last_error_or_default(st));
    }
  }

 private:
  static sdm_status_t trampoline(
      const char* method_id,
      const uint8_t* input_bytes,
      size_t input_len,
      uint8_t** out_bytes,
      size_t* out_len,
      void* user_data) {
    if (!user_data || !out_bytes || !out_len) {
      return SDM_ERR_CALLBACK_FAILED;
    }
    try {
      auto* cb = static_cast<Callback*>(user_data);
      std::vector<uint8_t> produced = (*cb)(method_id ? method_id : "", input_bytes, input_len);
      if (produced.empty()) {
        return SDM_ERR_CALLBACK_FAILED;
      }
      auto* mem = static_cast<uint8_t*>(sdm_alloc(produced.size()));
      if (!mem) {
        return SDM_ERR_OUT_OF_MEMORY;
      }
      std::memcpy(mem, produced.data(), produced.size());
      *out_bytes = mem;
      *out_len = produced.size();
      return SDM_OK;
    } catch (...) {
      return SDM_ERR_CALLBACK_FAILED;
    }
  }

  std::string last_error_or_default(sdm_status_t st) const {
    const char* msg = sdm_last_error_message(handle_);
    if (msg && msg[0] != '\0') {
      return std::string(msg);
    }
    return std::string(sdm_status_string(st));
  }

  sdm_runtime_t* handle_ = nullptr;
  std::vector<std::unique_ptr<Callback>> callbacks_;
};

}  // namespace sdm

#endif /* SDM_CPP_HPP */
