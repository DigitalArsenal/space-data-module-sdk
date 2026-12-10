#include "mex.h"
#include "sdm_c_api.h"

#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace {

struct MatlabCallbackRecord {
  mxArray* fn_handle = nullptr;

  ~MatlabCallbackRecord() {
    if (fn_handle) {
      mxDestroyArray(fn_handle);
      fn_handle = nullptr;
    }
  }
};

struct RuntimeSlot {
  sdm_runtime_t* runtime = nullptr;
  std::unordered_map<std::string, std::unique_ptr<MatlabCallbackRecord>> callbacks;

  ~RuntimeSlot() {
    if (runtime) {
      sdm_runtime_destroy(runtime);
      runtime = nullptr;
    }
    callbacks.clear();
  }
};

std::unordered_map<uint64_t, std::unique_ptr<RuntimeSlot>> g_runtimes;
uint64_t g_next_handle_id = 1;
bool g_atexit_registered = false;

void on_mex_exit() {
  g_runtimes.clear();
}

void ensure_atexit() {
  if (!g_atexit_registered) {
    mexAtExit(on_mex_exit);
    g_atexit_registered = true;
  }
}

std::string require_string_arg(const mxArray* arr, const char* arg_name) {
  if (!arr || !mxIsChar(arr)) {
    mexErrMsgIdAndTxt("sdm:mex:InvalidArgument", "Argument '%s' must be a character vector.", arg_name);
  }
  char* utf8 = mxArrayToUTF8String(arr);
  if (!utf8) {
    mexErrMsgIdAndTxt("sdm:mex:InvalidArgument", "Failed to decode UTF-8 string for '%s'.", arg_name);
  }
  std::string out(utf8);
  mxFree(utf8);
  return out;
}

uint64_t require_handle_arg(const mxArray* arr) {
  if (!arr || !mxIsUint64(arr) || mxGetNumberOfElements(arr) != 1) {
    mexErrMsgIdAndTxt("sdm:mex:InvalidHandle", "Runtime handle must be a scalar uint64.");
  }
  const uint64_t* ptr = mxGetUint64s(arr);
  return ptr ? *ptr : 0ULL;
}

RuntimeSlot* lookup_runtime(uint64_t handle_id) {
  auto it = g_runtimes.find(handle_id);
  if (it == g_runtimes.end() || !it->second || !it->second->runtime) {
    mexErrMsgIdAndTxt("sdm:mex:SDM_ERR_NULL_HANDLE", "Invalid or destroyed SDM runtime handle.");
  }
  return it->second.get();
}

std::vector<uint8_t> require_uint8_arg(const mxArray* arr, const char* arg_name) {
  if (!arr || !mxIsUint8(arr)) {
    mexErrMsgIdAndTxt("sdm:mex:InvalidArgument", "Argument '%s' must be a uint8 array.", arg_name);
  }
  const size_t n = mxGetNumberOfElements(arr);
  std::vector<uint8_t> out(n);
  if (n > 0) {
    const uint8_t* src = mxGetUint8s(arr);
    std::memcpy(out.data(), src, n);
  }
  return out;
}

mxArray* make_uint8_row(const uint8_t* data, size_t len) {
  mxArray* out = mxCreateNumericMatrix(1, len, mxUINT8_CLASS, mxREAL);
  if (len > 0 && data) {
    std::memcpy(mxGetUint8s(out), data, len);
  }
  return out;
}

mxArray* make_uint64_scalar(uint64_t val) {
  mxArray* out = mxCreateNumericMatrix(1, 1, mxUINT64_CLASS, mxREAL);
  *mxGetUint64s(out) = val;
  return out;
}

mxArray* make_uint32_scalar(uint32_t val) {
  mxArray* out = mxCreateNumericMatrix(1, 1, mxUINT32_CLASS, mxREAL);
  *mxGetUint32s(out) = val;
  return out;
}

[[noreturn]] void throw_sdm_status(sdm_status_t status, const sdm_runtime_t* rt = nullptr) {
  const std::string err_id = std::string("sdm:native:") + sdm_status_string(status);
  const char* msg = rt ? sdm_last_error_message(rt) : nullptr;
  if (!msg || msg[0] == '\0') {
    msg = sdm_status_string(status);
  }
  mexErrMsgIdAndTxt(err_id.c_str(), "SDM error %d (%s): %s", static_cast<int>(status), sdm_status_string(status), msg);
  /* Unreachable in MATLAB; fallback loop prevents compiler noreturn warning. */
  for (;;) {}
}

