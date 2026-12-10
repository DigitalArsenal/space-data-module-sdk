#include "mex.h"
#include "sdm_c_api.h"

#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

struct MexError : std::runtime_error {
  std::string id;
  MexError(std::string err_id, std::string msg)
      : std::runtime_error(msg), id(std::move(err_id)) {}
};

struct mxArray_tag {
  mxClassID class_id = mxUNKNOWN_CLASS;
  std::string class_name;
  std::string str_val;
  std::vector<uint8_t> u8_val;
  std::vector<uint32_t> u32_val;
  std::vector<uint64_t> u64_val;
  bool bool_val = false;
  std::vector<mxArray*> cell_val;
  std::vector<std::unordered_map<std::string, mxArray*>> struct_val;
  std::function<mxArray*(const std::string&, const std::vector<uint8_t>&)> fn_val;
  bool persistent = false;
};

namespace {
std::vector<void (*)()> g_exit_handlers;
}

extern "C" {

int mxIsChar(const mxArray* pm) { return pm && pm->class_id == mxCHAR_CLASS ? 1 : 0; }
int mxIsUint8(const mxArray* pm) { return pm && pm->class_id == mxUINT8_CLASS ? 1 : 0; }
int mxIsUint32(const mxArray* pm) { return pm && pm->class_id == mxUINT32_CLASS ? 1 : 0; }
int mxIsUint64(const mxArray* pm) { return pm && pm->class_id == mxUINT64_CLASS ? 1 : 0; }
int mxIsCell(const mxArray* pm) { return pm && pm->class_id == mxCELL_CLASS ? 1 : 0; }
int mxIsClass(const mxArray* pm, const char* class_name) {
  return pm && class_name && pm->class_name == class_name ? 1 : 0;
}

size_t mxGetNumberOfElements(const mxArray* pm) {
  if (!pm) return 0;
  switch (pm->class_id) {
    case mxCHAR_CLASS: return pm->str_val.size();
    case mxUINT8_CLASS: return pm->u8_val.size();
    case mxUINT32_CLASS: return pm->u32_val.size();
    case mxUINT64_CLASS: return pm->u64_val.size();
    case mxCELL_CLASS: return pm->cell_val.size();
    case mxSTRUCT_CLASS: return pm->struct_val.size();
    case mxLOGICAL_CLASS: return 1;
    case mxFUNCTION_CLASS: return 1;
    default: return 0;
  }
}

uint8_t* mxGetUint8s(const mxArray* pm) {
  return pm && pm->class_id == mxUINT8_CLASS ? const_cast<uint8_t*>(pm->u8_val.data()) : nullptr;
}

uint32_t* mxGetUint32s(const mxArray* pm) {
  return pm && pm->class_id == mxUINT32_CLASS ? const_cast<uint32_t*>(pm->u32_val.data()) : nullptr;
}

uint64_t* mxGetUint64s(const mxArray* pm) {
  return pm && pm->class_id == mxUINT64_CLASS ? const_cast<uint64_t*>(pm->u64_val.data()) : nullptr;
}

char* mxArrayToUTF8String(const mxArray* pm) {
  if (!pm || pm->class_id != mxCHAR_CLASS) return nullptr;
  char* dup = static_cast<char*>(std::malloc(pm->str_val.size() + 1));
  if (!dup) return nullptr;
  std::memcpy(dup, pm->str_val.data(), pm->str_val.size());
  dup[pm->str_val.size()] = '\0';
  return dup;
}

void mxFree(void* ptr) { std::free(ptr); }

mxArray* mxCreateString(const char* str) {
  auto* arr = new mxArray_tag();
  arr->class_id = mxCHAR_CLASS;
  arr->class_name = "char";
  arr->str_val = str ? str : "";
  return arr;
}

mxArray* mxCreateNumericMatrix(mwSize m, mwSize n, mxClassID classid, mxComplexity) {
  auto* arr = new mxArray_tag();
  arr->class_id = classid;
  const size_t total = m * n;
  if (classid == mxUINT8_CLASS) {
    arr->class_name = "uint8";
    arr->u8_val.resize(total, 0);
  } else if (classid == mxUINT32_CLASS) {
    arr->class_name = "uint32";
    arr->u32_val.resize(total, 0);
  } else if (classid == mxUINT64_CLASS) {
    arr->class_name = "uint64";
    arr->u64_val.resize(total, 0);
  }
  return arr;
}

mxArray* mxCreateLogicalScalar(int value) {
  auto* arr = new mxArray_tag();
  arr->class_id = mxLOGICAL_CLASS;
  arr->class_name = "logical";
  arr->bool_val = (value != 0);
  return arr;
}

mxArray* mxCreateCellMatrix(mwSize m, mwSize n) {
  auto* arr = new mxArray_tag();
  arr->class_id = mxCELL_CLASS;
  arr->class_name = "cell";
  arr->cell_val.assign(m * n, nullptr);
  return arr;
}

void mxSetCell(mxArray* pm, mwIndex index, mxArray* value) {
  if (pm && pm->class_id == mxCELL_CLASS && index < pm->cell_val.size()) {
    pm->cell_val[index] = value;
  }
}

mxArray* mxGetCell(const mxArray* pm, mwIndex index) {
  if (!pm || pm->class_id != mxCELL_CLASS || index >= pm->cell_val.size()) return nullptr;
  return pm->cell_val[index];
}

mxArray* mxCreateStructMatrix(mwSize m, mwSize n, int nfields, const char** fieldnames) {
  auto* arr = new mxArray_tag();
  arr->class_id = mxSTRUCT_CLASS;
  arr->class_name = "struct";
  arr->struct_val.resize(m * n);
  for (auto& elem : arr->struct_val) {
    for (int f = 0; f < nfields; ++f) {
      elem[fieldnames[f]] = nullptr;
    }
  }
  return arr;
}

void mxSetField(mxArray* pm, mwIndex index, const char* fieldname, mxArray* value) {
  if (pm && pm->class_id == mxSTRUCT_CLASS && index < pm->struct_val.size() && fieldname) {
    pm->struct_val[index][fieldname] = value;
  }
}

mxArray* mxGetField(const mxArray* pm, mwIndex index, const char* fieldname) {
  if (!pm || pm->class_id != mxSTRUCT_CLASS || index >= pm->struct_val.size() || !fieldname) {
    return nullptr;
  }
  auto it = pm->struct_val[index].find(fieldname);
  return it != pm->struct_val[index].end() ? it->second : nullptr;
}

mxArray* mxDuplicateArray(const mxArray* in) {
  if (!in) return nullptr;
  auto* copy = new mxArray_tag(*in);
  copy->persistent = false;
  for (auto& c : copy->cell_val) {
    c = mxDuplicateArray(c);
  }
  for (auto& elem : copy->struct_val) {
    for (auto& kv : elem) {
      kv.second = mxDuplicateArray(kv.second);
    }
  }
  return copy;
}

void mxDestroyArray(mxArray* pm) {
  if (!pm) return;
  for (auto* c : pm->cell_val) {
    mxDestroyArray(c);
  }
  for (auto& elem : pm->struct_val) {
    for (auto& kv : elem) {
      mxDestroyArray(kv.second);
    }
  }
  delete pm;
}

void mexErrMsgIdAndTxt(const char* identifier, const char* fmt, ...) {
  char buf[1024];
  va_list ap;
  va_start(ap, fmt);
  std::vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  throw MexError(identifier ? identifier : "sdm:mex:Error", buf);
}

int mexAtExit(void (*exit_fcn)(void)) {
  if (exit_fcn) {
    g_exit_handlers.push_back(exit_fcn);
  }
  return 0;
}

void mexMakeArrayPersistent(mxArray* pm) {
  if (pm) {
    pm->persistent = true;
  }
}

mxArray* mexCallMATLABWithTrap(
    int nlhs,
    mxArray* plhs[],
    int nrhs,
    mxArray* prhs[],
    const char* fcn_name) {
  try {
    if (!fcn_name || std::strcmp(fcn_name, "feval") != 0 || nrhs < 3 || !prhs[0] ||
        !mxIsClass(prhs[0], "function_handle") || !prhs[0]->fn_val) {
      return mxCreateString("Invalid feval invocation in MEX harness");
    }
    const std::string method_id = prhs[1]->str_val;
    const std::vector<uint8_t> input = prhs[2]->u8_val;
    mxArray* res = prhs[0]->fn_val(method_id, input);
    if (nlhs >= 1) {
      plhs[0] = res;
    } else {
      mxDestroyArray(res);
    }
    return nullptr;
  } catch (const std::exception& ex) {
    return mxCreateString(ex.what());
  }
}

}  // extern "C"

