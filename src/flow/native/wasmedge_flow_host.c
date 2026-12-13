// Native WasmEdge C API bridge for space-data-module-sdk compiled flows.
//
// Hosts one compiled parent flow runtime (`space_data_module_runtime_*` ABI)
// and zero or more isolated isomorphic child module instances (each in its own
// WasmEdge Store + Executor + linear memory + WASI + hostcall bridge) inside a
// single persistent native process driven over binary little-endian framed
// POSIX FIFOs (zero JSON at module/frame/RPC boundaries).

#define _POSIX_C_SOURCE 200809L

#include <wasmedge/wasmedge.h>

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define MAX_INSTANCES 256
#define MAX_WORKERS 32
#define MAX_CALL_ARGS 16
#define MAX_STUB_SPECS 64
#define MAX_IPC_PAYLOAD (256U * 1024U * 1024U)
#define MAX_HOSTCALL_BYTES (64U * 1024U * 1024U)
#define INVOKE_ARENA_ALIGNMENT 8U

// Request opcodes (Node -> C bridge on req.fifo)
enum {
  OP_PING = 1,
  OP_LOAD_INSTANCE = 2,
  OP_UNLOAD_INSTANCE = 3,
  OP_HAS_EXPORT = 4,
  OP_CALL = 5,
  OP_MEM_READ = 6,
  OP_MEM_WRITE = 7,
  OP_MEM_SIZE = 8,
  OP_READ_CSTRING = 9,
  OP_READ_MANIFEST = 10,
  OP_DIRECT_INVOKE = 11,
  OP_SHUTDOWN = 12,
  OP_HOSTCALL_REPLY = 100,
};

// Response message types (C bridge -> Node on res.fifo)
enum {
  MSG_OK = 1,
  MSG_ERROR = 2,
  MSG_HOSTCALL = 3,
};

// OP_LOAD_INSTANCE flags
enum {
  LOAD_FLAG_LEGACY_HOST_COMPAT = 1U << 0,
  LOAD_FLAG_DIRECT_SURFACE = 1U << 1,
  LOAD_FLAG_RUN_RUNTIME_INIT = 1U << 2,
  LOAD_FLAG_LOG_OUTPUT = 1U << 3,
};

// Return kind tags for OP_CALL
enum {
  VAL_KIND_I32 = 0,
  VAL_KIND_I64 = 1,
  VAL_KIND_F32 = 2,
  VAL_KIND_F64 = 3,
};

typedef struct {
  uint8_t *data;
  uint32_t size;
  int32_t status_code;
} HostcallSlot;

typedef struct {
  uint32_t ret_count;
  uint8_t ret_kinds[4];
} ZeroStubSpec;

typedef struct {
  WasmEdge_ModuleInstanceContext *instance;
  WasmEdge_Async *async;
} Worker;

typedef struct {
  bool active;
  bool log_output;
  bool threaded;
  bool closed;
  bool worker_failed;
  uint32_t id;
  int32_t next_tid;
  pthread_mutex_t thread_mutex;
  Worker workers[MAX_WORKERS];

  WasmEdge_ASTModuleContext *ast;
  WasmEdge_StoreContext *store;
  WasmEdge_ExecutorContext *executor;
  WasmEdge_ModuleInstanceContext *wasi;
  WasmEdge_ModuleInstanceContext *env_mod;
  WasmEdge_ModuleInstanceContext *sdn_mod;
  WasmEdge_ModuleInstanceContext *hostcall_mod;
  WasmEdge_ModuleInstanceContext *legacy_flow_host_mod;
  WasmEdge_ModuleInstanceContext *threads_mod;
  WasmEdge_ModuleInstanceContext *module;
  WasmEdge_MemoryInstanceContext *memory;

  ZeroStubSpec stub_specs[MAX_STUB_SPECS];
  uint32_t stub_spec_count;
} FlowInstance;

static int g_req_fd = -1;
static int g_res_fd = -1;
static pthread_mutex_t g_ipc_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_key_t g_hostcall_key;
static WasmEdge_ConfigureContext *g_conf = NULL;
static WasmEdge_LoaderContext *g_loader = NULL;
static WasmEdge_ValidatorContext *g_validator = NULL;
static FlowInstance g_instances[MAX_INSTANCES];

static WasmEdge_String ws_wrap(const char *s) {
  return WasmEdge_StringWrap(s, (uint32_t)strlen(s));
}

static bool ws_eq_cstr(WasmEdge_String s, const char *cstr) {
  size_t len = strlen(cstr);
  return s.Length == len && (len == 0 || memcmp(s.Buf, cstr, len) == 0);
}

static void hostcall_slot_destructor(void *ptr) {
  HostcallSlot *slot = (HostcallSlot *)ptr;
  if (!slot) return;
  free(slot->data);
  free(slot);
}

static HostcallSlot *get_hostcall_slot(void) {
  HostcallSlot *slot = (HostcallSlot *)pthread_getspecific(g_hostcall_key);
  if (!slot) {
    slot = (HostcallSlot *)calloc(1, sizeof(*slot));
    if (slot) {
      pthread_setspecific(g_hostcall_key, slot);
    }
  }
  return slot;
}

static uint32_t read_u32_le(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
         ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
  p[0] = (uint8_t)(v & 0xffU);
  p[1] = (uint8_t)((v >> 8) & 0xffU);
  p[2] = (uint8_t)((v >> 16) & 0xffU);
  p[3] = (uint8_t)((v >> 24) & 0xffU);
}

static void write_u64_le(uint8_t *p, uint64_t v) {
  write_u32_le(p, (uint32_t)(v & 0xffffffffULL));
  write_u32_le(p + 4, (uint32_t)((v >> 32) & 0xffffffffULL));
}

static bool read_exact(int fd, uint8_t *buf, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = read(fd, buf + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    if (n == 0) return false;
    off += (size_t)n;
  }
  return true;
}

static bool write_exact(int fd, const uint8_t *buf, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = write(fd, buf + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    if (n == 0) return false;
    off += (size_t)n;
  }
  return true;
}

static bool send_msg(uint32_t msg_type, const uint8_t *payload, uint32_t len) {
  uint8_t hdr[8];
  write_u32_le(hdr, msg_type);
  write_u32_le(hdr + 4, len);
  if (!write_exact(g_res_fd, hdr, sizeof(hdr))) return false;
  if (len > 0 && !write_exact(g_res_fd, payload, len)) return false;
  return true;
}

static bool send_error(const char *message) {
  const char *msg = message ? message : "unknown error";
  return send_msg(MSG_ERROR, (const uint8_t *)msg, (uint32_t)strlen(msg));
}

static bool send_wasmedge_error(const char *step, WasmEdge_Result res) {
  char buf[512];
  snprintf(buf, sizeof(buf), "wasmedge %s failed: %s", step,
           WasmEdge_ResultGetMessage(res));
  return send_error(buf);
}

static bool recv_msg(uint32_t *out_code, uint8_t **out_payload, uint32_t *out_len) {
  uint8_t hdr[8];
  if (!read_exact(g_req_fd, hdr, sizeof(hdr))) return false;
  uint32_t code = read_u32_le(hdr);
  uint32_t len = read_u32_le(hdr + 4);
  if (len > MAX_IPC_PAYLOAD) return false;
  uint8_t *buf = NULL;
  if (len > 0) {
    buf = (uint8_t *)malloc(len);
    if (!buf) return false;
    if (!read_exact(g_req_fd, buf, len)) {
      free(buf);
      return false;
    }
  }
  *out_code = code;
  *out_payload = buf;
  *out_len = len;
  return true;
}

static uint64_t monotonic_ms(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (uint64_t)now.tv_sec * 1000ULL + (uint64_t)now.tv_nsec / 1000000ULL;
}

// ---------------------------------------------------------------------------
// Host functions: sdn, env, space_data_module_host, sdn_flow_host, wasi.thread-spawn
// ---------------------------------------------------------------------------