mxArray* build_frames_struct_array(const std::vector<sdm_frame_info_t>& frames) {
  const char* fields[] = {
      "frameOffset",
      "payloadOffset",
      "payloadLength",
      "rootTableOffset",
      "fileIdentifier",
      "sha256Hex",
  };
  mxArray* arr = mxCreateStructMatrix(1, frames.size(), 6, fields);
  for (size_t i = 0; i < frames.size(); ++i) {
    const auto& f = frames[i];
    char hex[65];
    static constexpr char kHex[] = "0123456789abcdef";
    for (size_t b = 0; b < 32; ++b) {
      hex[b * 2] = kHex[(f.sha256[b] >> 4) & 0x0FU];
      hex[b * 2 + 1] = kHex[f.sha256[b] & 0x0FU];
    }
    hex[64] = '\0';
    mxSetField(arr, i, "frameOffset", make_uint32_scalar(f.frame_offset));
    mxSetField(arr, i, "payloadOffset", make_uint32_scalar(f.payload_offset));
    mxSetField(arr, i, "payloadLength", make_uint32_scalar(f.payload_length));
    mxSetField(arr, i, "rootTableOffset", make_uint32_scalar(f.root_table_offset));
    mxSetField(arr, i, "fileIdentifier", mxCreateString(f.file_identifier));
    mxSetField(arr, i, "sha256Hex", mxCreateString(hex));
  }
  return arr;
}

mxArray* build_envelope_struct(const uint8_t* env_bytes, size_t env_len) {
  sdm_envelope_header_t hdr{};
  const uint8_t* payload_ptr = nullptr;
  size_t payload_len = 0;
  sdm_status_t st = sdm_envelope_verify(env_bytes, env_len, &hdr, &payload_ptr, &payload_len);
  if (st != SDM_OK) {
    throw_sdm_status(st);
  }

  size_t count = 0;
  st = sdm_frame_decode_stream(payload_ptr, payload_len, nullptr, 0, &count);
  if (st != SDM_OK) {
    throw_sdm_status(st);
  }
  std::vector<sdm_frame_info_t> frames(count);
  size_t actual = 0;
  st = sdm_frame_decode_stream(payload_ptr, payload_len, frames.data(), frames.size(), &actual);
  if (st != SDM_OK) {
    throw_sdm_status(st);
  }
  frames.resize(actual);

  char payload_sha_hex[65];
  static constexpr char kHex[] = "0123456789abcdef";
  for (size_t b = 0; b < 32; ++b) {
    payload_sha_hex[b * 2] = kHex[(hdr.payload_sha256[b] >> 4) & 0x0FU];
    payload_sha_hex[b * 2 + 1] = kHex[hdr.payload_sha256[b] & 0x0FU];
  }
  payload_sha_hex[64] = '\0';

  const char* fields[] = {
      "version",
      "flags",
      "status",
      "recordCount",
      "primaryFileId",
      "payloadLength",
      "payloadSha256Hex",
      "envelopeBytes",
      "payloadBytes",
      "frames",
  };
  mxArray* out = mxCreateStructMatrix(1, 1, 10, fields);
  mxSetField(out, 0, "version", make_uint32_scalar(hdr.version));
  mxSetField(out, 0, "flags", make_uint32_scalar(hdr.flags));
  mxSetField(out, 0, "status", make_uint32_scalar(hdr.status));
  mxSetField(out, 0, "recordCount", make_uint32_scalar(hdr.record_count));
  mxSetField(out, 0, "primaryFileId", mxCreateString(hdr.primary_file_id));
  mxSetField(out, 0, "payloadLength", make_uint32_scalar(hdr.payload_length));
  mxSetField(out, 0, "payloadSha256Hex", mxCreateString(payload_sha_hex));
  mxSetField(out, 0, "envelopeBytes", make_uint8_row(env_bytes, env_len));
  mxSetField(out, 0, "payloadBytes", make_uint8_row(payload_ptr, payload_len));
  mxSetField(out, 0, "frames", build_frames_struct_array(frames));
  return out;
}

