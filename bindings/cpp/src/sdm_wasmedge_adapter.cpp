#include "sdm_wasmedge_adapter.hpp"

#include <cstdlib>
#include <cstring>

#if defined(_WIN32)
  #ifndef WIN32_LEAN_AND_MEAN
    #define WIN32_LEAN_AND_MEAN
  #endif
  #include <windows.h>
#else
  #include <dlfcn.h>
#endif

namespace sdm::detail {
namespace {

bool read_uleb128(const uint8_t* data, size_t len, size_t& pos, uint64_t& value_out) noexcept {
  uint64_t result = 0;
  unsigned shift = 0;
  for (unsigned i = 0; i < 10; ++i) {
    if (pos >= len) {
      return false;
    }
    const uint8_t byte = data[pos++];
    result |= static_cast<uint64_t>(byte & 0x7FU) << shift;
    if ((byte & 0x80U) == 0) {
      value_out = result;
      return true;
    }
    shift += 7;
  }
  return false;
}

/* Minimal ABI-compatible subset of WasmEdge C API types (wasmedge/wasmedge.h). */
struct WasmEdgeResult {
  uint32_t code;
};

struct WasmEdgeString {
  uint32_t length;
  const char* buf;
};

struct WasmEdgeValue {
  uint64_t value_lo;
  uint64_t value_hi;
  uint8_t type_code;
  uint8_t pad[7];
};

constexpr uint8_t kWasmEdgeValTypeI32 = 0x7FU;
constexpr uint32_t kWasmEdgeHostRegWasi = 0U;

struct WasmEdgeApiTable {
  bool probed = false;
  bool loaded = false;
  void* lib_handle = nullptr;