namespace {

struct MxGuard {
  mxArray* ptr = nullptr;
  explicit MxGuard(mxArray* p = nullptr) : ptr(p) {}
  ~MxGuard() { mxDestroyArray(ptr); }
  MxGuard(const MxGuard&) = delete;
  MxGuard& operator=(const MxGuard&) = delete;
  MxGuard(MxGuard&& o) noexcept : ptr(o.ptr) { o.ptr = nullptr; }
};

mxArray* make_u8(const std::vector<uint8_t>& v) {
  mxArray* a = mxCreateNumericMatrix(1, v.size(), mxUINT8_CLASS, mxREAL);
  if (!v.empty()) {
    std::memcpy(mxGetUint8s(a), v.data(), v.size());
  }
  return a;
}

mxArray* make_u64(uint64_t v) {
  mxArray* a = mxCreateNumericMatrix(1, 1, mxUINT64_CLASS, mxREAL);
  *mxGetUint64s(a) = v;
  return a;
}

mxArray* make_fn_handle(std::function<mxArray*(const std::string&, const std::vector<uint8_t>&)> fn) {
  auto* a = new mxArray_tag();
  a->class_id = mxFUNCTION_CLASS;
  a->class_name = "function_handle";
  a->fn_val = std::move(fn);
  return a;
}

MxGuard call_mex(const std::vector<mxArray*>& args, bool has_output = true) {
  mxArray* lhs[1] = {nullptr};
  std::vector<const mxArray*> const_args(args.begin(), args.end());
  mexFunction(has_output ? 1 : 0, lhs, static_cast<int>(const_args.size()), const_args.data());
  return MxGuard(lhs[0]);
}

std::vector<uint8_t> read_file(const std::string& path) {
  std::ifstream ifs(path, std::ios::binary | std::ios::ate);
  if (!ifs) throw std::runtime_error("Cannot open fixture: " + path);
  const auto sz = ifs.tellg();
  std::vector<uint8_t> buf(static_cast<size_t>(sz));
  ifs.seekg(0);
  if (sz > 0) ifs.read(reinterpret_cast<char*>(buf.data()), sz);
  return buf;
}

void require_true(bool cond, const std::string& msg) {
  if (!cond) throw std::runtime_error("ASSERTION FAILED: " + msg);
}

int status_code_from_err_id(const std::string& id) {
  for (int code = 0; code <= 14; ++code) {
    const std::string suffix = std::string("sdm:native:") + sdm_status_string(static_cast<sdm_status_t>(code));
    if (id == suffix) {
      return code;
    }
  }
  return -1;
}

int expect_mex_error_code(const std::function<void()>& fn) {
  try {
    fn();
  } catch (const MexError& err) {
    const int code = status_code_from_err_id(err.id);
    if (code < 0) {
      throw std::runtime_error("Unexpected MEX error ID: " + err.id + " (" + err.what() + ")");
    }
    return code;
  }
  throw std::runtime_error("Expected MexError, but call succeeded.");
}

std::string sha256_via_mex(const std::vector<uint8_t>& bytes) {
  MxGuard act(mxCreateString("sha256"));
  MxGuard payload(make_u8(bytes));
  MxGuard out = call_mex({act.ptr, payload.ptr});
  return out.ptr->str_val;
}

std::string read_fb_str(const std::vector<uint8_t>& fb, uint32_t table_offset, uint16_t slot) {
  size_t len = 0;
  require_true(sdm_fb_read_string(fb.data(), fb.size(), table_offset, slot, nullptr, 0, &len) == SDM_OK, "fb str probe");
  std::vector<char> buf(len + 1, '\0');
  require_true(sdm_fb_read_string(fb.data(), fb.size(), table_offset, slot, buf.data(), buf.size(), &len) == SDM_OK, "fb str read");
  return std::string(buf.data(), len);
}

std::vector<uint8_t> frame_payload_from_env(const mxArray* env_struct, size_t idx) {
  const auto& payload = mxGetField(env_struct, 0, "payloadBytes")->u8_val;
  const mxArray* frames = mxGetField(env_struct, 0, "frames");
  const uint32_t off = mxGetField(frames, idx, "payloadOffset")->u32_val[0];
  const uint32_t len = mxGetField(frames, idx, "payloadLength")->u32_val[0];
  return std::vector<uint8_t>(payload.begin() + off, payload.begin() + off + len);
}

}  // namespace

