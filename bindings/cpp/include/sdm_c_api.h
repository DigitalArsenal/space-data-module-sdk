#ifndef SDM_C_API_H
#define SDM_C_API_H

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32) || defined(__CYGWIN__)
  #if defined(SDM_NATIVE_STATIC)
    #define SDM_API
  #elif defined(SDM_NATIVE_EXPORTS)
    #define SDM_API __declspec(dllexport)
  #else
    #define SDM_API __declspec(dllimport)
  #endif
#else
  #if defined(__GNUC__) && __GNUC__ >= 4
    #define SDM_API __attribute__((visibility("default")))
  #else
    #define SDM_API
  #endif
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define SDM_C_API_VERSION_MAJOR 0U
#define SDM_C_API_VERSION_MINOR 15U
#define SDM_C_API_VERSION_PATCH 1U
#define SDM_C_API_ABI_VERSION 1U

#define SDM_ENVELOPE_MAGIC_0 'S'
#define SDM_ENVELOPE_MAGIC_1 'D'
#define SDM_ENVELOPE_MAGIC_2 'N'
#define SDM_ENVELOPE_MAGIC_3 '1'
#define SDM_ENVELOPE_HEADER_SIZE 64U
#define SDM_ENVELOPE_VERSION 1U
#define SDM_ENVELOPE_FLAG_STREAM 1U

#define SDM_METHOD_FLAG_BUILTIN 1U
#define SDM_METHOD_FLAG_CALLBACK 2U
#define SDM_METHOD_FLAG_WASMEDGE 4U

typedef enum sdm_status {
  SDM_OK = 0,
  SDM_ERR_INVALID_ARGUMENT = 1,
  SDM_ERR_NULL_HANDLE = 2,
  SDM_ERR_INVALID_FRAME = 3,
  SDM_ERR_TRUNCATED_FRAME = 4,
  SDM_ERR_BAD_FILE_IDENTIFIER = 5,
  SDM_ERR_BAD_FLATBUFFER = 6,
  SDM_ERR_METHOD_NOT_FOUND = 7,
  SDM_ERR_MODULE_NOT_FOUND = 8,
  SDM_ERR_INVOCATION_FAILED = 9,
  SDM_ERR_CHECKSUM_MISMATCH = 10,
  SDM_ERR_WASMEDGE_UNAVAILABLE = 11,
  SDM_ERR_CALLBACK_FAILED = 12,
  SDM_ERR_OUT_OF_MEMORY = 13,
  SDM_ERR_BUFFER_TOO_SMALL = 14
} sdm_status_t;

typedef struct sdm_runtime sdm_runtime_t;

typedef struct sdm_frame_info {
  uint32_t frame_offset;
  uint32_t payload_offset;
  uint32_t payload_length;
  uint32_t root_table_offset;
  char file_identifier[8];
  uint8_t sha256[32];
} sdm_frame_info_t;

typedef struct sdm_method_descriptor {
  char method_id[64];
  char input_file_id[8];
  char output_file_id[8];
  uint32_t flags;
  uint32_t reserved;
} sdm_method_descriptor_t;

typedef struct sdm_manifest_info {
  char plugin_id[128];
  char name[128];
  char version[32];
  char runtime_backend[32];
  uint32_t method_count;
  uint32_t abi_version;
} sdm_manifest_info_t;

typedef struct sdm_envelope_header {
  char magic[4];
  uint16_t version;
  uint16_t flags;
  uint32_t status;
  uint32_t record_count;
  char primary_file_id[8];
  uint32_t payload_length;
  uint32_t reserved;
  uint8_t payload_sha256[32];
} sdm_envelope_header_t;

typedef sdm_status_t (*sdm_host_callback_fn)(
  const char* method_id,
  const uint8_t* input_bytes,
  size_t input_len,
  uint8_t** out_bytes,
  size_t* out_len,
  void* user_data
);

/* Lifecycle & memory management */
SDM_API uint32_t sdm_abi_version(void);
SDM_API const char* sdm_library_version(void);
SDM_API sdm_runtime_t* sdm_runtime_create(void);
SDM_API void sdm_runtime_destroy(sdm_runtime_t* runtime);
SDM_API void* sdm_alloc(size_t size);
SDM_API void sdm_free(void* ptr);

/* Diagnostics */
SDM_API sdm_status_t sdm_last_error_code(const sdm_runtime_t* runtime);
SDM_API const char* sdm_last_error_message(const sdm_runtime_t* runtime);
SDM_API const char* sdm_status_string(sdm_status_t status);

