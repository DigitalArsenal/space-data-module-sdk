// space_data_module_proxy.hpp: the data_proxy family's request grammar, decoded inside WASM.
//
// One proxied request reaches a data_proxy module as the flow HTTP mount's $HTQ envelope
// (schemas/HttpRequestAbi.fbs, sdn::http::HttpRequest) or, from another node, as a $QRP. This header turns
// the $HTQ into the same $QRP request, or into a refusal the module answers as a $QRP KIND Error. The host
// stays a dumb pipe: no query parsing, base64 or JSON outside this module. The grammar is defined once, in
// docs/data-proxy.md ("Request grammar"); src/proxy/index.js (encodeProxyQuery) is its canonical encoder.
//
//   GET|HEAD  <mount>/source/<SOURCE_ID>/records?SCHEMA_NAME=SPW&FROM_EPOCH_MS=..&TO_EPOCH_MS=..&LIMIT=..
//             &CURSOR=..&FILTERS=<FIELD>:<OP>:<VALUE>...
//   POST      <mount>/source/<SOURCE_ID>/records, empty query, body = exactly one size-prefixed $QRP
//             (KIND Request) setting only those fields.
//   If-None-Match -> $QRP.ETAG: "*", or the field's entity-tags with W/ dropped, ", "-joined (ifNoneMatch below);
//             foundation/http-respond answers 304 when the page ETAG, W/ dropped, is one of them (RFC 9110 weak
//             comparison) or the ETAG is "*". A page's own ETAG is weak (pageEtag below).
//
// Include it AFTER the module's SDS header, which must hold the QRP family (QRPT, QRPFilterT, qrpKind,
// qrpFilterOp): `#include "space_data_module_proxy.hpp"`. The SDK stages it, and HttpRequestAbi_generated.h,
// in every compile. No exceptions, no allocation beyond std::string/std::vector, deterministic.
#pragma once

#include "HttpRequestAbi_generated.h"
#include "space_data_module_sha256.hpp"

