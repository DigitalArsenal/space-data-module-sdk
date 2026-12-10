#ifndef SDM_WASMEDGE_ADAPTER_INTERNAL_HPP
#define SDM_WASMEDGE_ADAPTER_INTERNAL_HPP

#include "sdm_c_api.h"

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace sdm::detail {

struct WasmManifestInspection {
  bool valid_wasm = false;
  bool found_manifest = false;
  std::string section_name;
  std::vector<uint8_t> manifest_bytes;
  std::string error;
};

WasmManifestInspection inspect_wasm_binary(const uint8_t* wasm_bytes, size_t wasm_len);

class WasmEdgeModuleInstance {
 public:
  WasmEdgeModuleInstance() = default;
  ~WasmEdgeModuleInstance();

  WasmEdgeModuleInstance(const WasmEdgeModuleInstance&) = delete;
  WasmEdgeModuleInstance& operator=(const WasmEdgeModuleInstance&) = delete;

  static bool library_available() noexcept;

  sdm_status_t load(
      const std::string& module_id,
      const uint8_t* wasm_bytes,
      size_t wasm_len,
      std::string& error_out);

  sdm_status_t invoke_direct(
      const uint8_t* input_bytes,
      size_t input_len,
      std::vector<uint8_t>& output_bytes,
      std::string& error_out);

  const std::string& module_id() const noexcept { return module_id_; }
  const std::vector<uint8_t>& manifest_bytes() const noexcept { return manifest_bytes_; }

 private:
  std::string module_id_;
  std::vector<uint8_t> manifest_bytes_;
  void* config_ctx_ = nullptr;
  void* vm_ctx_ = nullptr;
};

}  // namespace sdm::detail

#endif /* SDM_WASMEDGE_ADAPTER_INTERNAL_HPP */