/* Manifest discovery */
SDM_API sdm_status_t sdm_get_manifest(
  const sdm_runtime_t* runtime,
  sdm_manifest_info_t* out_manifest
);

SDM_API sdm_status_t sdm_get_method_descriptor(
  const sdm_runtime_t* runtime,
  uint32_t index,
  sdm_method_descriptor_t* out_method
);

/* SHA-256 integrity */
SDM_API sdm_status_t sdm_sha256(
  const uint8_t* data,
  size_t len,
  uint8_t out_digest[32]
);

SDM_API sdm_status_t sdm_sha256_hex(
  const uint8_t* data,
  size_t len,
  char out_hex[65]
);

/* Canonical SDS FlatBuffer & length-prefixed framing */
SDM_API sdm_status_t sdm_verify_flatbuffer(
  const uint8_t* fb_bytes,
  size_t fb_len,
  const char* expected_file_id,
  sdm_frame_info_t* out_info
);

SDM_API sdm_status_t sdm_frame_encode(
  const uint8_t* fb_bytes,
  size_t fb_len,
  uint8_t** out_framed,
  size_t* out_framed_len
);

SDM_API sdm_status_t sdm_frame_encode_batch(
  const uint8_t* const* payloads,
  const size_t* lengths,
  size_t count,
  uint8_t** out_stream,
  size_t* out_stream_len
);

SDM_API sdm_status_t sdm_frame_decode_stream(
  const uint8_t* stream_bytes,
  size_t stream_len,
  sdm_frame_info_t* out_infos,
  size_t max_infos,
  size_t* out_count
);

/* Canonical SDN1 binary invocation envelope */
SDM_API sdm_status_t sdm_envelope_pack(
  const uint8_t* sds_stream,
  size_t stream_len,
  uint8_t** out_env,
  size_t* out_env_len
);

SDM_API sdm_status_t sdm_envelope_verify(
  const uint8_t* env_bytes,
  size_t env_len,
  sdm_envelope_header_t* out_header,
  const uint8_t** out_payload_ptr,
  size_t* out_payload_len
);

/* Typed runtime invocation & two-way host callback registration */
SDM_API sdm_status_t sdm_invoke(
  sdm_runtime_t* runtime,
  const char* method_id,
  const uint8_t* input_bytes,
  size_t input_len,
  uint8_t** out_bytes,
  size_t* out_len
);

SDM_API sdm_status_t sdm_register_callback(
  sdm_runtime_t* runtime,
  const char* method_id,
  const char* input_file_id,
  const char* output_file_id,
  sdm_host_callback_fn callback,
  void* user_data
);

SDM_API sdm_status_t sdm_unregister_method(
  sdm_runtime_t* runtime,
  const char* method_id
);

/* WasmEdge native runtime dispatch adapter */
SDM_API int32_t sdm_wasmedge_available(void);

SDM_API sdm_status_t sdm_inspect_wasm_manifest(
  const uint8_t* wasm_bytes,
  size_t wasm_len,
  uint8_t** out_manifest_bytes,
  size_t* out_manifest_len
);

SDM_API sdm_status_t sdm_load_wasm_module(
  sdm_runtime_t* runtime,
  const char* module_id,
  const uint8_t* wasm_bytes,
  size_t wasm_len
);

/* Bounds-checked FlatBuffer table field readers */
SDM_API sdm_status_t sdm_fb_read_string(
  const uint8_t* fb_bytes,
  size_t fb_len,
  uint32_t table_offset,
  uint16_t vtable_slot,
  char* out_buf,
  size_t out_cap,
  size_t* out_len
);

SDM_API sdm_status_t sdm_fb_read_f64(
  const uint8_t* fb_bytes,
  size_t fb_len,
  uint32_t table_offset,
  uint16_t vtable_slot,
  double* out_value
);

SDM_API sdm_status_t sdm_fb_read_u32(
  const uint8_t* fb_bytes,
  size_t fb_len,
  uint32_t table_offset,
  uint16_t vtable_slot,
  uint32_t* out_value
);

SDM_API sdm_status_t sdm_fb_read_table_offset(
  const uint8_t* fb_bytes,
  size_t fb_len,
  uint32_t table_offset,
  uint16_t vtable_slot,
  uint32_t* out_nested_table_offset
);

#ifdef __cplusplus
}
#endif

#endif /* SDM_C_API_H */