static WasmEdge_Result host_clock_now_ms(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  (void)data;
  (void)frame;
  (void)in;
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  int64_t ms = (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
  out[0] = WasmEdge_ValueGenI64(ms);
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_random_bytes(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  FlowInstance *inst = (FlowInstance *)data;
  uint32_t ptr = (uint32_t)WasmEdge_ValueGetI32(in[0]);
  uint32_t len = (uint32_t)WasmEdge_ValueGetI32(in[1]);
  if (len > 8192U) {
    out[0] = WasmEdge_ValueGenI32(-1);
    return WasmEdge_Result_Success;
  }
  WasmEdge_MemoryInstanceContext *mem =
      WasmEdge_CallingFrameGetMemoryInstance(frame, 0);
  if (!mem && inst) mem = inst->memory;
  if (!mem) {
    out[0] = WasmEdge_ValueGenI32(-1);
    return WasmEdge_Result_Success;
  }
  if (len > 0) {
    uint8_t buf[8192];
    int fd = open("/dev/urandom", O_RDONLY);
    if (fd < 0) {
      out[0] = WasmEdge_ValueGenI32(-1);
      return WasmEdge_Result_Success;
    }
    bool ok = read_exact(fd, buf, len);
    close(fd);
    if (!ok) {
      out[0] = WasmEdge_ValueGenI32(-1);
      return WasmEdge_Result_Success;
    }
    WasmEdge_Result res = WasmEdge_MemoryInstanceSetData(mem, buf, ptr, len);
    if (!WasmEdge_ResultOK(res)) {
      out[0] = WasmEdge_ValueGenI32(-1);
      return WasmEdge_Result_Success;
    }
  }
  out[0] = WasmEdge_ValueGenI32(0);
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_log(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  (void)out;
  FlowInstance *inst = (FlowInstance *)data;
  if (!inst || !inst->log_output) return WasmEdge_Result_Success;
  int32_t level = WasmEdge_ValueGetI32(in[0]);
  uint32_t ptr = (uint32_t)WasmEdge_ValueGetI32(in[1]);
  uint32_t len = (uint32_t)WasmEdge_ValueGetI32(in[2]);
  if (len > 4096U) len = 4096U;
  WasmEdge_MemoryInstanceContext *mem =
      WasmEdge_CallingFrameGetMemoryInstance(frame, 0);
  if (!mem) mem = inst->memory;
  if (!mem || len == 0) return WasmEdge_Result_Success;
  uint8_t buf[4097];
  if (WasmEdge_ResultOK(WasmEdge_MemoryInstanceGetData(mem, buf, ptr, len))) {
    buf[len] = '\0';
    fprintf(stderr, "[wasmedge-flow level=%d] %s\n", level, (const char *)buf);
  }
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_zero_stub(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  (void)frame;
  (void)in;
  const ZeroStubSpec *spec = (const ZeroStubSpec *)data;
  if (spec) {
    for (uint32_t i = 0; i < spec->ret_count; ++i) {
      switch (spec->ret_kinds[i]) {
        case VAL_KIND_I64:
          out[i] = WasmEdge_ValueGenI64(0);
          break;
        case VAL_KIND_F32:
          out[i] = WasmEdge_ValueGenF32(0.0f);
          break;
        case VAL_KIND_F64:
          out[i] = WasmEdge_ValueGenF64(0.0);
          break;
        default:
          out[i] = WasmEdge_ValueGenI32(0);
          break;
      }
    }
  }
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_hostcall_call(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  FlowInstance *inst = (FlowInstance *)data;
  WasmEdge_MemoryInstanceContext *mem =
      WasmEdge_CallingFrameGetMemoryInstance(frame, 0);
  if (!mem && inst) mem = inst->memory;
  int32_t op_ptr_i = WasmEdge_ValueGetI32(in[0]);
  int32_t op_len_i = WasmEdge_ValueGetI32(in[1]);
  int32_t payload_ptr_i = WasmEdge_ValueGetI32(in[2]);
  int32_t payload_len_i = WasmEdge_ValueGetI32(in[3]);
  if (!inst || !mem || op_ptr_i < 0 || op_len_i < 0 || payload_ptr_i < 0 ||
      payload_len_i < 0 || (uint32_t)op_len_i > 65536U ||
      (uint32_t)payload_len_i > MAX_HOSTCALL_BYTES) {
    out[0] = WasmEdge_ValueGenI32(1);
    return WasmEdge_Result_Success;
  }
  uint32_t op_len = (uint32_t)op_len_i;
  uint32_t payload_len = (uint32_t)payload_len_i;
  uint32_t msg_len = 12U + op_len + payload_len;
  uint8_t *msg = (uint8_t *)malloc(msg_len);
  if (!msg) return WasmEdge_Result_Fail;
  write_u32_le(msg + 0, inst->id);
  write_u32_le(msg + 4, op_len);
  write_u32_le(msg + 8, payload_len);
  if (op_len > 0) {
    WasmEdge_Result r =
        WasmEdge_MemoryInstanceGetData(mem, msg + 12U, (uint32_t)op_ptr_i, op_len);
    if (!WasmEdge_ResultOK(r)) {
      free(msg);
      return r;
    }
  }
  if (payload_len > 0) {
    WasmEdge_Result r = WasmEdge_MemoryInstanceGetData(
        mem, msg + 12U + op_len, (uint32_t)payload_ptr_i, payload_len);
    if (!WasmEdge_ResultOK(r)) {
      free(msg);
      return r;
    }
  }

  pthread_mutex_lock(&g_ipc_mutex);
  bool sent = send_msg(MSG_HOSTCALL, msg, msg_len);
  free(msg);
  uint32_t reply_code = 0;
  uint8_t *reply_buf = NULL;
  uint32_t reply_len = 0;
  bool got = sent && recv_msg(&reply_code, &reply_buf, &reply_len);
  pthread_mutex_unlock(&g_ipc_mutex);

  if (!got || reply_code != OP_HOSTCALL_REPLY || reply_len < 8U) {
    free(reply_buf);
    return WasmEdge_Result_Fail;
  }
  int32_t status_code = (int32_t)read_u32_le(reply_buf + 0);
  uint32_t resp_len = read_u32_le(reply_buf + 4);
  if (8U + resp_len != reply_len) {
    free(reply_buf);
    return WasmEdge_Result_Fail;
  }

  HostcallSlot *slot = get_hostcall_slot();
  if (!slot) {
    free(reply_buf);
    return WasmEdge_Result_Fail;
  }
  free(slot->data);
  slot->data = NULL;
  slot->size = 0;
  slot->status_code = status_code;
  if (resp_len > 0) {
    slot->data = (uint8_t *)malloc(resp_len);
    if (!slot->data) {
      free(reply_buf);
      return WasmEdge_Result_Fail;
    }
    memcpy(slot->data, reply_buf + 8U, resp_len);
    slot->size = resp_len;
  }
  free(reply_buf);
  out[0] = WasmEdge_ValueGenI32(status_code);
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_hostcall_response_len(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  (void)data;
  (void)frame;
  (void)in;
  HostcallSlot *slot = get_hostcall_slot();
  out[0] = WasmEdge_ValueGenI32(slot ? (int32_t)slot->size : 0);
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_hostcall_read_response(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  FlowInstance *inst = (FlowInstance *)data;
  WasmEdge_MemoryInstanceContext *mem =
      WasmEdge_CallingFrameGetMemoryInstance(frame, 0);
  if (!mem && inst) mem = inst->memory;
  int32_t dst_ptr_i = WasmEdge_ValueGetI32(in[0]);
  int32_t dst_len_i = WasmEdge_ValueGetI32(in[1]);
  if (dst_ptr_i < 0 || dst_len_i < 0) return WasmEdge_Result_Fail;
  HostcallSlot *slot = get_hostcall_slot();
  uint32_t size = slot ? slot->size : 0;
  uint32_t n = (uint32_t)dst_len_i < size ? (uint32_t)dst_len_i : size;
  if (n > 0) {
    if (!mem) return WasmEdge_Result_Fail;
    WasmEdge_Result res =
        WasmEdge_MemoryInstanceSetData(mem, slot->data, (uint32_t)dst_ptr_i, n);
    if (!WasmEdge_ResultOK(res)) return res;
  }
  out[0] = WasmEdge_ValueGenI32((int32_t)n);
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_hostcall_clear_response(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  (void)data;
  (void)frame;
  (void)in;
  HostcallSlot *slot = get_hostcall_slot();
  if (slot) {
    free(slot->data);
    slot->data = NULL;
    slot->size = 0;
    slot->status_code = 0;
  }
  out[0] = WasmEdge_ValueGenI32(0);
  return WasmEdge_Result_Success;
}

static WasmEdge_Result host_hostcall_last_status(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  (void)data;
  (void)frame;
  (void)in;
  HostcallSlot *slot = get_hostcall_slot();
  out[0] = WasmEdge_ValueGenI32(slot ? slot->status_code : 0);
  return WasmEdge_Result_Success;
}

// Reap finished wasi-threads workers (caller holds inst->thread_mutex).
static void reap_workers_locked(FlowInstance *inst) {
  for (size_t i = 0; i < MAX_WORKERS; ++i) {
    Worker *w = &inst->workers[i];
    if (!w->async || !WasmEdge_AsyncWaitFor(w->async, 0)) continue;
    WasmEdge_Result res = WasmEdge_AsyncGet(w->async, NULL, 0);
    if (!WasmEdge_ResultOK(res) &&
        WasmEdge_ResultGetCode(res) != WasmEdge_ErrCode_Terminated) {
      inst->worker_failed = true;
    }
    WasmEdge_AsyncDelete(w->async);
    WasmEdge_ModuleInstanceDelete(w->instance);
    *w = (Worker){0};
  }
}

static WasmEdge_Result host_thread_spawn(void *data,
    const WasmEdge_CallingFrameContext *frame, const WasmEdge_Value *in,
    WasmEdge_Value *out) {
  FlowInstance *inst = (FlowInstance *)data;
  out[0] = WasmEdge_ValueGenI32(-6);  // WASI EAGAIN
  pthread_mutex_lock(&inst->thread_mutex);
  if (inst->closed) goto done;
  reap_workers_locked(inst);
  if (inst->closed || inst->next_tid >= (1 << 29)) goto done;
  Worker *w = NULL;
  for (size_t i = 0; i < MAX_WORKERS; ++i) {
    if (!inst->workers[i].async) {
      w = &inst->workers[i];
      break;
    }
  }
  if (!w) goto done;
  WasmEdge_ExecutorContext *exec = WasmEdge_CallingFrameGetExecutor(frame);
  WasmEdge_Result res =
      WasmEdge_ExecutorInstantiate(exec, &w->instance, inst->store, inst->ast);
  if (!WasmEdge_ResultOK(res)) goto discard;
  const WasmEdge_FunctionInstanceContext *entry =
      WasmEdge_ModuleInstanceFindFunction(w->instance, ws_wrap("wasi_thread_start"));
  if (!entry) goto discard;
  int32_t tid = inst->next_tid++;
  WasmEdge_Value args[2] = {WasmEdge_ValueGenI32(tid), in[0]};
  w->async = WasmEdge_ExecutorAsyncInvoke(exec, entry, args, 2);
  if (!w->async) goto discard;
  out[0] = WasmEdge_ValueGenI32(tid);
  goto done;
discard:
  if (w->instance) WasmEdge_ModuleInstanceDelete(w->instance);
  *w = (Worker){0};
done:
  pthread_mutex_unlock(&inst->thread_mutex);
  return WasmEdge_Result_Success;
}

// Explicit allowlist of known standalone shared-memory and C++ EH env stubs.
// Unknown imports are never stubbed (fail-closed).
static bool is_allowed_env_stub(WasmEdge_String field) {
  static const char *const kAllowed[] = {
      "emscripten_notify_memory_growth",
      "_emscripten_init_main_thread_js",
      "_emscripten_notify_mailbox_postmessage",
      "_emscripten_receive_on_main_thread_js",
      "_emscripten_thread_cleanup",
      "_emscripten_thread_mailbox_await",
      "_emscripten_thread_set_strongref",
      "emscripten_check_blocking_allowed",
      "emscripten_exit_with_live_runtime",
      "pthread_mutex_lock",
      "pthread_mutex_unlock",
      "pthread_cond_broadcast",
      "pthread_cond_wait",
      "emscripten_thread_sleep",
      "__do_set_thread_state",
      "__get_tp",
      "__cxa_find_matching_catch_2",
      "__cxa_find_matching_catch_3",
      "__resumeException",
      "llvm_eh_typeid_for",
      "__cxa_begin_catch",
      "__cxa_end_catch",
      "__throw_exception_with_stack_trace",
      "invoke_v",
      "invoke_vi",
      "invoke_vii",
      "invoke_viii",
      "invoke_viiii",
      "invoke_viiiii",
      "invoke_viiiiii",
      "invoke_vijjj",
      "invoke_i",
      "invoke_ii",
      "invoke_iii",
      "invoke_iiii",
      "invoke_iiiii",
      "invoke_iiiiii",
      "invoke_iiiiiiii",
      "invoke_iiiiiiiiii",
      "invoke_j",
  };
  for (size_t i = 0; i < sizeof(kAllowed) / sizeof(kAllowed[0]); ++i) {
    if (ws_eq_cstr(field, kAllowed[i])) return true;
  }
  return false;
}

static bool add_zero_stub_from_import(FlowInstance *inst,
    WasmEdge_ModuleInstanceContext *mod, WasmEdge_String field,
    const WasmEdge_FunctionTypeContext *ftype) {
  if (!ftype || inst->stub_spec_count >= MAX_STUB_SPECS) return false;
  ZeroStubSpec *spec = &inst->stub_specs[inst->stub_spec_count++];
  memset(spec, 0, sizeof(*spec));
  uint32_t nret = WasmEdge_FunctionTypeGetReturnsLength(ftype);
  if (nret > 4U) return false;
  spec->ret_count = nret;
  if (nret > 0) {
    WasmEdge_ValType rtypes[4];
    WasmEdge_FunctionTypeGetReturns(ftype, rtypes, nret);
    for (uint32_t i = 0; i < nret; ++i) {
      if (WasmEdge_ValTypeIsI64(rtypes[i])) {
        spec->ret_kinds[i] = VAL_KIND_I64;
      } else if (WasmEdge_ValTypeIsF32(rtypes[i])) {
        spec->ret_kinds[i] = VAL_KIND_F32;
      } else if (WasmEdge_ValTypeIsF64(rtypes[i])) {
        spec->ret_kinds[i] = VAL_KIND_F64;
      } else {
        spec->ret_kinds[i] = VAL_KIND_I32;
      }
    }
  }
  WasmEdge_FunctionInstanceContext *fn =
      WasmEdge_FunctionInstanceCreate(ftype, host_zero_stub, spec, 0);
  if (!fn) return false;
  WasmEdge_ModuleInstanceAddFunction(mod, field, fn);
  return true;
}

static bool add_i32_host_func(WasmEdge_ModuleInstanceContext *mod,
    const char *field, uint32_t n_params, WasmEdge_HostFunc_t fn_ptr,
    void *data) {
  WasmEdge_ValType i32s[4] = {WasmEdge_ValTypeGenI32(), WasmEdge_ValTypeGenI32(),
                              WasmEdge_ValTypeGenI32(), WasmEdge_ValTypeGenI32()};
  WasmEdge_FunctionTypeContext *ft =
      WasmEdge_FunctionTypeCreate(i32s, n_params, i32s, 1);
  if (!ft) return false;
  WasmEdge_FunctionInstanceContext *fi =
      WasmEdge_FunctionInstanceCreate(ft, fn_ptr, data, 0);
  WasmEdge_FunctionTypeDelete(ft);
  if (!fi) return false;
  WasmEdge_ModuleInstanceAddFunction(mod, ws_wrap(field), fi);
  return true;
}

static bool add_sdn_host_func(FlowInstance *inst,
    WasmEdge_ModuleInstanceContext *mod, WasmEdge_String field) {
  if (ws_eq_cstr(field, "clock_now_ms")) {
    WasmEdge_ValType ret = WasmEdge_ValTypeGenI64();
    WasmEdge_FunctionTypeContext *ft = WasmEdge_FunctionTypeCreate(NULL, 0, &ret, 1);
    WasmEdge_FunctionInstanceContext *fi =
        ft ? WasmEdge_FunctionInstanceCreate(ft, host_clock_now_ms, inst, 0) : NULL;
    if (ft) WasmEdge_FunctionTypeDelete(ft);
    if (!fi) return false;
    WasmEdge_ModuleInstanceAddFunction(mod, field, fi);
    return true;
  }
  if (ws_eq_cstr(field, "random_bytes")) {
    return add_i32_host_func(mod, "random_bytes", 2, host_random_bytes, inst);
  }
  if (ws_eq_cstr(field, "log")) {
    WasmEdge_ValType p[3] = {WasmEdge_ValTypeGenI32(), WasmEdge_ValTypeGenI32(),
                             WasmEdge_ValTypeGenI32()};
    WasmEdge_FunctionTypeContext *ft = WasmEdge_FunctionTypeCreate(p, 3, NULL, 0);
    WasmEdge_FunctionInstanceContext *fi =
        ft ? WasmEdge_FunctionInstanceCreate(ft, host_log, inst, 0) : NULL;
    if (ft) WasmEdge_FunctionTypeDelete(ft);
    if (!fi) return false;
    WasmEdge_ModuleInstanceAddFunction(mod, field, fi);
    return true;
  }
  return false;
}

static const WasmEdge_FunctionInstanceContext *find_export_fn(
    const WasmEdge_ModuleInstanceContext *mod, const char *name) {
  const WasmEdge_FunctionInstanceContext *fn =
      WasmEdge_ModuleInstanceFindFunction(mod, ws_wrap(name));
  if (fn || name[0] == '_') return fn;
  size_t len = strlen(name);
  char *prefixed = (char *)malloc(len + 2U);
  if (!prefixed) return NULL;
  prefixed[0] = '_';
  memcpy(prefixed + 1, name, len + 1U);
  fn = WasmEdge_ModuleInstanceFindFunction(mod, ws_wrap(prefixed));
  free(prefixed);
  return fn;
}

static void unload_instance(FlowInstance *inst) {
  if (!inst || !inst->active) return;
  if (inst->threaded) {
    pthread_mutex_lock(&inst->thread_mutex);
    inst->closed = true;
    for (size_t i = 0; i < MAX_WORKERS; ++i) {
      if (inst->workers[i].async) WasmEdge_AsyncCancel(inst->workers[i].async);
    }
    pthread_mutex_unlock(&inst->thread_mutex);
    uint64_t deadline = monotonic_ms() + 2000ULL;
    for (size_t i = 0; i < MAX_WORKERS; ++i) {
      Worker *w = &inst->workers[i];
      if (!w->async) continue;
      uint64_t now = monotonic_ms();
      uint64_t wait_ms = now < deadline ? deadline - now : 0;
      WasmEdge_AsyncWaitFor(w->async, wait_ms);
      WasmEdge_AsyncDelete(w->async);
      WasmEdge_ModuleInstanceDelete(w->instance);
      *w = (Worker){0};
    }
    pthread_mutex_destroy(&inst->thread_mutex);
  }
  if (inst->module) WasmEdge_ModuleInstanceDelete(inst->module);
  if (inst->threads_mod) WasmEdge_ModuleInstanceDelete(inst->threads_mod);
  if (inst->legacy_flow_host_mod) {
    WasmEdge_ModuleInstanceDelete(inst->legacy_flow_host_mod);
  }
  if (inst->hostcall_mod) WasmEdge_ModuleInstanceDelete(inst->hostcall_mod);
  if (inst->sdn_mod) WasmEdge_ModuleInstanceDelete(inst->sdn_mod);
  if (inst->env_mod) WasmEdge_ModuleInstanceDelete(inst->env_mod);
  if (inst->wasi) WasmEdge_ModuleInstanceDelete(inst->wasi);
  if (inst->store) WasmEdge_StoreDelete(inst->store);
  if (inst->ast) WasmEdge_ASTModuleDelete(inst->ast);
  if (inst->executor) WasmEdge_ExecutorDelete(inst->executor);
  memset(inst, 0, sizeof(*inst));
}

static FlowInstance *get_instance(uint32_t id) {
  if (id >= MAX_INSTANCES || !g_instances[id].active) return NULL;
  return &g_instances[id];
}

// ---------------------------------------------------------------------------
// Opcode handlers
// ---------------------------------------------------------------------------

static bool handle_load_instance(const uint8_t *payload, uint32_t len) {
  uint32_t pos = 0;
  if (len < 12U) return send_error("OP_LOAD_INSTANCE truncated header");
  uint32_t flags = read_u32_le(payload + pos);
  pos += 4U;
  uint32_t argc = read_u32_le(payload + pos);
  pos += 4U;
  if (argc > 1024U) return send_error("OP_LOAD_INSTANCE too many args");
  char **argv = argc > 0 ? (char **)calloc(argc, sizeof(char *)) : NULL;
  if (argc > 0 && !argv) return send_error("out of memory");
  for (uint32_t i = 0; i < argc; ++i) {
    if (pos + 4U > len) goto bad_args;
    uint32_t slen = read_u32_le(payload + pos);
    pos += 4U;
    if (slen > len - pos) goto bad_args;
    argv[i] = (char *)malloc(slen + 1U);
    if (!argv[i]) goto bad_args;
    if (slen > 0) memcpy(argv[i], payload + pos, slen);
    argv[i][slen] = '\0';
    pos += slen;
  }

  if (pos + 4U > len) goto bad_args;
  uint32_t envc = read_u32_le(payload + pos);
  pos += 4U;
  if (envc > 1024U) goto bad_args;
  char **envp = envc > 0 ? (char **)calloc(envc, sizeof(char *)) : NULL;
  if (envc > 0 && !envp) goto bad_args;
  for (uint32_t i = 0; i < envc; ++i) {
    if (pos + 4U > len) goto bad_envs;
    uint32_t slen = read_u32_le(payload + pos);
    pos += 4U;
    if (slen > len - pos) goto bad_envs;
    envp[i] = (char *)malloc(slen + 1U);
    if (!envp[i]) goto bad_envs;
    if (slen > 0) memcpy(envp[i], payload + pos, slen);
    envp[i][slen] = '\0';
    pos += slen;
  }

  if (pos + 4U > len) goto bad_envs;
  uint32_t wasm_len = read_u32_le(payload + pos);
  pos += 4U;
  if (wasm_len == 0 || wasm_len != len - pos) goto bad_envs;
  const uint8_t *wasm_bytes = payload + pos;

  int slot_idx = -1;
  for (int i = 0; i < MAX_INSTANCES; ++i) {
    if (!g_instances[i].active) {
      slot_idx = i;
      break;
    }
  }
  if (slot_idx < 0) {
    for (uint32_t i = 0; i < argc; ++i) free(argv[i]);
    free(argv);
    for (uint32_t i = 0; i < envc; ++i) free(envp[i]);
    free(envp);
    return send_error("maximum WasmEdge instance limit reached");
  }

  FlowInstance *inst = &g_instances[slot_idx];
  memset(inst, 0, sizeof(*inst));
  inst->active = true;
  inst->id = (uint32_t)slot_idx;
  inst->log_output = (flags & LOAD_FLAG_LOG_OUTPUT) != 0;
  inst->next_tid = 1;

  WasmEdge_Result res =
      WasmEdge_LoaderParseFromBuffer(g_loader, &inst->ast, wasm_bytes, wasm_len);
  if (!WasmEdge_ResultOK(res)) {
    unload_instance(inst);
    for (uint32_t i = 0; i < argc; ++i) free(argv[i]);
    free(argv);
    for (uint32_t i = 0; i < envc; ++i) free(envp[i]);
    free(envp);
    return send_wasmedge_error("parse", res);
  }

  res = WasmEdge_ValidatorValidate(g_validator, inst->ast);
  if (!WasmEdge_ResultOK(res)) {
    unload_instance(inst);
    for (uint32_t i = 0; i < argc; ++i) free(argv[i]);
    free(argv);
    for (uint32_t i = 0; i < envc; ++i) free(envp[i]);
    free(envp);
    return send_wasmedge_error("validate", res);
  }

  inst->executor = WasmEdge_ExecutorCreate(g_conf, NULL);
  inst->store = WasmEdge_StoreCreate();
  inst->wasi = WasmEdge_ModuleInstanceCreateWASI(
      (const char *const *)argv, argc, (const char *const *)envp, envc, NULL, 0);
  for (uint32_t i = 0; i < argc; ++i) free(argv[i]);
  free(argv);
  for (uint32_t i = 0; i < envc; ++i) free(envp[i]);
  free(envp);

  if (!inst->executor || !inst->store || !inst->wasi) {
    unload_instance(inst);
    return send_error("failed to create WasmEdge executor/store/WASI");
  }
  res = WasmEdge_ExecutorRegisterImport(inst->executor, inst->store, inst->wasi);
  if (!WasmEdge_ResultOK(res)) {
    unload_instance(inst);
    return send_wasmedge_error("register WASI", res);
  }

  // Inspect AST imports to register only what the module actually requests.
  uint32_t imp_count = WasmEdge_ASTModuleListImportsLength(inst->ast);
  const WasmEdge_ImportTypeContext **imps =
      imp_count > 0 ? (const WasmEdge_ImportTypeContext **)calloc(imp_count, sizeof(*imps))
                    : NULL;
  if (imp_count > 0 && !imps) {
    unload_instance(inst);
    return send_error("out of memory listing imports");
  }
  if (imp_count > 0) WasmEdge_ASTModuleListImports(inst->ast, imps, imp_count);

  bool needs_hostcall = false;
  bool needs_threads = false;
  bool needs_legacy_flow_host = false;
  WasmEdge_MemoryInstanceContext *imported_mem = NULL;

  for (uint32_t i = 0; i < imp_count; ++i) {
    WasmEdge_String mod = WasmEdge_ImportTypeGetModuleName(imps[i]);
    WasmEdge_String field = WasmEdge_ImportTypeGetExternalName(imps[i]);
    enum WasmEdge_ExternalType ext = WasmEdge_ImportTypeGetExternalType(imps[i]);

    if (ws_eq_cstr(mod, "space_data_module_host")) {
      needs_hostcall = true;
      continue;
    }
    if (ws_eq_cstr(mod, "wasi") && ws_eq_cstr(field, "thread-spawn")) {
      needs_threads = true;
      continue;
    }
    if (ws_eq_cstr(mod, "sdn_flow_host") &&
        ws_eq_cstr(field, "dispatch_current_invocation") &&
        (flags & LOAD_FLAG_LEGACY_HOST_COMPAT)) {
      needs_legacy_flow_host = true;
      continue;
    }
    if (ws_eq_cstr(mod, "sdn") && ext == WasmEdge_ExternalType_Function) {
      if (!inst->sdn_mod) {
        inst->sdn_mod = WasmEdge_ModuleInstanceCreate(ws_wrap("sdn"));
      }
      if (!inst->sdn_mod || !add_sdn_host_func(inst, inst->sdn_mod, field)) {
        free(imps);
        unload_instance(inst);
        return send_error("unsupported sdn import");
      }
      continue;
    }
    if (ws_eq_cstr(mod, "env")) {
      if (ext == WasmEdge_ExternalType_Memory && ws_eq_cstr(field, "memory")) {
        if (!inst->env_mod) {
          inst->env_mod = WasmEdge_ModuleInstanceCreate(ws_wrap("env"));
        }
        const WasmEdge_MemoryTypeContext *mtype =
            WasmEdge_ImportTypeGetMemoryType(inst->ast, imps[i]);
        imported_mem = mtype ? WasmEdge_MemoryInstanceCreate(mtype) : NULL;
        if (!inst->env_mod || !imported_mem) {
          free(imps);
          unload_instance(inst);
          return send_error("failed to create imported env.memory");
        }
        WasmEdge_ModuleInstanceAddMemory(inst->env_mod, ws_wrap("memory"), imported_mem);
      } else if (ext == WasmEdge_ExternalType_Function) {
        if (!inst->env_mod) {
          inst->env_mod = WasmEdge_ModuleInstanceCreate(ws_wrap("env"));
        }
        if (ws_eq_cstr(field, "clock_now_ms") || ws_eq_cstr(field, "random_bytes") ||
            ws_eq_cstr(field, "log")) {
          if (!inst->env_mod || !add_sdn_host_func(inst, inst->env_mod, field)) {
            free(imps);
            unload_instance(inst);
            return send_error("failed to register env sdn helper");
          }
        } else if (is_allowed_env_stub(field)) {
          const WasmEdge_FunctionTypeContext *ftype =
              WasmEdge_ImportTypeGetFunctionType(inst->ast, imps[i]);
          if (!inst->env_mod ||
              !add_zero_stub_from_import(inst, inst->env_mod, field, ftype)) {
            free(imps);
            unload_instance(inst);
            return send_error("failed to register env stub");
          }
        }
      }
    }
  }
  free(imps);

  if (inst->env_mod) {
    res = WasmEdge_ExecutorRegisterImport(inst->executor, inst->store, inst->env_mod);
    if (!WasmEdge_ResultOK(res)) {
      unload_instance(inst);
      return send_wasmedge_error("register env", res);
    }
  }
  if (inst->sdn_mod) {
    res = WasmEdge_ExecutorRegisterImport(inst->executor, inst->store, inst->sdn_mod);
    if (!WasmEdge_ResultOK(res)) {
      unload_instance(inst);
      return send_wasmedge_error("register sdn", res);
    }
  }
  if (needs_hostcall) {
    inst->hostcall_mod =
        WasmEdge_ModuleInstanceCreate(ws_wrap("space_data_module_host"));
    if (!inst->hostcall_mod ||
        !add_i32_host_func(inst->hostcall_mod, "call", 4, host_hostcall_call, inst) ||
        !add_i32_host_func(inst->hostcall_mod, "response_len", 0,
                           host_hostcall_response_len, inst) ||
        !add_i32_host_func(inst->hostcall_mod, "read_response", 2,
                           host_hostcall_read_response, inst) ||
        !add_i32_host_func(inst->hostcall_mod, "clear_response", 0,
                           host_hostcall_clear_response, inst) ||
        !add_i32_host_func(inst->hostcall_mod, "last_status_code", 0,
                           host_hostcall_last_status, inst)) {
      unload_instance(inst);
      return send_error("failed to create space_data_module_host module");
    }
    res = WasmEdge_ExecutorRegisterImport(inst->executor, inst->store,
                                          inst->hostcall_mod);
    if (!WasmEdge_ResultOK(res)) {
      unload_instance(inst);
      return send_wasmedge_error("register space_data_module_host", res);
    }
  }
  if (needs_legacy_flow_host) {
    if (inst->stub_spec_count >= MAX_STUB_SPECS) {
      unload_instance(inst);
      return send_error("stub spec limit exceeded");
    }
    inst->legacy_flow_host_mod =
        WasmEdge_ModuleInstanceCreate(ws_wrap("sdn_flow_host"));
    if (!inst->legacy_flow_host_mod) {
      unload_instance(inst);
      return send_error("failed to create sdn_flow_host module");
    }
    ZeroStubSpec *spec = &inst->stub_specs[inst->stub_spec_count++];
    memset(spec, 0, sizeof(*spec));
    spec->ret_count = 1;
    spec->ret_kinds[0] = VAL_KIND_I32;
    if (!add_i32_host_func(inst->legacy_flow_host_mod,
                           "dispatch_current_invocation", 0, host_zero_stub, spec)) {
      unload_instance(inst);
      return send_error("failed to register sdn_flow_host");
    }
    res = WasmEdge_ExecutorRegisterImport(inst->executor, inst->store,
                                          inst->legacy_flow_host_mod);
    if (!WasmEdge_ResultOK(res)) {
      unload_instance(inst);
      return send_wasmedge_error("register sdn_flow_host", res);
    }
  }
  if (needs_threads) {
    if (pthread_mutex_init(&inst->thread_mutex, NULL) != 0) {
      unload_instance(inst);
      return send_error("failed to initialize thread mutex");
    }
    inst->threaded = true;
    inst->threads_mod = WasmEdge_ModuleInstanceCreate(ws_wrap("wasi"));
    if (!inst->threads_mod ||
        !add_i32_host_func(inst->threads_mod, "thread-spawn", 1,
                           host_thread_spawn, inst)) {
      unload_instance(inst);
      return send_error("failed to create wasi thread-spawn import");
    }
    res = WasmEdge_ExecutorRegisterImport(inst->executor, inst->store,
                                          inst->threads_mod);
    if (!WasmEdge_ResultOK(res)) {
      unload_instance(inst);
      return send_wasmedge_error("register wasi threads", res);
    }
  }

  res = WasmEdge_ExecutorInstantiate(inst->executor, &inst->module, inst->store,
                                     inst->ast);
  if (!WasmEdge_ResultOK(res)) {
    unload_instance(inst);
    return send_wasmedge_error("instantiate", res);
  }

  inst->memory = imported_mem
                     ? imported_mem
                     : WasmEdge_ModuleInstanceFindMemory(inst->module,
                                                         ws_wrap("memory"));
  if (!inst->memory) {
    unload_instance(inst);
    return send_error("WASM artifact exposes no memory");
  }

  // Run reactor or direct-surface constructor initializer once.
  const WasmEdge_FunctionInstanceContext *init_fn =
      WasmEdge_ModuleInstanceFindFunction(inst->module, ws_wrap("_initialize"));
  if (!init_fn && (flags & LOAD_FLAG_DIRECT_SURFACE)) {
    init_fn = WasmEdge_ModuleInstanceFindFunction(inst->module,
                                                  ws_wrap("__wasm_call_ctors"));
  }
  if (init_fn) {
    res = WasmEdge_ExecutorInvoke(inst->executor, init_fn, NULL, 0, NULL, 0);
    if (!WasmEdge_ResultOK(res)) {
      unload_instance(inst);
      return send_wasmedge_error("initialize", res);
    }
  }

  if (flags & LOAD_FLAG_RUN_RUNTIME_INIT) {
    const WasmEdge_FunctionInstanceContext *rt_init =
        find_export_fn(inst->module, "space_data_module_runtime_init");
    if (rt_init) {
      const WasmEdge_FunctionTypeContext *ft =
          WasmEdge_FunctionInstanceGetFunctionType(rt_init);
      if (ft && WasmEdge_FunctionTypeGetParametersLength(ft) == 0) {
        uint32_t nret = WasmEdge_FunctionTypeGetReturnsLength(ft);
        WasmEdge_Value ret_vals[2];
        res = WasmEdge_ExecutorInvoke(inst->executor, rt_init, NULL, 0,
                                      nret > 0 ? ret_vals : NULL,
                                      nret <= 2 ? nret : 0);
        if (!WasmEdge_ResultOK(res)) {
          unload_instance(inst);
          return send_wasmedge_error("space_data_module_runtime_init", res);
        }
      }
    }
  }

  uint64_t mem_bytes =
      (uint64_t)WasmEdge_MemoryInstanceGetPageSize(inst->memory) * 65536ULL;
  uint8_t out[12];
  write_u32_le(out + 0, inst->id);
  write_u64_le(out + 4, mem_bytes);
  return send_msg(MSG_OK, out, sizeof(out));

bad_envs:
  for (uint32_t i = 0; i < envc; ++i) free(envp[i]);
  free(envp);
bad_args:
  for (uint32_t i = 0; i < argc; ++i) free(argv[i]);
  free(argv);
  return send_error("OP_LOAD_INSTANCE malformed payload");
}

static bool handle_unload_instance(const uint8_t *payload, uint32_t len) {
  if (len != 4U) return send_error("OP_UNLOAD_INSTANCE invalid length");
  uint32_t id = read_u32_le(payload);
  FlowInstance *inst = get_instance(id);
  if (inst) unload_instance(inst);
  return send_msg(MSG_OK, NULL, 0);
}

static bool handle_has_export(const uint8_t *payload, uint32_t len) {
  if (len < 8U) return send_error("OP_HAS_EXPORT truncated");
  uint32_t id = read_u32_le(payload + 0);
  uint32_t nlen = read_u32_le(payload + 4);
  if (8U + nlen != len || nlen == 0 || nlen > 512U) {
    return send_error("OP_HAS_EXPORT invalid name");
  }
  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");
  char name[513];
  memcpy(name, payload + 8U, nlen);
  name[nlen] = '\0';
  uint8_t found = find_export_fn(inst->module, name) != NULL ? 1U : 0U;
  return send_msg(MSG_OK, &found, 1);
}

static bool handle_call(const uint8_t *payload, uint32_t len) {
  if (len < 12U) return send_error("OP_CALL truncated");
  uint32_t id = read_u32_le(payload + 0);
  uint32_t nlen = read_u32_le(payload + 4);
  if (nlen == 0 || nlen > 512U || 8U + nlen + 4U > len) {
    return send_error("OP_CALL invalid name");
  }
  char name[513];
  memcpy(name, payload + 8U, nlen);
  name[nlen] = '\0';
  uint32_t pos = 8U + nlen;
  uint32_t argc = read_u32_le(payload + pos);
  pos += 4U;
  if (argc > MAX_CALL_ARGS || pos + argc * 4U != len) {
    return send_error("OP_CALL invalid argument list");
  }
  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");
  const WasmEdge_FunctionInstanceContext *fn = find_export_fn(inst->module, name);
  if (!fn) {
    char msg[600];
    snprintf(msg, sizeof(msg), "WASM export not found: %s", name);
    return send_error(msg);
  }
  const WasmEdge_FunctionTypeContext *ft =
      WasmEdge_FunctionInstanceGetFunctionType(fn);
  uint32_t expected_params = WasmEdge_FunctionTypeGetParametersLength(ft);
  uint32_t expected_returns = WasmEdge_FunctionTypeGetReturnsLength(ft);
  if (expected_params != argc) {
    char msg[600];
    snprintf(msg, sizeof(msg), "export %s expects %u params, got %u", name,
             expected_params, argc);
    return send_error(msg);
  }
  if (expected_returns > 1U) {
    return send_error("multi-value return not supported by OP_CALL");
  }
  WasmEdge_ValType ptypes[MAX_CALL_ARGS];
  if (argc > 0) WasmEdge_FunctionTypeGetParameters(ft, ptypes, argc);
  WasmEdge_Value params[MAX_CALL_ARGS];
  for (uint32_t i = 0; i < argc; ++i) {
    int32_t raw = (int32_t)read_u32_le(payload + pos + i * 4U);
    if (WasmEdge_ValTypeIsI64(ptypes[i])) {
      params[i] = WasmEdge_ValueGenI64((int64_t)raw);
    } else {
      params[i] = WasmEdge_ValueGenI32(raw);
    }
  }
  WasmEdge_Value ret_val;
  WasmEdge_Result res = WasmEdge_ExecutorInvoke(
      inst->executor, fn, argc > 0 ? params : NULL, argc,
      expected_returns > 0 ? &ret_val : NULL, expected_returns);
  if (inst->threaded) {
    pthread_mutex_lock(&inst->thread_mutex);
    reap_workers_locked(inst);
    pthread_mutex_unlock(&inst->thread_mutex);
  }
  if (!WasmEdge_ResultOK(res)) {
    return send_wasmedge_error(name, res);
  }
  if (expected_returns == 0) {
    uint8_t out[4];
    write_u32_le(out, 0);
    return send_msg(MSG_OK, out, sizeof(out));
  }
  WasmEdge_ValType rtype;
  WasmEdge_FunctionTypeGetReturns(ft, &rtype, 1);
  uint8_t out[13];
  write_u32_le(out + 0, 1);
  if (WasmEdge_ValTypeIsI64(rtype)) {
    out[4] = VAL_KIND_I64;
    write_u64_le(out + 5, (uint64_t)WasmEdge_ValueGetI64(ret_val));
  } else {
    out[4] = VAL_KIND_I32;
    write_u64_le(out + 5, (uint64_t)(uint32_t)WasmEdge_ValueGetI32(ret_val));
  }
  return send_msg(MSG_OK, out, sizeof(out));
}

static bool handle_mem_read(const uint8_t *payload, uint32_t len) {
  if (len != 12U) return send_error("OP_MEM_READ invalid length");
  uint32_t id = read_u32_le(payload + 0);
  uint32_t ptr = read_u32_le(payload + 4);
  uint32_t count = read_u32_le(payload + 8);
  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");
  if (count == 0) return send_msg(MSG_OK, NULL, 0);
  if (count > MAX_IPC_PAYLOAD) return send_error("OP_MEM_READ size exceeds limit");
  uint8_t *buf = (uint8_t *)malloc(count);
  if (!buf) return send_error("out of memory");
  WasmEdge_Result res = WasmEdge_MemoryInstanceGetData(inst->memory, buf, ptr, count);
  if (!WasmEdge_ResultOK(res)) {
    free(buf);
    return send_wasmedge_error("memory read", res);
  }
  bool ok = send_msg(MSG_OK, buf, count);
  free(buf);
  return ok;
}

static bool handle_mem_write(const uint8_t *payload, uint32_t len) {
  if (len < 12U) return send_error("OP_MEM_WRITE truncated");
  uint32_t id = read_u32_le(payload + 0);
  uint32_t ptr = read_u32_le(payload + 4);
  uint32_t count = read_u32_le(payload + 8);
  if (12U + count != len) return send_error("OP_MEM_WRITE length mismatch");
  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");
  if (count > 0) {
    WasmEdge_Result res =
        WasmEdge_MemoryInstanceSetData(inst->memory, payload + 12U, ptr, count);
    if (!WasmEdge_ResultOK(res)) {
      return send_wasmedge_error("memory write", res);
    }
  }
  return send_msg(MSG_OK, NULL, 0);
}

static bool handle_mem_size(const uint8_t *payload, uint32_t len) {
  if (len != 4U) return send_error("OP_MEM_SIZE invalid length");
  uint32_t id = read_u32_le(payload + 0);
  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");
  uint64_t bytes =
      (uint64_t)WasmEdge_MemoryInstanceGetPageSize(inst->memory) * 65536ULL;
  uint8_t out[8];
  write_u64_le(out, bytes);
  return send_msg(MSG_OK, out, sizeof(out));
}

static bool handle_read_cstring(const uint8_t *payload, uint32_t len) {
  if (len != 12U) return send_error("OP_READ_CSTRING invalid length");
  uint32_t id = read_u32_le(payload + 0);
  uint32_t ptr = read_u32_le(payload + 4);
  uint32_t max_len = read_u32_le(payload + 8);
  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");
  if (ptr == 0 || max_len == 0) return send_msg(MSG_OK, NULL, 0);
  uint64_t mem_bytes =
      (uint64_t)WasmEdge_MemoryInstanceGetPageSize(inst->memory) * 65536ULL;
  if ((uint64_t)ptr >= mem_bytes) return send_msg(MSG_OK, NULL, 0);
  uint64_t avail = mem_bytes - (uint64_t)ptr;
  uint32_t scan_len = (uint64_t)max_len < avail ? max_len : (uint32_t)avail;
  const uint8_t *raw =
      WasmEdge_MemoryInstanceGetPointerConst(inst->memory, ptr, scan_len);
  if (!raw) return send_error("OP_READ_CSTRING memory pointer out of bounds");
  const void *nul = memchr(raw, 0, scan_len);
  uint32_t str_len = nul ? (uint32_t)((const uint8_t *)nul - raw) : scan_len;
  return send_msg(MSG_OK, raw, str_len);
}

static bool handle_read_manifest(const uint8_t *payload, uint32_t len) {
  if (len < 12U) return send_error("OP_READ_MANIFEST truncated");
  uint32_t id = read_u32_le(payload + 0);
  uint32_t b_len = read_u32_le(payload + 4);
  if (b_len == 0 || b_len > 256U || 8U + b_len + 4U > len) {
    return send_error("OP_READ_MANIFEST invalid bytes symbol");
  }
  char bytes_sym[257];
  memcpy(bytes_sym, payload + 8U, b_len);
  bytes_sym[b_len] = '\0';
  uint32_t pos = 8U + b_len;
  uint32_t s_len = read_u32_le(payload + pos);
  pos += 4U;
  if (s_len == 0 || s_len > 256U || pos + s_len != len) {
    return send_error("OP_READ_MANIFEST invalid size symbol");
  }
  char size_sym[257];
  memcpy(size_sym, payload + pos, s_len);
  size_sym[s_len] = '\0';

  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");
  const WasmEdge_FunctionInstanceContext *get_ptr =
      find_export_fn(inst->module, bytes_sym);
  const WasmEdge_FunctionInstanceContext *get_size =
      find_export_fn(inst->module, size_sym);
  if (!get_ptr || !get_size) {
    return send_msg(MSG_OK, NULL, 0);
  }
  WasmEdge_Value ptr_val, size_val;
  WasmEdge_Result res =
      WasmEdge_ExecutorInvoke(inst->executor, get_ptr, NULL, 0, &ptr_val, 1);
  if (!WasmEdge_ResultOK(res)) return send_wasmedge_error(bytes_sym, res);
  res = WasmEdge_ExecutorInvoke(inst->executor, get_size, NULL, 0, &size_val, 1);
  if (!WasmEdge_ResultOK(res)) return send_wasmedge_error(size_sym, res);

  uint32_t ptr = (uint32_t)WasmEdge_ValueGetI32(ptr_val);
  uint32_t size = (uint32_t)WasmEdge_ValueGetI32(size_val);
  if (ptr == 0 || size == 0) return send_msg(MSG_OK, NULL, 0);
  uint64_t mem_bytes =
      (uint64_t)WasmEdge_MemoryInstanceGetPageSize(inst->memory) * 65536ULL;
  if ((uint64_t)ptr + (uint64_t)size > mem_bytes) {
    return send_error("embedded manifest pointer/size exceeds memory bounds");
  }
  uint8_t *buf = (uint8_t *)malloc(size);
  if (!buf) return send_error("out of memory");
  res = WasmEdge_MemoryInstanceGetData(inst->memory, buf, ptr, size);
  if (!WasmEdge_ResultOK(res)) {
    free(buf);
    return send_wasmedge_error("read manifest bytes", res);
  }
  bool ok = send_msg(MSG_OK, buf, size);
  free(buf);
  return ok;
}

static void call_plugin_free(FlowInstance *inst,
    const WasmEdge_FunctionInstanceContext *free_fn, uint32_t ptr,
    uint32_t size) {
  if (!free_fn || ptr == 0) return;
  const WasmEdge_FunctionTypeContext *ft =
      WasmEdge_FunctionInstanceGetFunctionType(free_fn);
  uint32_t np = ft ? WasmEdge_FunctionTypeGetParametersLength(ft) : 2U;
  WasmEdge_Value args[2] = {WasmEdge_ValueGenI32((int32_t)ptr),
                            WasmEdge_ValueGenI32((int32_t)size)};
  if (np == 1U) {
    WasmEdge_ExecutorInvoke(inst->executor, free_fn, args, 1, NULL, 0);
  } else if (np == 2U) {
    WasmEdge_ExecutorInvoke(inst->executor, free_fn, args, 2, NULL, 0);
  }
}

static bool handle_direct_invoke(const uint8_t *payload, uint32_t len) {
  if (len < 8U) return send_error("OP_DIRECT_INVOKE truncated");
  uint32_t id = read_u32_le(payload + 0);
  uint32_t req_len = read_u32_le(payload + 4);
  if (8U + req_len != len || req_len == 0) {
    return send_error("OP_DIRECT_INVOKE invalid request length");
  }
  const uint8_t *req_bytes = payload + 8U;
  FlowInstance *inst = get_instance(id);
  if (!inst) return send_error("invalid instance id");

  const WasmEdge_FunctionInstanceContext *alloc_fn =
      find_export_fn(inst->module, "plugin_alloc");
  const WasmEdge_FunctionInstanceContext *free_fn =
      find_export_fn(inst->module, "plugin_free");
  const WasmEdge_FunctionInstanceContext *invoke_fn =
      find_export_fn(inst->module, "plugin_invoke_stream");
  if (!alloc_fn || !free_fn || !invoke_fn) {
    return send_error(
        "Direct WasmEdge invoke requires plugin_alloc, plugin_free, and plugin_invoke_stream exports.");
  }

  WasmEdge_Value alloc_arg = WasmEdge_ValueGenI32((int32_t)req_len);
  WasmEdge_Value req_ptr_val;
  WasmEdge_Result res =
      WasmEdge_ExecutorInvoke(inst->executor, alloc_fn, &alloc_arg, 1, &req_ptr_val, 1);
  if (!WasmEdge_ResultOK(res)) return send_wasmedge_error("plugin_alloc(req)", res);
  uint32_t req_ptr = (uint32_t)WasmEdge_ValueGetI32(req_ptr_val);
  if (req_ptr == 0) return send_error("plugin_alloc returned null for request.");
  if (req_ptr % INVOKE_ARENA_ALIGNMENT != 0) {
    call_plugin_free(inst, free_fn, req_ptr, req_len);
    return send_error("plugin_alloc returned misaligned request pointer.");
  }

  res = WasmEdge_MemoryInstanceSetData(inst->memory, req_bytes, req_ptr, req_len);
  if (!WasmEdge_ResultOK(res)) {
    call_plugin_free(inst, free_fn, req_ptr, req_len);
    return send_wasmedge_error("copy direct request", res);
  }

  WasmEdge_Value len_arg = WasmEdge_ValueGenI32(4);
  WasmEdge_Value out_len_ptr_val;
  res = WasmEdge_ExecutorInvoke(inst->executor, alloc_fn, &len_arg, 1,
                                &out_len_ptr_val, 1);
  if (!WasmEdge_ResultOK(res)) {
    call_plugin_free(inst, free_fn, req_ptr, req_len);
    return send_wasmedge_error("plugin_alloc(outLen)", res);
  }
  uint32_t out_len_ptr = (uint32_t)WasmEdge_ValueGetI32(out_len_ptr_val);
  if (out_len_ptr == 0) {
    call_plugin_free(inst, free_fn, req_ptr, req_len);
    return send_error("plugin_alloc returned null for response length.");
  }
  const uint8_t zero4[4] = {0, 0, 0, 0};
  res = WasmEdge_MemoryInstanceSetData(inst->memory, zero4, out_len_ptr, 4);
  if (!WasmEdge_ResultOK(res)) {
    call_plugin_free(inst, free_fn, req_ptr, req_len);
    call_plugin_free(inst, free_fn, out_len_ptr, 4);
    return send_wasmedge_error("zero response length", res);
  }

  WasmEdge_Value inv_args[3] = {
      WasmEdge_ValueGenI32((int32_t)req_ptr),
      WasmEdge_ValueGenI32((int32_t)req_len),
      WasmEdge_ValueGenI32((int32_t)out_len_ptr),
  };
  WasmEdge_Value res_ptr_val;
  res = WasmEdge_ExecutorInvoke(inst->executor, invoke_fn, inv_args, 3,
                                &res_ptr_val, 1);
  if (inst->threaded) {
    pthread_mutex_lock(&inst->thread_mutex);
    reap_workers_locked(inst);
    pthread_mutex_unlock(&inst->thread_mutex);
  }
  if (!WasmEdge_ResultOK(res)) {
    call_plugin_free(inst, free_fn, req_ptr, req_len);
    call_plugin_free(inst, free_fn, out_len_ptr, 4);
    return send_wasmedge_error("plugin_invoke_stream", res);
  }

  uint8_t res_len_bytes[4];
  res = WasmEdge_MemoryInstanceGetData(inst->memory, res_len_bytes, out_len_ptr, 4);
  call_plugin_free(inst, free_fn, req_ptr, req_len);
  call_plugin_free(inst, free_fn, out_len_ptr, 4);
  if (!WasmEdge_ResultOK(res)) {
    return send_wasmedge_error("read response length", res);
  }

  uint32_t res_ptr = (uint32_t)WasmEdge_ValueGetI32(res_ptr_val);
  uint32_t res_len = read_u32_le(res_len_bytes);
  if (res_ptr == 0 || res_len == 0) {
    return send_error("plugin_invoke_stream returned null response.");
  }
  if (res_ptr % INVOKE_ARENA_ALIGNMENT != 0) {
    call_plugin_free(inst, free_fn, res_ptr, res_len);
    return send_error("plugin_invoke_stream returned misaligned response pointer.");
  }
  if (res_len > MAX_IPC_PAYLOAD) {
    call_plugin_free(inst, free_fn, res_ptr, res_len);
    return send_error("plugin_invoke_stream response exceeds IPC limit.");
  }

  uint8_t *resp_buf = (uint8_t *)malloc(res_len);
  if (!resp_buf) {
    call_plugin_free(inst, free_fn, res_ptr, res_len);
    return send_error("out of memory");
  }
  res = WasmEdge_MemoryInstanceGetData(inst->memory, resp_buf, res_ptr, res_len);
  call_plugin_free(inst, free_fn, res_ptr, res_len);
  if (!WasmEdge_ResultOK(res)) {
    free(resp_buf);
    return send_wasmedge_error("read direct response", res);
  }

  bool ok = send_msg(MSG_OK, resp_buf, res_len);
  free(resp_buf);
  return ok;
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--version") == 0) {
    printf("wasmedge version %s\nsdm-wasmedge-flow-host 1\n",
           WasmEdge_VersionGet());
    return 0;
  }

  const char *ipc_dir = NULL;
  for (int i = 1; i < argc; ++i) {
    if (strcmp(argv[i], "--ipc-dir") == 0 && i + 1 < argc) {
      ipc_dir = argv[++i];
    }
  }
  if (!ipc_dir) {
    fprintf(stderr, "usage: %s --ipc-dir <dir> | --version\n", argv[0]);
    return 2;
  }

  signal(SIGPIPE, SIG_IGN);
  WasmEdge_LogOff();

  if (pthread_key_create(&g_hostcall_key, hostcall_slot_destructor) != 0) {
    fprintf(stderr, "wasmedge_flow_host: pthread_key_create failed\n");
    return 1;
  }

  char req_path[1024];
  char res_path[1024];
  int n1 = snprintf(req_path, sizeof(req_path), "%s/req.fifo", ipc_dir);
  int n2 = snprintf(res_path, sizeof(res_path), "%s/res.fifo", ipc_dir);
  if (n1 <= 0 || (size_t)n1 >= sizeof(req_path) || n2 <= 0 ||
      (size_t)n2 >= sizeof(res_path)) {
    fprintf(stderr, "wasmedge_flow_host: ipc-dir path too long\n");
    return 2;
  }
  if (mkfifo(req_path, 0600) != 0 && errno != EEXIST) {
    perror("mkfifo req.fifo");
    return 1;
  }
  if (mkfifo(res_path, 0600) != 0 && errno != EEXIST) {
    perror("mkfifo res.fifo");
    return 1;
  }

  g_conf = WasmEdge_ConfigureCreate();
  if (!g_conf) return 1;
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_ImportExportMutGlobals);
  WasmEdge_ConfigureAddProposal(g_conf,
                                WasmEdge_Proposal_NonTrapFloatToIntConversions);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_SignExtensionOperators);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_MultiValue);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_BulkMemoryOperations);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_ReferenceTypes);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_SIMD);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_TailCall);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_ExtendedConst);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_ExceptionHandling);
  WasmEdge_ConfigureAddProposal(g_conf, WasmEdge_Proposal_Threads);

  g_loader = WasmEdge_LoaderCreate(g_conf);
  g_validator = WasmEdge_ValidatorCreate(g_conf);
  if (!g_loader || !g_validator) return 1;

  printf("READY %s\n", WasmEdge_VersionGet());
  fflush(stdout);

  g_req_fd = open(req_path, O_RDONLY);
  if (g_req_fd < 0) {
    perror("open req.fifo");
    return 1;
  }
  g_res_fd = open(res_path, O_WRONLY);
  if (g_res_fd < 0) {
    perror("open res.fifo");
    close(g_req_fd);
    return 1;
  }

  for (;;) {
    uint32_t opcode = 0;
    uint8_t *payload = NULL;
    uint32_t payload_len = 0;
    if (!recv_msg(&opcode, &payload, &payload_len)) break;

    bool ok = true;
    switch (opcode) {
      case OP_PING: {
        const char *ver = WasmEdge_VersionGet();
        ok = send_msg(MSG_OK, (const uint8_t *)ver, (uint32_t)strlen(ver));
        break;
      }
      case OP_LOAD_INSTANCE:
        ok = handle_load_instance(payload, payload_len);
        break;
      case OP_UNLOAD_INSTANCE:
        ok = handle_unload_instance(payload, payload_len);
        break;
      case OP_HAS_EXPORT:
        ok = handle_has_export(payload, payload_len);
        break;
      case OP_CALL:
        ok = handle_call(payload, payload_len);
        break;
      case OP_MEM_READ:
        ok = handle_mem_read(payload, payload_len);
        break;
      case OP_MEM_WRITE:
        ok = handle_mem_write(payload, payload_len);
        break;
      case OP_MEM_SIZE:
        ok = handle_mem_size(payload, payload_len);
        break;
      case OP_READ_CSTRING:
        ok = handle_read_cstring(payload, payload_len);
        break;
      case OP_READ_MANIFEST:
        ok = handle_read_manifest(payload, payload_len);
        break;
      case OP_DIRECT_INVOKE:
        ok = handle_direct_invoke(payload, payload_len);
        break;
      case OP_SHUTDOWN:
        send_msg(MSG_OK, NULL, 0);
        free(payload);
        goto shutdown;
      default:
        ok = send_error("unknown opcode");
        break;
    }
    free(payload);
    if (!ok) break;
  }

shutdown:
  for (int i = 0; i < MAX_INSTANCES; ++i) {
    if (g_instances[i].active) unload_instance(&g_instances[i]);
  }
  HostcallSlot *main_slot = (HostcallSlot *)pthread_getspecific(g_hostcall_key);
  if (main_slot) {
    pthread_setspecific(g_hostcall_key, NULL);
    hostcall_slot_destructor(main_slot);
  }
  pthread_key_delete(g_hostcall_key);
  if (g_req_fd >= 0) close(g_req_fd);
  if (g_res_fd >= 0) close(g_res_fd);
  if (g_validator) WasmEdge_ValidatorDelete(g_validator);
  if (g_loader) WasmEdge_LoaderDelete(g_loader);
  if (g_conf) WasmEdge_ConfigureDelete(g_conf);
  return 0;
}