#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace sdm {
namespace proxy {

// Why a request was refused: the $QRP Error the module answers (HTTP_STATUS, ERROR_CODE, MESSAGE).
struct Refusal {
  uint16_t httpStatus = 0;
  std::string code;
  std::string message;
};

inline bool refuse(Refusal& refusal, uint16_t status, const char* code, std::string message) {
  refusal.httpStatus = status;
  refusal.code = code;
  refusal.message = std::move(message);
  return false;
}

// The refusal as a $QRP KIND Error (foundation/http-respond answers HTTP_STATUS with it).
inline void errorFrame(const Refusal& refusal, QRPT& out) {
  out = QRPT();
  out.KIND = qrpKind::Error;
  out.STATUS = qrpStatus::Error;
  out.ERROR_CODE = refusal.code;
  out.MESSAGE = refusal.message;
  out.HTTP_STATUS = refusal.httpStatus;
}

// ---- scalars ------------------------------------------------------------------------------------

inline int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

// Strict UTF-8 (no overlongs, no surrogates, nothing past U+10FFFF).
inline bool validUtf8(std::string_view s) {
  size_t i = 0;
  while (i < s.size()) {
    const unsigned char c = static_cast<unsigned char>(s[i]);
    size_t n = 0;
    uint32_t cp = 0;
    if (c < 0x80) { ++i; continue; }
    if ((c & 0xE0) == 0xC0) { n = 1; cp = c & 0x1F; }
    else if ((c & 0xF0) == 0xE0) { n = 2; cp = c & 0x0F; }
    else if ((c & 0xF8) == 0xF0) { n = 3; cp = c & 0x07; }
    else return false;
    for (size_t k = 1; k <= n; ++k) {
      if (i + k >= s.size()) return false;
      const unsigned char cc = static_cast<unsigned char>(s[i + k]);
      if ((cc & 0xC0) != 0x80) return false;
      cp = (cp << 6) | (cc & 0x3F);
    }
    if ((n == 1 && cp < 0x80) || (n == 2 && cp < 0x800) || (n == 3 && cp < 0x10000) || cp > 0x10FFFF ||
        (cp >= 0xD800 && cp <= 0xDFFF)) {
      return false;
    }
    i += n + 1;
  }
  return true;
}

// application/x-www-form-urlencoded component: %HH (either case) and '+' (a space); the result is UTF-8.
inline bool percentDecode(std::string_view in, std::string& out) {
  out.clear();
  for (size_t i = 0; i < in.size(); ++i) {
    const char c = in[i];
    if (c == '+') {
      out.push_back(' ');
    } else if (c == '%') {
      if (i + 2 >= in.size()) return false;
      const int hi = hexValue(in[i + 1]), lo = hexValue(in[i + 2]);
      if (hi < 0 || lo < 0) return false;
      out.push_back(static_cast<char>(hi * 16 + lo));
      i += 2;
    } else {
      out.push_back(c);
    }
  }
  return validUtf8(out);
}

// Decimal, canonical: an optional '-' (when `isSigned`), then "0" or digits without a leading zero.
inline bool parseDecimal(std::string_view s, bool isSigned, uint64_t max, bool& negative, uint64_t& magnitude) {
  negative = false;
  magnitude = 0;
  size_t i = 0;
  if (isSigned && !s.empty() && s[0] == '-') {
    negative = true;
    i = 1;
  }
  if (i >= s.size()) return false;
  if (s[i] == '0' && s.size() - i > 1) return false;
  if (negative && s.size() - i == 1 && s[i] == '0') return false;
  for (; i < s.size(); ++i) {
    if (s[i] < '0' || s[i] > '9') return false;
    const uint64_t digit = static_cast<uint64_t>(s[i] - '0');
    if (magnitude > (max - digit) / 10) return false;
    magnitude = magnitude * 10 + digit;
  }
  return true;
}

inline bool parseInt64(std::string_view s, int64_t& out) {
  bool negative = false;
  uint64_t magnitude = 0;
  if (!parseDecimal(s, true, 9223372036854775808ull, negative, magnitude)) return false;
  if (!negative && magnitude > 9223372036854775807ull) return false;
  out = negative ? static_cast<int64_t>(0 - magnitude) : static_cast<int64_t>(magnitude);
  return true;
}

inline bool parseUint32(std::string_view s, uint32_t& out) {
  bool negative = false;
  uint64_t magnitude = 0;
  if (!parseDecimal(s, false, 4294967295ull, negative, magnitude)) return false;
  out = static_cast<uint32_t>(magnitude);
  return true;
}

// The $QRP filter operators by their IDL names, exactly.
inline bool filterOpFromName(std::string_view name, qrpFilterOp& op) {
  static const char* const kNames[] = {"Eq", "Ne", "Lt", "Lte", "Gt", "Gte", "Contains", "In"};
  for (int i = 0; i < 8; ++i) {
    if (name == kNames[i]) {
      op = static_cast<qrpFilterOp>(i);
      return true;
    }
  }
  return false;
}

inline const char* filterOpName(qrpFilterOp op) {
  static const char* const kNames[] = {"Eq", "Ne", "Lt", "Lte", "Gt", "Gte", "Contains", "In"};
  const int i = static_cast<int>(op);
  return i >= 0 && i < 8 ? kNames[i] : "";
}

// An SDS standard code without its '$': three of A-Z, 0-9.
inline bool isSchemaCode(std::string_view s) {
  if (s.size() != 3) return false;
  for (char c : s) {
    if (!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))) return false;
  }
  return true;
}