int main(int argc, char** argv) {
  try {
    if (argc < 2) {
      std::cerr << "Usage: sdm_mex_harness <fixture_dir>\n";
      return 2;
    }
    const std::string dir = argv[1];

    /* 1. NIST SHA-256 vectors through MEX */
    require_true(
        sha256_via_mex({}) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "MEX SHA-256 empty mismatch");
    require_true(
        sha256_via_mex({'a', 'b', 'c'}) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "MEX SHA-256 'abc' mismatch");

    const auto oem_fb = read_file(dir + "/iss.oem.fb");
    const auto omm_fb = read_file(dir + "/iss.omm.fb");
    const auto pce_fb = read_file(dir + "/eval.pce.fb");
    const auto batch_stream = read_file(dir + "/batch_3.stream");
    const auto bad_id_fb = read_file(dir + "/bad_id.fb");
    const auto truncated_stream = read_file(dir + "/truncated.stream");
    const auto corrupt_vtable_fb = read_file(dir + "/corrupt_vtable.fb");
    const auto minimal_wasm = read_file(dir + "/minimal.wasm");

    /* Create runtime via MEX */
    uint64_t handle_id = 0;
    {
      MxGuard act(mxCreateString("create"));
      MxGuard res = call_mex({act.ptr});
      handle_id = res.ptr->u64_val[0];
      require_true(handle_id != 0, "MEX create returned 0 handle");
    }

    auto invoke_mex = [&](const std::string& method_id, const std::vector<uint8_t>& input) -> MxGuard {
      MxGuard a(mxCreateString("invoke"));
      MxGuard h(make_u64(handle_id));
      MxGuard m(mxCreateString(method_id.c_str()));
      MxGuard d(make_u8(input));
      return call_mex({a.ptr, h.ptr, m.ptr, d.ptr});
    };

    /* 2. Manifest inspection */
    std::string plugin_id, version;
    uint32_t abi_version = 0, method_count = 0;
    {
      MxGuard a(mxCreateString("manifest"));
      MxGuard h(make_u64(handle_id));
      MxGuard m = call_mex({a.ptr, h.ptr});
      plugin_id = mxGetField(m.ptr, 0, "pluginId")->str_val;
      version = mxGetField(m.ptr, 0, "version")->str_val;
      abi_version = mxGetField(m.ptr, 0, "abiVersion")->u32_val[0];
      method_count = mxGetField(m.ptr, 0, "methodCount")->u32_val[0];
      require_true(plugin_id == "com.digitalarsenal.sdm.native", "MEX manifest pluginId mismatch");
      require_true(version == "0.15.1", "MEX manifest version mismatch");
      require_true(abi_version == 1U && method_count == 5U, "MEX manifest counts mismatch");
    }

    /* 3. $OEM, $OMM, $PCE round-trip via MEX */
    MxGuard oem_echo = invoke_mex("sds.echo", oem_fb);
    MxGuard oem_filter = invoke_mex("sds.filter_oem", oem_fb);
    const auto& oem_env_bytes = mxGetField(oem_echo.ptr, 0, "envelopeBytes")->u8_val;
    require_true(oem_env_bytes == mxGetField(oem_filter.ptr, 0, "envelopeBytes")->u8_val, "MEX OEM filter mismatch");
    const auto oem_out_fb = frame_payload_from_env(oem_echo.ptr, 0);
    const uint32_t oem_root = mxGetField(mxGetField(oem_echo.ptr, 0, "frames"), 0, "rootTableOffset")->u32_val[0];
    const std::string oem_class = read_fb_str(oem_out_fb, oem_root, 4);
    const std::string oem_originator = read_fb_str(oem_out_fb, oem_root, 10);

    MxGuard omm_echo = invoke_mex("sds.echo", omm_fb);
    MxGuard omm_filter = invoke_mex("sds.filter_omm", omm_fb);
    const auto& omm_env_bytes = mxGetField(omm_echo.ptr, 0, "envelopeBytes")->u8_val;
    require_true(omm_env_bytes == mxGetField(omm_filter.ptr, 0, "envelopeBytes")->u8_val, "MEX OMM filter mismatch");
    const auto omm_out_fb = frame_payload_from_env(omm_echo.ptr, 0);
    const uint32_t omm_root = mxGetField(mxGetField(omm_echo.ptr, 0, "frames"), 0, "rootTableOffset")->u32_val[0];
    const std::string omm_name = read_fb_str(omm_out_fb, omm_root, 10);
    const std::string omm_id = read_fb_str(omm_out_fb, omm_root, 12);
    uint32_t omm_norad = 0;
    require_true(sdm_fb_read_u32(omm_out_fb.data(), omm_out_fb.size(), omm_root, 58, &omm_norad) == SDM_OK, "OMM norad read");

    MxGuard pce_echo = invoke_mex("sds.echo", pce_fb);
    MxGuard pce_filter = invoke_mex("sds.filter_pce", pce_fb);
    const auto& pce_env_bytes = mxGetField(pce_echo.ptr, 0, "envelopeBytes")->u8_val;
    require_true(pce_env_bytes == mxGetField(pce_filter.ptr, 0, "envelopeBytes")->u8_val, "MEX PCE filter mismatch");
    const auto pce_out_fb = frame_payload_from_env(pce_echo.ptr, 0);
    const uint32_t pce_root = mxGetField(mxGetField(pce_echo.ptr, 0, "frames"), 0, "rootTableOffset")->u32_val[0];
    uint32_t cat_table = 0;
    require_true(sdm_fb_read_table_offset(pce_out_fb.data(), pce_out_fb.size(), pce_root, 4, &cat_table) == SDM_OK, "PCE cat table");
    const std::string pce_cat_id = read_fb_str(pce_out_fb, cat_table, 4);
    const std::string pce_provider = read_fb_str(pce_out_fb, cat_table, 6);

    /* 4. Multi-record batch via MEX pack_batch + normalize_batch */
    std::vector<uint8_t> packed_batch;
    {
      MxGuard a(mxCreateString("pack_batch"));
      MxGuard cell(mxCreateCellMatrix(1, 3));
      mxSetCell(cell.ptr, 0, make_u8(oem_fb));
      mxSetCell(cell.ptr, 1, make_u8(omm_fb));
      mxSetCell(cell.ptr, 2, make_u8(pce_fb));
      MxGuard res = call_mex({a.ptr, cell.ptr});
      packed_batch = res.ptr->u8_val;
      require_true(packed_batch == batch_stream, "MEX pack_batch mismatch");
    }
    MxGuard batch_env = invoke_mex("sds.normalize_batch", packed_batch);
    const auto& batch_env_bytes = mxGetField(batch_env.ptr, 0, "envelopeBytes")->u8_val;

    /* 5. Two-way MATLAB callback registration & round-trip via mexCallMATLABWithTrap("feval", ...) */
    bool matlab_callback_invoked = false;
    {
      MxGuard a(mxCreateString("register_callback"));
      MxGuard h(make_u64(handle_id));
      MxGuard m(mxCreateString("host.reverse_batch"));
      MxGuard in_id(mxCreateString("*"));
      MxGuard out_id(mxCreateString("*"));
      MxGuard fn(make_fn_handle([&](const std::string& called_method, const std::vector<uint8_t>& input_stream) -> mxArray* {
        matlab_callback_invoked = true;
        require_true(called_method == "host.reverse_batch", "Unexpected callback method_id");
        /* Simulate MATLAB callback invoking sdm_mex('decode_stream') and sdm_mex('pack_batch') re-entrantly! */
        MxGuard dec_act(mxCreateString("decode_stream"));
        MxGuard dec_in(make_u8(input_stream));
        MxGuard frames = call_mex({dec_act.ptr, dec_in.ptr});
        const size_t n = mxGetNumberOfElements(frames.ptr);
        MxGuard rev_cell(mxCreateCellMatrix(1, n));
        for (size_t i = 0; i < n; ++i) {
          const size_t src_idx = n - 1 - i;
          const uint32_t off = mxGetField(frames.ptr, src_idx, "payloadOffset")->u32_val[0];
          const uint32_t len = mxGetField(frames.ptr, src_idx, "payloadLength")->u32_val[0];
          std::vector<uint8_t> rec(input_stream.begin() + off, input_stream.begin() + off + len);
          mxSetCell(rev_cell.ptr, i, make_u8(rec));
        }
        MxGuard pack_act(mxCreateString("pack_batch"));
        MxGuard packed = call_mex({pack_act.ptr, rev_cell.ptr});
        mxArray* ret = packed.ptr;
        packed.ptr = nullptr;
        return ret;
      }));
      call_mex({a.ptr, h.ptr, m.ptr, in_id.ptr, out_id.ptr, fn.ptr}, false);
    }

    MxGuard cb_env = invoke_mex("host.reverse_batch", batch_env_bytes);
    require_true(matlab_callback_invoked, "Two-way MATLAB callback was not invoked!");
    const auto& cb_env_bytes = mxGetField(cb_env.ptr, 0, "envelopeBytes")->u8_val;
    const mxArray* cb_frames = mxGetField(cb_env.ptr, 0, "frames");
    require_true(mxGetField(cb_frames, 0, "fileIdentifier")->str_val == "$PCE", "MEX cb frame 0 != $PCE");
    require_true(mxGetField(cb_frames, 1, "fileIdentifier")->str_val == "$OMM", "MEX cb frame 1 != $OMM");
    require_true(mxGetField(cb_frames, 2, "fileIdentifier")->str_val == "$OEM", "MEX cb frame 2 != $OEM");

    /* 6. WASM manifest inspection via MEX */
    std::string wasm_manifest_sha;
    {
      MxGuard a(mxCreateString("inspect_wasm_manifest"));
      MxGuard w(make_u8(minimal_wasm));
      MxGuard res = call_mex({a.ptr, w.ptr});
      wasm_manifest_sha = sha256_via_mex(res.ptr->u8_val);
    }

    /* 7. Negative error refusals via MEX */
    const int err_bad_id = expect_mex_error_code([&] { invoke_mex("sds.echo", bad_id_fb); });
    const int err_truncated = expect_mex_error_code([&] { invoke_mex("sds.echo", truncated_stream); });
    const int err_corrupt = expect_mex_error_code([&] { invoke_mex("sds.echo", corrupt_vtable_fb); });
    const int err_wrong_schema = expect_mex_error_code([&] { invoke_mex("sds.filter_oem", omm_fb); });
    const int err_unknown_method = expect_mex_error_code([&] { invoke_mex("sds.does_not_exist", oem_fb); });
    std::vector<uint8_t> tampered = oem_env_bytes;
    tampered.back() ^= 0xFFU;
    const int err_tampered = expect_mex_error_code([&] { invoke_mex("sds.echo", tampered); });

    /* Destroy runtime cleanly + trigger mexAtExit */
    {
      MxGuard a(mxCreateString("destroy"));
      MxGuard h(make_u64(handle_id));
      call_mex({a.ptr, h.ptr}, false);
    }
    for (auto fn : g_exit_handlers) {
      fn();
    }

    /* Emit deterministic parity report */
    std::cout << "lang=matlab_mex\n";
    std::cout << "manifest.plugin_id=" << plugin_id << "\n";
    std::cout << "manifest.version=" << version << "\n";
    std::cout << "manifest.abi_version=" << abi_version << "\n";
    std::cout << "manifest.method_count=" << method_count << "\n";
    std::cout << "field.oem.classification=" << oem_class << "\n";
    std::cout << "field.oem.originator=" << oem_originator << "\n";
    std::cout << "field.omm.object_name=" << omm_name << "\n";
    std::cout << "field.omm.object_id=" << omm_id << "\n";
    std::cout << "field.omm.norad_cat_id=" << omm_norad << "\n";
    std::cout << "field.pce.catalog_id=" << pce_cat_id << "\n";
    std::cout << "field.pce.provider_id=" << pce_provider << "\n";
    std::cout << "sha256.oem_echo=" << sha256_via_mex(oem_env_bytes) << "\n";
    std::cout << "sha256.oem_payload=" << mxGetField(oem_echo.ptr, 0, "payloadSha256Hex")->str_val << "\n";
    std::cout << "sha256.omm_echo=" << sha256_via_mex(omm_env_bytes) << "\n";
    std::cout << "sha256.omm_payload=" << mxGetField(omm_echo.ptr, 0, "payloadSha256Hex")->str_val << "\n";
    std::cout << "sha256.pce_echo=" << sha256_via_mex(pce_env_bytes) << "\n";
    std::cout << "sha256.pce_payload=" << mxGetField(pce_echo.ptr, 0, "payloadSha256Hex")->str_val << "\n";
    std::cout << "sha256.batch_normalize=" << sha256_via_mex(batch_env_bytes) << "\n";
    std::cout << "sha256.batch_payload=" << mxGetField(batch_env.ptr, 0, "payloadSha256Hex")->str_val << "\n";
    std::cout << "sha256.callback_reverse=" << sha256_via_mex(cb_env_bytes) << "\n";
    std::cout << "sha256.callback_payload=" << mxGetField(cb_env.ptr, 0, "payloadSha256Hex")->str_val << "\n";
    std::cout << "sha256.wasm_manifest=" << wasm_manifest_sha << "\n";
    std::cout << "err.bad_id=" << err_bad_id << "\n";
    std::cout << "err.truncated=" << err_truncated << "\n";
    std::cout << "err.corrupt_vtable=" << err_corrupt << "\n";
    std::cout << "err.wrong_schema=" << err_wrong_schema << "\n";
    std::cout << "err.unknown_method=" << err_unknown_method << "\n";
    std::cout << "err.tampered=" << err_tampered << "\n";
    return 0;
  } catch (const std::exception& ex) {
    std::cerr << "MATLAB MEX HARNESS ERROR: " << ex.what() << "\n";
    return 1;
  }
}
