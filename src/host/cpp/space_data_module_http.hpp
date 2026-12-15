// space_data_module_http.hpp: the http host connector, guest side (hostcap/http-request and any module that fetches).
//
// One HttpRequest (HREQ, schemas/runtime/HttpRequest.fbs) in, one HttpResponse (HRSP) out, in request order:
//   - one request: one http.request hostcall;
//   - more than one: ONE http.request_batch hostcall when the host serves it (sdm_piv::host_serves), which runs them
//     concurrently up to the host's bound and answers in request order; otherwise one http.request each.
// Every path builds the same HRSP bytes for the same answers: STATUS, URL (after redirects), HEADERS (lower-cased,
// sorted by NAME), BODY, RETRIEVED_MS and the request's CONTEXT verbatim; a request the host refuses or fails answers
// STATUS 0 with ERROR "<code>: <message>" (RETRIEVED_MS 0, no headers or body), so a caller always gets exactly one
// response per request. The flow lane stays wasi-sequential: concurrency lives in the host.
//
//   std::vector<const sdn::runtime::HttpRequest*> requests = ...;
//   for (const auto& hrsp : sdm_http::fetch(requests)) plugin_push_output_ex("response", ..., hrsp.data(), hrsp.size());
#ifndef SDM_HTTP_CONNECTOR_HPP
#define SDM_HTTP_CONNECTOR_HPP

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "typedHostcall.hpp"
#include "HttpRequest_generated.h"
#include "HttpResponse_generated.h"