  void* (*ConfigureCreate)(void) = nullptr;
  void (*ConfigureDelete)(void*) = nullptr;
  void (*ConfigureAddHostRegistration)(void*, uint32_t) = nullptr;
  void* (*VMCreate)(const void*, void*) = nullptr;
  void (*VMDelete)(void*) = nullptr;
  WasmEdgeResult (*VMLoadWasmFromBuffer)(void*, const uint8_t*, uint32_t) = nullptr;
  WasmEdgeResult (*VMValidate)(void*) = nullptr;
  WasmEdgeResult (*VMInstantiate)(void*) = nullptr;
  WasmEdgeResult (*VMExecute)(
      void*,
      WasmEdgeString,
      const WasmEdgeValue*,
      uint32_t,
      WasmEdgeValue*,
      uint32_t) = nullptr;
  const void* (*VMGetActiveModule)(const void*) = nullptr;
  void* (*ModuleInstanceFindMemory)(void*, WasmEdgeString) = nullptr;
  uint8_t* (*MemoryInstanceGetPointer)(void*, uint32_t, uint32_t) = nullptr;
  WasmEdgeString (*StringCreateByCString)(const char*) = nullptr;
  void (*StringDelete)(WasmEdgeString) = nullptr;
  bool (*ResultOK)(WasmEdgeResult) = nullptr;
};

void* open_shared_lib(const char* path) noexcept {
#if defined(_WIN32)
  return reinterpret_cast<void*>(LoadLibraryA(path));
#else
  return dlopen(path, RTLD_LAZY | RTLD_LOCAL);
#endif
}

void* lookup_symbol(void* handle, const char* name) noexcept {
#if defined(_WIN32)
  return reinterpret_cast<void*>(GetProcAddress(reinterpret_cast<HMODULE>(handle), name));
#else
  return dlsym(handle, name);
#endif
}

void close_shared_lib(void* handle) noexcept {
  if (!handle) {
    return;
  }
#if defined(_WIN32)
  FreeLibrary(reinterpret_cast<HMODULE>(handle));
#else
  dlclose(handle);
#endif
}

template <typename Fn>
bool bind_symbol(void* handle, const char* name, Fn& out_fn) noexcept {
  void* sym = lookup_symbol(handle, name);
  if (!sym) {
    return false;
  }
  std::memcpy(&out_fn, &sym, sizeof(Fn));
  return true;
}

const WasmEdgeApiTable& get_wasmedge_api() noexcept {
  static WasmEdgeApiTable api;
  if (api.probed) {
    return api;
  }
  api.probed = true;

  std::vector<std::string> candidates;
  if (const char* env_path = std::getenv("SDM_WASMEDGE_LIB_PATH"); env_path && env_path[0] != '\0') {
    candidates.emplace_back(env_path);
  }
#if defined(__APPLE__)
  candidates.emplace_back("libwasmedge.dylib");
  candidates.emplace_back("/usr/local/lib/libwasmedge.dylib");
  candidates.emplace_back("/opt/homebrew/lib/libwasmedge.dylib");
#elif defined(_WIN32)
  candidates.emplace_back("wasmedge.dll");
#else
  candidates.emplace_back("libwasmedge.so.0");
  candidates.emplace_back("libwasmedge.so");
  candidates.emplace_back("/usr/local/lib/libwasmedge.so");
#endif

  for (const auto& candidate : candidates) {
    void* handle = open_shared_lib(candidate.c_str());
    if (!handle) {
      continue;
    }
    const bool ok =
        bind_symbol(handle, "WasmEdge_ConfigureCreate", api.ConfigureCreate) &&
        bind_symbol(handle, "WasmEdge_ConfigureDelete", api.ConfigureDelete) &&
        bind_symbol(handle, "WasmEdge_ConfigureAddHostRegistration", api.ConfigureAddHostRegistration) &&
        bind_symbol(handle, "WasmEdge_VMCreate", api.VMCreate) &&
        bind_symbol(handle, "WasmEdge_VMDelete", api.VMDelete) &&
        bind_symbol(handle, "WasmEdge_VMLoadWasmFromBuffer", api.VMLoadWasmFromBuffer) &&
        bind_symbol(handle, "WasmEdge_VMValidate", api.VMValidate) &&
        bind_symbol(handle, "WasmEdge_VMInstantiate", api.VMInstantiate) &&
        bind_symbol(handle, "WasmEdge_VMExecute", api.VMExecute) &&
        bind_symbol(handle, "WasmEdge_VMGetActiveModule", api.VMGetActiveModule) &&
        bind_symbol(handle, "WasmEdge_ModuleInstanceFindMemory", api.ModuleInstanceFindMemory) &&
        bind_symbol(handle, "WasmEdge_MemoryInstanceGetPointer", api.MemoryInstanceGetPointer) &&
        bind_symbol(handle, "WasmEdge_StringCreateByCString", api.StringCreateByCString) &&
        bind_symbol(handle, "WasmEdge_StringDelete", api.StringDelete) &&
        bind_symbol(handle, "WasmEdge_ResultOK", api.ResultOK);
    if (ok) {
      api.lib_handle = handle;
      api.loaded = true;
      break;
    }
    close_shared_lib(handle);
  }
  return api;
}

WasmEdgeValue make_i32_val(int32_t v) noexcept {
  WasmEdgeValue out{};
  out.value_lo = static_cast<uint32_t>(v);
  out.type_code = kWasmEdgeValTypeI32;
  return out;
}

}  // namespace

WasmManifestInspection inspect_wasm_binary(const uint8_t* wasm_bytes, size_t wasm_len) {
  WasmManifestInspection result;
  if (!wasm_bytes || wasm_len < 8) {
    result.error = "WASM module is smaller than the 8-byte header.";
    return result;
  }
  if (wasm_bytes[0] != 0x00U || wasm_bytes[1] != 0x61U || wasm_bytes[2] != 0x73U || wasm_bytes[3] != 0x6DU) {
    result.error = "Invalid WASM magic header (expected \\0asm).";
    return result;
  }
  if (wasm_bytes[4] != 0x01U || wasm_bytes[5] != 0x00U || wasm_bytes[6] != 0x00U || wasm_bytes[7] != 0x00U) {
    result.error = "Unsupported WASM binary version (expected version 1).";
    return result;
  }
  result.valid_wasm = true;

  size_t pos = 8;
  while (pos < wasm_len) {
    const uint8_t section_id = wasm_bytes[pos++];
    uint64_t section_len = 0;
    if (!read_uleb128(wasm_bytes, wasm_len, pos, section_len)) {
      result.valid_wasm = false;
      result.error = "Truncated LEB128 section length in WASM binary.";
      return result;
    }
    if (section_len > wasm_len - pos) {
      result.valid_wasm = false;
      result.error = "WASM section length exceeds module bounds.";
      return result;
    }
    const size_t section_end = pos + static_cast<size_t>(section_len);
    if (section_id == 0U) {
      size_t name_pos = pos;
      uint64_t name_len = 0;
      if (!read_uleb128(wasm_bytes, section_end, name_pos, name_len) ||
          name_len > section_end - name_pos) {
        result.valid_wasm = false;
        result.error = "Malformed custom section name in WASM binary.";
        return result;
      }
      std::string name(
          reinterpret_cast<const char*>(wasm_bytes + name_pos),
          static_cast<size_t>(name_len));
      const size_t payload_start = name_pos + static_cast<size_t>(name_len);
      if (name == "sds.manifest" || name == "sdm.manifest") {
        result.found_manifest = true;
        result.section_name = name;
        result.manifest_bytes.assign(wasm_bytes + payload_start, wasm_bytes + section_end);
        return result;
      }
    }
    pos = section_end;
  }
  return result;
}

WasmEdgeModuleInstance::~WasmEdgeModuleInstance() {
  const auto& api = get_wasmedge_api();
  if (api.loaded) {
    if (vm_ctx_) {
      api.VMDelete(vm_ctx_);
      vm_ctx_ = nullptr;
    }
    if (config_ctx_) {
      api.ConfigureDelete(config_ctx_);
      config_ctx_ = nullptr;
    }
  }
}

bool WasmEdgeModuleInstance::library_available() noexcept {
  return get_wasmedge_api().loaded;
}

sdm_status_t WasmEdgeModuleInstance::load(
    const std::string& module_id,
    const uint8_t* wasm_bytes,
    size_t wasm_len,
    std::string& error_out) {
  auto inspection = inspect_wasm_binary(wasm_bytes, wasm_len);
  if (!inspection.valid_wasm) {
    error_out = inspection.error;
    return SDM_ERR_INVALID_ARGUMENT;
  }

  const auto& api = get_wasmedge_api();
  if (!api.loaded) {
    error_out = "WasmEdge C shared library is not installed on this host (set SDM_WASMEDGE_LIB_PATH to enable in-process WASM execution).";
    return SDM_ERR_WASMEDGE_UNAVAILABLE;
  }

  config_ctx_ = api.ConfigureCreate();
  if (!config_ctx_) {
    error_out = "WasmEdge_ConfigureCreate returned null.";
    return SDM_ERR_OUT_OF_MEMORY;
  }
  api.ConfigureAddHostRegistration(config_ctx_, kWasmEdgeHostRegWasi);

  vm_ctx_ = api.VMCreate(config_ctx_, nullptr);
  if (!vm_ctx_) {
    error_out = "WasmEdge_VMCreate returned null.";
    return SDM_ERR_OUT_OF_MEMORY;
  }

  if (!api.ResultOK(api.VMLoadWasmFromBuffer(vm_ctx_, wasm_bytes, static_cast<uint32_t>(wasm_len)))) {
    error_out = "WasmEdge_VMLoadWasmFromBuffer rejected the WASM binary.";
    return SDM_ERR_INVOCATION_FAILED;
  }
  if (!api.ResultOK(api.VMValidate(vm_ctx_))) {
    error_out = "WasmEdge_VMValidate rejected the WASM binary.";
    return SDM_ERR_INVOCATION_FAILED;
  }
  if (!api.ResultOK(api.VMInstantiate(vm_ctx_))) {
    error_out = "WasmEdge_VMInstantiate failed.";
    return SDM_ERR_INVOCATION_FAILED;
  }

  module_id_ = module_id;
  manifest_bytes_ = std::move(inspection.manifest_bytes);
  return SDM_OK;
}

sdm_status_t WasmEdgeModuleInstance::invoke_direct(
    const uint8_t* input_bytes,
    size_t input_len,
    std::vector<uint8_t>& output_bytes,
    std::string& error_out) {
  const auto& api = get_wasmedge_api();
  if (!api.loaded || !vm_ctx_) {
    error_out = "WasmEdge module instance is not active.";
    return SDM_ERR_WASMEDGE_UNAVAILABLE;
  }

  WasmEdgeString fn_malloc = api.StringCreateByCString("malloc");
  WasmEdgeString fn_free = api.StringCreateByCString("free");
  WasmEdgeString fn_invoke = api.StringCreateByCString("plugin_invoke_stream");
  WasmEdgeString mem_name = api.StringCreateByCString("memory");

  const void* mod = api.VMGetActiveModule(vm_ctx_);
  void* mem = mod ? api.ModuleInstanceFindMemory(const_cast<void*>(mod), mem_name) : nullptr;
  if (!mem) {
    api.StringDelete(fn_malloc);
    api.StringDelete(fn_free);
    api.StringDelete(fn_invoke);
    api.StringDelete(mem_name);
    error_out = "WASM module does not export linear memory.";
    return SDM_ERR_INVOCATION_FAILED;
  }

  WasmEdgeValue alloc_params[1] = {make_i32_val(static_cast<int32_t>(input_len))};
  WasmEdgeValue alloc_returns[1] = {};
  if (!api.ResultOK(api.VMExecute(vm_ctx_, fn_malloc, alloc_params, 1, alloc_returns, 1))) {
    api.StringDelete(fn_malloc);
    api.StringDelete(fn_free);
    api.StringDelete(fn_invoke);
    api.StringDelete(mem_name);
    error_out = "WASM module malloc export failed.";
    return SDM_ERR_INVOCATION_FAILED;
  }

  const uint32_t guest_in_ptr = static_cast<uint32_t>(alloc_returns[0].value_lo);
  uint8_t* host_in_ptr = api.MemoryInstanceGetPointer(mem, guest_in_ptr, static_cast<uint32_t>(input_len));
  if (!host_in_ptr) {
    api.StringDelete(fn_malloc);
    api.StringDelete(fn_free);
    api.StringDelete(fn_invoke);
    api.StringDelete(mem_name);
    error_out = "WASM linear memory out of bounds for input buffer.";
    return SDM_ERR_INVOCATION_FAILED;
  }
  std::memcpy(host_in_ptr, input_bytes, input_len);

  const uint32_t out_cap = static_cast<uint32_t>(input_len + 65536U);
  WasmEdgeValue out_alloc_params[1] = {make_i32_val(static_cast<int32_t>(out_cap))};
  WasmEdgeValue out_alloc_returns[1] = {};
  if (!api.ResultOK(api.VMExecute(vm_ctx_, fn_malloc, out_alloc_params, 1, out_alloc_returns, 1))) {
    WasmEdgeValue free_in[1] = {make_i32_val(static_cast<int32_t>(guest_in_ptr))};
    api.VMExecute(vm_ctx_, fn_free, free_in, 1, nullptr, 0);
    api.StringDelete(fn_malloc);
    api.StringDelete(fn_free);
    api.StringDelete(fn_invoke);
    api.StringDelete(mem_name);
    error_out = "WASM module output buffer allocation failed.";
    return SDM_ERR_OUT_OF_MEMORY;
  }
  const uint32_t guest_out_ptr = static_cast<uint32_t>(out_alloc_returns[0].value_lo);

  WasmEdgeValue invoke_params[4] = {
      make_i32_val(static_cast<int32_t>(guest_in_ptr)),
      make_i32_val(static_cast<int32_t>(input_len)),
      make_i32_val(static_cast<int32_t>(guest_out_ptr)),
      make_i32_val(static_cast<int32_t>(out_cap)),
  };
  WasmEdgeValue invoke_returns[1] = {};
  const bool invoked = api.ResultOK(api.VMExecute(vm_ctx_, fn_invoke, invoke_params, 4, invoke_returns, 1));
  const int32_t written = static_cast<int32_t>(invoke_returns[0].value_lo);

  sdm_status_t status = SDM_OK;
  if (!invoked || written <= 0 || static_cast<uint32_t>(written) > out_cap) {
    error_out = "WASM plugin_invoke_stream execution failed or returned invalid length.";
    status = SDM_ERR_INVOCATION_FAILED;
  } else {
    uint8_t* host_out_ptr = api.MemoryInstanceGetPointer(mem, guest_out_ptr, static_cast<uint32_t>(written));
    if (!host_out_ptr) {
      error_out = "WASM linear memory out of bounds for output buffer.";
      status = SDM_ERR_INVOCATION_FAILED;
    } else {
      output_bytes.assign(host_out_ptr, host_out_ptr + written);
    }
  }

  WasmEdgeValue free_in[1] = {make_i32_val(static_cast<int32_t>(guest_in_ptr))};
  WasmEdgeValue free_out[1] = {make_i32_val(static_cast<int32_t>(guest_out_ptr))};
  api.VMExecute(vm_ctx_, fn_free, free_in, 1, nullptr, 0);
  api.VMExecute(vm_ctx_, fn_free, free_out, 1, nullptr, 0);

  api.StringDelete(fn_malloc);
  api.StringDelete(fn_free);
  api.StringDelete(fn_invoke);
  api.StringDelete(mem_name);
  return status;
}

}  // namespace sdm::detail