/* Native -> MATLAB two-way callback trampoline via mexCallMATLABWithTrap("feval", ...). */
sdm_status_t matlab_callback_trampoline(
    const char* method_id,
    const uint8_t* input_bytes,
    size_t input_len,
    uint8_t** out_bytes,
    size_t* out_len,
    void* user_data) {
  if (!user_data || !out_bytes || !out_len) {
    return SDM_ERR_CALLBACK_FAILED;
  }
  auto* rec = static_cast<MatlabCallbackRecord*>(user_data);
  if (!rec->fn_handle) {
    return SDM_ERR_CALLBACK_FAILED;
  }

  mxArray* rhs[3];
  rhs[0] = rec->fn_handle;
  rhs[1] = mxCreateString(method_id ? method_id : "");
  rhs[2] = make_uint8_row(input_bytes, input_len);

  mxArray* lhs[1] = {nullptr};
  mxArray* exception = mexCallMATLABWithTrap(1, lhs, 3, rhs, "feval");

  mxDestroyArray(rhs[1]);
  mxDestroyArray(rhs[2]);

  if (exception != nullptr) {
    mxDestroyArray(exception);
    if (lhs[0]) {
      mxDestroyArray(lhs[0]);
    }
    return SDM_ERR_CALLBACK_FAILED;
  }

  if (!lhs[0] || !mxIsUint8(lhs[0])) {
    if (lhs[0]) {
      mxDestroyArray(lhs[0]);
    }
    return SDM_ERR_CALLBACK_FAILED;
  }

  const size_t n = mxGetNumberOfElements(lhs[0]);
  if (n == 0) {
    mxDestroyArray(lhs[0]);
    return SDM_ERR_CALLBACK_FAILED;
  }

  auto* mem = static_cast<uint8_t*>(sdm_alloc(n));
  if (!mem) {
    mxDestroyArray(lhs[0]);
    return SDM_ERR_OUT_OF_MEMORY;
  }
  std::memcpy(mem, mxGetUint8s(lhs[0]), n);
  mxDestroyArray(lhs[0]);

  *out_bytes = mem;
  *out_len = n;
  return SDM_OK;
}

}  // namespace