namespace sdm_http {

namespace detail {

namespace A = sdn::runtime::Aligned;
namespace R = sdn::runtime;

inline std::string lower(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return out;
}

// The request's headers as the hostcall's header block ("name: value" lines).
inline std::string header_block(const R::HttpRequest& request) {
  std::string block;
  if (!request.HEADERS()) return block;
  for (const auto* header : *request.HEADERS()) {
    if (!header || !header->NAME()) continue;
    if (!block.empty()) block += "\r\n";
    block += header->NAME()->str();
    block += ": ";
    if (header->VALUE()) block += header->VALUE()->str();
  }
  return block;
}

// The host's header block back as Header tables, lower-cased and sorted by NAME (a FlatBuffers key).
inline std::vector<flatbuffers::Offset<R::Header>> parse_headers(flatbuffers::FlatBufferBuilder& b, std::string_view block) {
  std::vector<std::pair<std::string, std::string>> pairs;
  size_t at = 0;
  while (at < block.size()) {
    size_t end = block.find('\n', at);
    if (end == std::string_view::npos) end = block.size();
    std::string_view line = block.substr(at, end - at);
    if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
    const size_t colon = line.find(':');
    if (colon != std::string_view::npos && colon > 0) {
      std::string_view value = line.substr(colon + 1);
      while (!value.empty() && value.front() == ' ') value.remove_prefix(1);
      pairs.emplace_back(lower(line.substr(0, colon)), std::string(value));
    }
    at = end + 1;
  }
  std::stable_sort(pairs.begin(), pairs.end(), [](const auto& l, const auto& r) { return l.first < r.first; });
  std::vector<flatbuffers::Offset<R::Header>> headers;
  for (const auto& [name, value] : pairs) headers.push_back(R::CreateHeaderDirect(b, name.c_str(), value.c_str()));
  return headers;
}

inline flatbuffers::Offset<flatbuffers::Vector<uint8_t>> context_of(flatbuffers::FlatBufferBuilder& b, const R::HttpRequest& request) {
  const auto* context = request.CONTEXT();
  return context ? b.CreateVector(context->data(), context->size()) : 0;
}

inline std::vector<uint8_t> finish(flatbuffers::FlatBufferBuilder& b, flatbuffers::Offset<R::HttpResponse> response) {
  R::FinishHttpResponseBuffer(b, response);
  return std::vector<uint8_t>(b.GetBufferPointer(), b.GetBufferPointer() + b.GetSize());
}

// A request that failed before a status: STATUS 0, ERROR why, CONTEXT echoed.
inline std::vector<uint8_t> failure(const R::HttpRequest& request, std::string_view why) {
  flatbuffers::FlatBufferBuilder b(1024);
  const auto url = b.CreateString(request.URL() ? request.URL()->str() : std::string());
  const auto context = context_of(b, request);
  const auto error = b.CreateString(why.data(), why.size());
  return finish(b, R::CreateHttpResponse(b, url, 0, 0, 0, context, error));
}

// An answered request.
inline std::vector<uint8_t> answered(const R::HttpRequest& request, int32_t status, uint64_t retrieved_ms, std::string_view url,
                                     std::string_view headers, std::string_view body) {
  flatbuffers::FlatBufferBuilder b(1024);
  const auto header_list = parse_headers(b, headers);
  const auto url_offset = b.CreateString(url.empty() ? (request.URL() ? request.URL()->str() : std::string()) : std::string(url));
  const auto headers_offset = b.CreateVector(header_list);
  const auto body_offset = b.CreateVector(reinterpret_cast<const uint8_t*>(body.data()), body.size());
  const auto context = context_of(b, request);
  return finish(b, R::CreateHttpResponse(b, url_offset, status, headers_offset, body_offset, context, 0, retrieved_ms));
}

// The request's HttpParams; false (and the failure answer) when its METHOD does not fit.
inline bool params_of(const R::HttpRequest& request, A::HttpParams& params) {
  params = A::HttpParams{};
  const std::string method = request.METHOD() && request.METHOD()->size() ? request.METHOD()->str() : std::string("GET");
  if (!sdm_piv::put(params.METHOD, method)) return false;
  params.set_has_METHOD(true);
  params.TIMEOUT_MS = request.TIMEOUT_MS();
  params.MAX_BYTES = request.MAX_BYTES();
  return true;
}

inline void append_frame(std::string& out, std::string_view bytes) {
  const uint32_t n = static_cast<uint32_t>(bytes.size());
  for (int i = 0; i < 4; ++i) out.push_back(static_cast<char>((n >> (8 * i)) & 0xff));
  out.append(bytes.data(), bytes.size());
}

// Raw port bytes as size-prefixed frames; false when malformed.
inline bool split_frames(std::string_view bytes, std::vector<std::string_view>& out) {
  out.clear();
  size_t at = 0;
  while (at < bytes.size()) {
    if (bytes.size() - at < 4) return false;
    uint32_t n = 0;
    for (int i = 0; i < 4; ++i) n |= static_cast<uint32_t>(static_cast<uint8_t>(bytes[at + i])) << (8 * i);
    if (bytes.size() - at - 4 < n) return false;
    out.push_back(bytes.substr(at + 4, n));
    at += 4 + n;
  }
  return true;
}

}  // namespace detail

/// One request through http.request: its HRSP.
inline std::vector<uint8_t> fetch_one(const sdn::runtime::HttpRequest& request) {
  detail::A::HttpParams params;
  if (!detail::params_of(request, params)) return detail::failure(request, "method too long");
  const std::string url = request.URL() ? request.URL()->str() : std::string();
  const std::string headers = detail::header_block(request);
  std::vector<sdm_piv::Frame> frames{{"params", reinterpret_cast<const uint8_t*>(&params), sizeof params, "HttpParams",
                                      static_cast<uint32_t>(sizeof params), static_cast<uint16_t>(alignof(detail::A::HttpParams))},
                                     sdm_piv::raw("url", url)};
  if (!headers.empty()) frames.push_back(sdm_piv::raw("headers", headers));
  if (request.BODY() && request.BODY()->size()) frames.push_back(sdm_piv::raw("body", request.BODY()->data(), request.BODY()->size()));
  const sdm_piv::Response r = sdm_piv::call_frames("http.request", frames);
  if (!r.ok()) return detail::failure(request, r.error_code() + ": " + r.error_message());
  const auto* result = r.result<detail::A::HttpResult>("HttpResult");
  return detail::answered(request, result ? result->STATUS : 0, result ? result->RETRIEVED_MS : 0, r.raw("url"), r.raw("headers"), r.raw("body"));
}

/// Every request, in request order: one HRSP each (see the top of this file).
inline std::vector<std::vector<uint8_t>> fetch(const std::vector<const sdn::runtime::HttpRequest*>& requests) {
  std::vector<std::vector<uint8_t>> out(requests.size());
  if (requests.size() < 2 || !sdm_piv::host_serves("http.request_batch")) {
    for (size_t i = 0; i < requests.size(); ++i) out[i] = fetch_one(*requests[i]);
    return out;
  }
  // One http.request_batch for every request whose METHOD fits an HttpParams.
  std::vector<size_t> index;
  std::vector<detail::A::HttpParams> params;
  std::string urls, headers, bodies;
  bool any_headers = false, any_body = false;
  for (size_t i = 0; i < requests.size(); ++i) {
    const auto& request = *requests[i];
    detail::A::HttpParams p;
    if (!detail::params_of(request, p)) {
      out[i] = detail::failure(request, "method too long");
      continue;
    }
    index.push_back(i);
    params.push_back(p);
    detail::append_frame(urls, request.URL() ? std::string_view(request.URL()->c_str(), request.URL()->size()) : std::string_view());
    const std::string block = detail::header_block(request);
    any_headers |= !block.empty();
    detail::append_frame(headers, block);
    const std::string_view body = request.BODY() ? std::string_view(reinterpret_cast<const char*>(request.BODY()->data()), request.BODY()->size())
                                                 : std::string_view();
    any_body |= !body.empty();
    detail::append_frame(bodies, body);
  }
  if (index.empty()) return out;
  std::vector<sdm_piv::Frame> frames{sdm_piv::list("requests", "HttpParams", params.data(), params.size()), sdm_piv::raw("url", urls)};
  if (any_headers) frames.push_back(sdm_piv::raw("headers", headers));
  if (any_body) frames.push_back(sdm_piv::raw("body", bodies));
  const sdm_piv::Response r = sdm_piv::call_frames("http.request_batch", frames);
  const auto results = r.list<detail::A::HttpBatchResult>("responses", "HttpBatchResult");
  std::vector<std::string_view> url, header, body, error;
  std::string why;
  if (!r.ok()) {
    why = r.error_code() + ": " + r.error_message();
  } else if (results.second != index.size() || !detail::split_frames(r.raw("url"), url) || !detail::split_frames(r.raw("headers"), header) ||
             !detail::split_frames(r.raw("body"), body) || !detail::split_frames(r.raw("error"), error) || url.size() != index.size() ||
             header.size() != index.size() || body.size() != index.size() || error.size() != index.size()) {
    why = "failed: http.request_batch answered " + std::to_string(results.second) + " of " + std::to_string(index.size()) + " requests";
  }
  for (size_t k = 0; k < index.size(); ++k) {
    const auto& request = *requests[index[k]];
    if (!why.empty()) {
      out[index[k]] = detail::failure(request, why);
      continue;
    }
    const auto& item = results.first[k];
    const std::string code = item.ERROR_CODE.str();
    out[index[k]] = code.empty() ? detail::answered(request, item.STATUS, item.RETRIEVED_MS, url[k], header[k], body[k])
                                 : detail::failure(request, code + ": " + std::string(error[k]));
  }
  return out;
}

}  // namespace sdm_http

#endif  // SDM_HTTP_CONNECTOR_HPP