// An IDL field name: A-Z, then A-Z, 0-9, '_'.
inline bool isFieldName(std::string_view s) {
  if (s.empty() || s[0] < 'A' || s[0] > 'Z') return false;
  for (char c : s) {
    if (!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_')) return false;
  }
  return true;
}

// ---- the request ---------------------------------------------------------------------------------

// Checks shared by both forms; `out` already holds the request's fields.
inline bool validateRequest(QRPT& out, Refusal& refusal) {
  if (out.SCHEMA_NAME.empty()) return refuse(refusal, 400, "invalid-query", "SCHEMA_NAME is required");
  if (!isSchemaCode(out.SCHEMA_NAME)) {
    return refuse(refusal, 400, "invalid-query", "SCHEMA_NAME must be an SDS code without '$', e.g. SPW");
  }
  if (out.FROM_EPOCH_MS != 0 && out.TO_EPOCH_MS != 0 && out.FROM_EPOCH_MS > out.TO_EPOCH_MS) {
    return refuse(refusal, 400, "invalid-query", "FROM_EPOCH_MS is after TO_EPOCH_MS");
  }
  for (const auto& filter : out.FILTERS) {
    if (!filter || !isFieldName(filter->FIELD)) {
      return refuse(refusal, 400, "invalid-query", "a FILTERS FIELD must be an IDL field name");
    }
    if (static_cast<int>(filter->OP) < 0 || static_cast<int>(filter->OP) > 7) {
      return refuse(refusal, 400, "invalid-query", "a FILTERS OP must be a qrpFilterOp");
    }
  }
  out.KIND = qrpKind::Request;
  return true;
}

// The URL form: `rawQuery` is $HTQ.QUERY (still percent-encoded, no leading '?').
inline bool queryFromUrl(std::string_view rawQuery, QRPT& out, Refusal& refusal) {
  out = QRPT();
  bool seen[5] = {};  // SCHEMA_NAME, FROM_EPOCH_MS, TO_EPOCH_MS, LIMIT, CURSOR
  size_t start = 0;
  std::string name, value;
  while (start <= rawQuery.size() && !rawQuery.empty()) {
    size_t end = rawQuery.find('&', start);
    if (end == std::string_view::npos) end = rawQuery.size();
    const std::string_view pair = rawQuery.substr(start, end - start);
    start = end + 1;
    if (pair.empty()) return refuse(refusal, 400, "invalid-query", "empty query parameter");
    const size_t eq = pair.find('=');
    if (eq == std::string_view::npos) return refuse(refusal, 400, "invalid-query", "query parameter without '='");
    if (!percentDecode(pair.substr(0, eq), name) || !percentDecode(pair.substr(eq + 1), value)) {
      return refuse(refusal, 400, "invalid-query", "malformed percent-encoding or UTF-8 in the query");
    }
    if (value.empty()) return refuse(refusal, 400, "invalid-query", name + " has an empty value");
    if (name == "FILTERS") {
      const size_t a = value.find(':');
      const size_t b = a == std::string::npos ? std::string::npos : value.find(':', a + 1);
      if (b == std::string::npos) return refuse(refusal, 400, "invalid-query", "FILTERS must be FIELD:OP:VALUE");
      auto filter = std::make_unique<QRPFilterT>();
      filter->FIELD = value.substr(0, a);
      if (!filterOpFromName(std::string_view(value).substr(a + 1, b - a - 1), filter->OP)) {
        return refuse(refusal, 400, "invalid-query",
                      "FILTERS OP must be one of Eq, Ne, Lt, Lte, Gt, Gte, Contains, In");
      }
      filter->VALUE = value.substr(b + 1);
      if (filter->VALUE.empty()) return refuse(refusal, 400, "invalid-query", "FILTERS VALUE is empty");
      out.FILTERS.push_back(std::move(filter));
      continue;
    }
    static const char* const kScalars[] = {"SCHEMA_NAME", "FROM_EPOCH_MS", "TO_EPOCH_MS", "LIMIT", "CURSOR"};
    int which = -1;
    for (int i = 0; i < 5; ++i) {
      if (name == kScalars[i]) which = i;
    }
    if (which < 0) return refuse(refusal, 400, "invalid-query", "unsupported query parameter: " + name);
    if (seen[which]) return refuse(refusal, 400, "invalid-query", name + " given twice");
    seen[which] = true;
    if (which == 0) {
      out.SCHEMA_NAME = value;
    } else if (which == 1 || which == 2) {
      int64_t ms = 0;
      if (!parseInt64(value, ms)) {
        return refuse(refusal, 400, "invalid-query", name + " must be a decimal int64 (Unix milliseconds)");
      }
      (which == 1 ? out.FROM_EPOCH_MS : out.TO_EPOCH_MS) = ms;
    } else if (which == 3) {
      if (!parseUint32(value, out.LIMIT)) return refuse(refusal, 400, "invalid-query", "LIMIT must be a decimal uint32");
    } else {
      out.CURSOR = value;
    }
    if (end == rawQuery.size()) break;
  }
  return validateRequest(out, refusal);
}

// The POST form: exactly one size-prefixed $QRP (KIND Request) that sets only the URL form's fields.
inline bool queryFromBody(const uint8_t* body, size_t size, QRPT& out, Refusal& refusal) {
  out = QRPT();
  if (size < 8) return refuse(refusal, 400, "invalid-query", "POST body is not a size-prefixed $QRP");
  const uint32_t prefix = static_cast<uint32_t>(body[0]) | (static_cast<uint32_t>(body[1]) << 8) |
                          (static_cast<uint32_t>(body[2]) << 16) | (static_cast<uint32_t>(body[3]) << 24);
  flatbuffers::Verifier verifier(body, size);
  if (prefix != size - 4 || !flatbuffers::BufferHasIdentifier(body, QRPIdentifier(), true) ||
      !VerifySizePrefixedQRPBuffer(verifier)) {
    return refuse(refusal, 400, "invalid-query", "POST body must be exactly one size-prefixed $QRP");
  }
  std::unique_ptr<QRPT> in = UnPackSizePrefixedQRP(body);
  if (in->KIND != qrpKind::Request) return refuse(refusal, 400, "invalid-query", "POST $QRP KIND must be Request");
  out.SCHEMA_NAME = std::move(in->SCHEMA_NAME);
  out.FROM_EPOCH_MS = in->FROM_EPOCH_MS;
  out.TO_EPOCH_MS = in->TO_EPOCH_MS;
  out.LIMIT = in->LIMIT;
  out.CURSOR = std::move(in->CURSOR);
  out.FILTERS = std::move(in->FILTERS);
  // Anything else set is a field this grammar does not serve: refused, never ignored.
  in->SCHEMA_NAME.clear();
  in->FROM_EPOCH_MS = 0;
  in->TO_EPOCH_MS = 0;
  in->LIMIT = 0;
  in->CURSOR.clear();
  in->FILTERS.clear();
  flatbuffers::FlatBufferBuilder rest(256), none(64);
  rest.Finish(QRP::Pack(rest, in.get(), nullptr));
  const QRPT empty;
  none.Finish(QRP::Pack(none, &empty, nullptr));
  if (rest.GetSize() != none.GetSize() || std::memcmp(rest.GetBufferPointer(), none.GetBufferPointer(), rest.GetSize()) != 0) {
    return refuse(refusal, 400, "invalid-query",
                  "POST $QRP sets a field this source does not serve (only SCHEMA_NAME, FROM_EPOCH_MS, TO_EPOCH_MS, "
                  "LIMIT, CURSOR, FILTERS)");
  }
  return validateRequest(out, refusal);
}

// ---- validators (RFC 9110 8.8.1, 8.8.3, 13.1.2) ------------------------------------------------------------

// The If-None-Match field as the $QRP's ETAG. If-None-Match compares weakly, so each entity-tag's W/ is dropped:
// "*" stays "*"; otherwise the field's well-formed entity-tags (a quoted opaque-tag: no DQUOTE, controls or spaces
// inside), W/ dropped, ", "-joined in the client's order. A member that is not an entity-tag is left out; a field
// with none answers "" (no validator). Proxies behind a compressing edge (Cloudflare weakens a strong ETag when it
// compresses) then still get their 304.
inline std::string ifNoneMatch(std::string_view field) {
  auto ows = [](char c) { return c == ' ' || c == '\t'; };
  while (!field.empty() && ows(field.front())) field.remove_prefix(1);
  while (!field.empty() && ows(field.back())) field.remove_suffix(1);
  if (field == "*") return "*";
  std::string out;
  size_t i = 0;
  while (i < field.size()) {
    while (i < field.size() && (ows(field[i]) || field[i] == ',')) ++i;
    if (i >= field.size()) break;
    const size_t member = i;
    if (field.compare(i, 2, "W/") == 0) i += 2;
    bool ok = i < field.size() && field[i] == '"';
    size_t close = ok ? field.find('"', i + 1) : std::string_view::npos;
    ok = ok && close != std::string_view::npos;
    for (size_t k = i + 1; ok && k < close; ++k) {
      const unsigned char c = static_cast<unsigned char>(field[k]);
      ok = c == 0x21 || (c >= 0x23 && c != 0x7F);
    }
    size_t end = ok ? close + 1 : field.find(',', member);
    if (end == std::string_view::npos) end = field.size();
    size_t next = end;
    while (next < field.size() && ows(field[next])) ++next;
    if (ok && (next == field.size() || field[next] == ',')) {
      if (!out.empty()) out += ", ";
      out.append(field.substr(i, close + 1 - i));
    } else if (ok) {
      next = field.find(',', next);  // junk after the tag: the member is not an entity-tag
      if (next == std::string_view::npos) next = field.size();
    }
    i = next;
  }
  return out;
}

// A data_proxy page's ETAG: weak, over the bytes that select its content (its records, or the selection and every
// upstream body). Weak because the page header's AS_OF_MS / GENERATED_AT_MS move with every fetch while the records
// do not, and a strong ETag promises identical bytes (RFC 9110 8.8.1).
inline std::string pageEtag(const uint8_t* data, size_t size) { return "W/\"" + sha256_hex(data, size) + "\""; }

inline std::string headerValue(const sdn::http::HttpRequest* htq, const char* name) {
  if (!htq->HEADERS()) return "";
  for (const sdn::http::HttpHeader* h : *htq->HEADERS()) {
    if (h && h->NAME() && h->VALUE() && h->NAME()->str() == name) return h->VALUE()->str();
  }
  return "";
}

// The $HTQ the flow HTTP mount delivers: its PATH must end in /source/<sourceId>/records.
inline bool queryFromHttp(const sdn::http::HttpRequest* htq, std::string_view sourceId, QRPT& out, Refusal& refusal) {
  out = QRPT();
  const std::string method = htq->METHOD() ? htq->METHOD()->str() : "";
  const std::string path = htq->PATH() ? htq->PATH()->str() : "";
  const std::string tail = "/source/" + std::string(sourceId) + "/records";
  if (path.size() < tail.size() || path.compare(path.size() - tail.size(), tail.size(), tail) != 0) {
    return refuse(refusal, 404, "no-route", "no route " + path + " (this source serves " + tail + ")");
  }
  const std::string_view query = htq->QUERY() ? std::string_view(htq->QUERY()->c_str(), htq->QUERY()->size()) : std::string_view();
  bool ok = false;
  if (method == "GET" || method == "HEAD") {
    ok = queryFromUrl(query, out, refusal);
  } else if (method == "POST") {
    if (!query.empty()) return refuse(refusal, 400, "invalid-query", "a POST carries its $QRP in the body, not the query");
    ok = htq->BODY() ? queryFromBody(htq->BODY()->data(), htq->BODY()->size(), out, refusal)
                     : refuse(refusal, 400, "invalid-query", "POST without a $QRP body");
  } else {
    return refuse(refusal, 405, "method-not-allowed", method + " is not served (GET, HEAD or POST)");
  }
  if (!ok) return false;
  out.ETAG = ifNoneMatch(headerValue(htq, "if-none-match"));
  return true;
}

// ---- upstream metadata ---------------------------------------------------------------------------

// An HTTP-date in IMF-fixdate form (RFC 9110 5.6.7, "Sun, 06 Nov 1994 08:49:37 GMT") as Unix milliseconds;
// 0 when `text` is not one.
inline int64_t httpDateMs(std::string_view text) {
  static const char* const kMonths[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
  if (text.size() != 29 || text.substr(3, 2) != ", " || text.substr(25) != " GMT" || text[7] != ' ' ||
      text[11] != ' ' || text[16] != ' ' || text[19] != ':' || text[22] != ':') {
    return 0;
  }
  auto digits = [&](size_t at, size_t n, int& value) {
    value = 0;
    for (size_t i = at; i < at + n; ++i) {
      if (text[i] < '0' || text[i] > '9') return false;
      value = value * 10 + (text[i] - '0');
    }
    return true;
  };
  int day = 0, year = 0, hour = 0, minute = 0, second = 0, month = -1;
  for (int i = 0; i < 12; ++i) {
    if (text.substr(8, 3) == kMonths[i]) month = i + 1;
  }
  if (month < 0 || !digits(5, 2, day) || !digits(12, 4, year) || !digits(17, 2, hour) || !digits(20, 2, minute) ||
      !digits(23, 2, second) || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) {
    return 0;
  }
  // days-from-civil (proleptic Gregorian)
  const int y = year - (month <= 2 ? 1 : 0);
  const int era = (y >= 0 ? y : y - 399) / 400;
  const unsigned yoe = static_cast<unsigned>(y - era * 400);
  const unsigned doy = (153u * static_cast<unsigned>(month + (month > 2 ? -3 : 9)) + 2u) / 5u + static_cast<unsigned>(day) - 1u;
  const unsigned doe = yoe * 365u + yoe / 4u - yoe / 100u + doy;
  const int64_t days = static_cast<int64_t>(era) * 146097 + static_cast<int64_t>(doe) - 719468;
  return ((days * 24 + hour) * 60 + minute) * 60000ll + second * 1000ll;
}

// The $DSR REFRESH_CADENCE_S of a probe fired by a tick: the TimerTick INTERVAL_MS (the cadence the node runs the
// probe at, stamped by the host on every fire) in whole seconds, rounded up so a sub-second cadence never reads
// as 0, saturating at UINT32_MAX. 0 (no tick, or a trigger not on a schedule) is the IDL's "not scheduled". The
// module states the node's cadence, never one of its own (stack #2426): `refreshCadenceS(tick ?
// tick->INTERVAL_MS() : 0)`.
inline uint32_t refreshCadenceS(uint64_t intervalMs) {
  const uint64_t seconds = intervalMs / 1000u + (intervalMs % 1000u != 0 ? 1u : 0u);
  return seconds > UINT32_MAX ? UINT32_MAX : static_cast<uint32_t>(seconds);
}

}  // namespace proxy
}  // namespace sdm