void mexFunction(int nlhs, mxArray* plhs[], int nrhs, const mxArray* prhs[]) {
  (void)nlhs;
  ensure_atexit();

  if (nrhs < 1) {
    mexErrMsgIdAndTxt("sdm:mex:Usage", "Expected action name as first argument.");
  }

  const std::string action = require_string_arg(prhs[0], "action");

  if (action == "create") {
    sdm_runtime_t* rt = sdm_runtime_create();
    if (!rt) {
      throw_sdm_status(SDM_ERR_OUT_OF_MEMORY);
    }
    const uint64_t id = g_next_handle_id++;
    auto slot = std::make_unique<RuntimeSlot>();
    slot->runtime = rt;
    g_runtimes.emplace(id, std::move(slot));
    plhs[0] = make_uint64_scalar(id);
    return;
  }

  if (action == "destroy") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "destroy requires runtime handle.");
    }
    const uint64_t id = require_handle_arg(prhs[1]);
    g_runtimes.erase(id);
    return;
  }

  if (action == "manifest") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "manifest requires runtime handle.");
    }
    RuntimeSlot* slot = lookup_runtime(require_handle_arg(prhs[1]));
    sdm_manifest_info_t info{};
    sdm_status_t st = sdm_get_manifest(slot->runtime, &info);
    if (st != SDM_OK) {
      throw_sdm_status(st, slot->runtime);
    }

    const char* method_fields[] = {"methodId", "inputFileId", "outputFileId", "flags"};
    mxArray* methods = mxCreateStructMatrix(1, info.method_count, 4, method_fields);
    for (uint32_t i = 0; i < info.method_count; ++i) {
      sdm_method_descriptor_t md{};
      st = sdm_get_method_descriptor(slot->runtime, i, &md);
      if (st != SDM_OK) {
        mxDestroyArray(methods);
        throw_sdm_status(st, slot->runtime);
      }
      mxSetField(methods, i, "methodId", mxCreateString(md.method_id));
      mxSetField(methods, i, "inputFileId", mxCreateString(md.input_file_id));
      mxSetField(methods, i, "outputFileId", mxCreateString(md.output_file_id));
      mxSetField(methods, i, "flags", make_uint32_scalar(md.flags));
    }

    const char* fields[] = {
        "pluginId",
        "name",
        "version",
        "runtimeBackend",
        "methodCount",
        "abiVersion",
        "methods",
    };
    mxArray* out = mxCreateStructMatrix(1, 1, 7, fields);
    mxSetField(out, 0, "pluginId", mxCreateString(info.plugin_id));
    mxSetField(out, 0, "name", mxCreateString(info.name));
    mxSetField(out, 0, "version", mxCreateString(info.version));
    mxSetField(out, 0, "runtimeBackend", mxCreateString(info.runtime_backend));
    mxSetField(out, 0, "methodCount", make_uint32_scalar(info.method_count));
    mxSetField(out, 0, "abiVersion", make_uint32_scalar(info.abi_version));
    mxSetField(out, 0, "methods", methods);
    plhs[0] = out;
    return;
  }

  if (action == "sha256") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "sha256 requires uint8 payload.");
    }
    const auto data = require_uint8_arg(prhs[1], "bytes");
    char hex[65];
    sdm_status_t st = sdm_sha256_hex(data.empty() ? nullptr : data.data(), data.size(), hex);
    if (st != SDM_OK) {
      throw_sdm_status(st);
    }
    plhs[0] = mxCreateString(hex);
    return;
  }

  if (action == "verify_flatbuffer") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "verify_flatbuffer requires uint8 payload.");
    }
    const auto fb = require_uint8_arg(prhs[1], "fbBytes");
    std::string expected;
    if (nrhs >= 3 && prhs[2] != nullptr && mxGetNumberOfElements(prhs[2]) > 0) {
      expected = require_string_arg(prhs[2], "expectedFileId");
    }
    sdm_frame_info_t info{};
    sdm_status_t st = sdm_verify_flatbuffer(
        fb.data(), fb.size(), expected.empty() ? nullptr : expected.c_str(), &info);
    if (st != SDM_OK) {
      throw_sdm_status(st);
    }
    plhs[0] = build_frames_struct_array({info});
    return;
  }

  if (action == "pack_frame") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "pack_frame requires uint8 payload.");
    }
    const auto fb = require_uint8_arg(prhs[1], "fbBytes");
    uint8_t* out_ptr = nullptr;
    size_t out_len = 0;
    sdm_status_t st = sdm_frame_encode(fb.data(), fb.size(), &out_ptr, &out_len);
    if (st != SDM_OK) {
      throw_sdm_status(st);
    }
    plhs[0] = make_uint8_row(out_ptr, out_len);
    sdm_free(out_ptr);
    return;
  }

  if (action == "pack_batch") {
    if (nrhs < 2 || !mxIsCell(prhs[1])) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "pack_batch requires a cell array of uint8 arrays.");
    }
    const size_t count = mxGetNumberOfElements(prhs[1]);
    std::vector<std::vector<uint8_t>> records;
    std::vector<const uint8_t*> ptrs;
    std::vector<size_t> lens;
    records.reserve(count);
    ptrs.reserve(count);
    lens.reserve(count);
    for (size_t i = 0; i < count; ++i) {
      records.push_back(require_uint8_arg(mxGetCell(prhs[1], i), "records{i}"));
      ptrs.push_back(records.back().data());
      lens.push_back(records.back().size());
    }
    uint8_t* out_ptr = nullptr;
    size_t out_len = 0;
    sdm_status_t st = sdm_frame_encode_batch(
        ptrs.empty() ? nullptr : ptrs.data(),
        lens.empty() ? nullptr : lens.data(),
        count,
        &out_ptr,
        &out_len);
    if (st != SDM_OK) {
      throw_sdm_status(st);
    }
    plhs[0] = make_uint8_row(out_ptr, out_len);
    sdm_free(out_ptr);
    return;
  }

  if (action == "decode_stream") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "decode_stream requires uint8 stream bytes.");
    }
    const auto stream = require_uint8_arg(prhs[1], "streamBytes");
    size_t count = 0;
    sdm_status_t st = sdm_frame_decode_stream(stream.data(), stream.size(), nullptr, 0, &count);
    if (st != SDM_OK) {
      throw_sdm_status(st);
    }
    std::vector<sdm_frame_info_t> frames(count);
    size_t actual = 0;
    st = sdm_frame_decode_stream(stream.data(), stream.size(), frames.data(), frames.size(), &actual);
    if (st != SDM_OK) {
      throw_sdm_status(st);
    }
    frames.resize(actual);
    plhs[0] = build_frames_struct_array(frames);
    return;
  }

  if (action == "verify_envelope") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "verify_envelope requires uint8 envelope bytes.");
    }
    const auto env = require_uint8_arg(prhs[1], "envBytes");
    plhs[0] = build_envelope_struct(env.data(), env.size());
    return;
  }

  if (action == "invoke") {
    if (nrhs < 4) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "invoke requires (handle, methodId, inputBytes).");
    }
    RuntimeSlot* slot = lookup_runtime(require_handle_arg(prhs[1]));
    const std::string method_id = require_string_arg(prhs[2], "methodId");
    const auto input = require_uint8_arg(prhs[3], "inputBytes");
    uint8_t* out_ptr = nullptr;
    size_t out_len = 0;
    sdm_status_t st = sdm_invoke(
        slot->runtime, method_id.c_str(), input.data(), input.size(), &out_ptr, &out_len);
    if (st != SDM_OK) {
      throw_sdm_status(st, slot->runtime);
    }
    mxArray* env_struct = nullptr;
    try {
      env_struct = build_envelope_struct(out_ptr, out_len);
    } catch (...) {
      sdm_free(out_ptr);
      throw;
    }
    sdm_free(out_ptr);
    plhs[0] = env_struct;
    return;
  }

  if (action == "register_callback") {
    if (nrhs < 6) {
      mexErrMsgIdAndTxt(
          "sdm:mex:Usage",
          "register_callback requires (handle, methodId, inputFileId, outputFileId, fnHandle).");
    }
    RuntimeSlot* slot = lookup_runtime(require_handle_arg(prhs[1]));
    const std::string method_id = require_string_arg(prhs[2], "methodId");
    const std::string input_file_id = require_string_arg(prhs[3], "inputFileId");
    const std::string output_file_id = require_string_arg(prhs[4], "outputFileId");
    if (!mxIsClass(prhs[5], "function_handle")) {
      mexErrMsgIdAndTxt("sdm:mex:InvalidCallback", "Callback argument must be a MATLAB function_handle.");
    }

    auto record = std::make_unique<MatlabCallbackRecord>();
    record->fn_handle = mxDuplicateArray(prhs[5]);
    mexMakeArrayPersistent(record->fn_handle);
    MatlabCallbackRecord* raw_rec = record.get();

    sdm_status_t st = sdm_register_callback(
        slot->runtime,
        method_id.c_str(),
        input_file_id.c_str(),
        output_file_id.c_str(),
        &matlab_callback_trampoline,
        raw_rec);
    if (st != SDM_OK) {
      throw_sdm_status(st, slot->runtime);
    }
    slot->callbacks[method_id] = std::move(record);
    return;
  }

  if (action == "unregister_method") {
    if (nrhs < 3) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "unregister_method requires (handle, methodId).");
    }
    RuntimeSlot* slot = lookup_runtime(require_handle_arg(prhs[1]));
    const std::string method_id = require_string_arg(prhs[2], "methodId");
    sdm_status_t st = sdm_unregister_method(slot->runtime, method_id.c_str());
    if (st != SDM_OK) {
      throw_sdm_status(st, slot->runtime);
    }
    slot->callbacks.erase(method_id);
    return;
  }

  if (action == "inspect_wasm_manifest") {
    if (nrhs < 2) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "inspect_wasm_manifest requires uint8 wasmBytes.");
    }
    const auto wasm = require_uint8_arg(prhs[1], "wasmBytes");
    uint8_t* out_ptr = nullptr;
    size_t out_len = 0;
    sdm_status_t st = sdm_inspect_wasm_manifest(wasm.data(), wasm.size(), &out_ptr, &out_len);
    if (st != SDM_OK) {
      throw_sdm_status(st);
    }
    plhs[0] = make_uint8_row(out_ptr, out_len);
    sdm_free(out_ptr);
    return;
  }

  if (action == "load_wasm_module") {
    if (nrhs < 4) {
      mexErrMsgIdAndTxt("sdm:mex:Usage", "load_wasm_module requires (handle, moduleId, wasmBytes).");
    }
    RuntimeSlot* slot = lookup_runtime(require_handle_arg(prhs[1]));
    const std::string module_id = require_string_arg(prhs[2], "moduleId");
    const auto wasm = require_uint8_arg(prhs[3], "wasmBytes");
    sdm_status_t st = sdm_load_wasm_module(slot->runtime, module_id.c_str(), wasm.data(), wasm.size());
    if (st != SDM_OK) {
      throw_sdm_status(st, slot->runtime);
    }
    return;
  }

  if (action == "wasmedge_available") {
    plhs[0] = mxCreateLogicalScalar(sdm_wasmedge_available() != 0);
    return;
  }

  mexErrMsgIdAndTxt("sdm:mex:UnknownAction", "Unknown sdm_mex action: '%s'.", action.c_str());
}
