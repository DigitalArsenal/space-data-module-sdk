// __MODULE_NAME__: an SDN data-source module, scaffolded from space-data-module-sdk's
// data-source-module template. Replace the GFZ example with your source; keep the shape.
//
// Two pure, deterministic stages. HTTP, storage and the clock belong to the host:
//   plan_requests   TimerTick (+ optional ModuleConfig `source_url`)
//                     -> one HttpRequest (HREQ) on "request", for hostcap/http-request.
//   parse_records   HttpResponse (HRSP) whose BODY is the source's own wire format, here the
//                   GFZ Kp/ap/Ap/F10.7 text table (text/plain), parsed in WASM
//                   (+ optional ModuleConfig `include_partial_days`)
//                     -> size-prefixed $SPW stream on "records" and one IngestRequest (INGQ)
//                        on "meta", for hostcap/storage-ingest; one FlowNotice (FNTC) on "report".
//
// No exceptions (the SDK compiles -fno-exceptions): every check returns through fail().
#include "FlowNotice_generated.h"
#include "HttpRequest_generated.h"
#include "HttpResponse_generated.h"
#include "IngestRequest_generated.h"
#include "ModuleConfig_generated.h"
#include "TimerTick_generated.h"
#include "space_data_module_invoke.h"
#include "SPW_generated.h"  // build.mjs replaces this line with the SDS header of the module's own pin.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

namespace R = sdn::runtime;

namespace {

constexpr const char* kProducer = "__PLUGIN_ID__@0.1.0";
constexpr const char* kParserVersion = "0.1.0";
constexpr const char* kProviderId = "gfz";
constexpr const char* kSourceName = "__MODULE_NAME__";
constexpr const char* kSourceId = "kp-ap-ap-sn-f107";
constexpr const char* kDefaultUrl = "https://kp.gfz.de/fileadmin/files_for_gfz_cms/Kp_ap_Ap_SN_F107_nowcast.txt";
// The foreign wire format this module parses. Never JSON: a source that only offers JSON is
// parsed the same way, but the media type it declares is checked here, not trusted.
constexpr const char* kMediaType = "text/plain";
constexpr const char* kLicenseLine = "# LICENSE: CC BY 4.0, except for the sunspot numbers";
constexpr const char* kCitation =
    "Matzka, J., Stolle, C., Yamazaki, Y., Bronkalla, O. and Morschhauser, A. (2021). The geomagnetic Kp "
    "index and derived indices of geomagnetic activity. Space Weather, doi:10.1029/2020SW002641. "
    "F10.7: Dominion Radio Astrophysical Observatory and Natural Resources Canada.";
constexpr uint64_t kMaxBodyBytes = 8ull << 20;  // the since-1932 file is about 3.4 MiB
constexpr uint32_t kTimeoutMs = 30000;
constexpr uint32_t kMaxConfigBytes = 64 * 1024;

std::string errorCode;
std::string errorMessage;

int fail(const char* code, const std::string& message) {
  if (errorCode.empty()) {
    errorCode = code;
    errorMessage = message;
  }
  return 1;
}

int pushTyped(const char* port, const char* schema, const char* id, const char* root,
              const flatbuffers::FlatBufferBuilder& b) {
  return plugin_push_output_ex(port, schema, id, PLUGIN_PAYLOAD_WIRE_FORMAT_FLATBUFFER, root, 0, 0,
                               b.GetBufferPointer(), b.GetSize());
}

// ---- inputs ------------------------------------------------------------------------------------

struct Inputs {
  const plugin_input_frame_t* data = nullptr;
  const R::ModuleConfig* config = nullptr;
};

// Exactly one frame on `dataPort` and at most one ModuleConfig on "config". The SDK has already
// refused a frame whose type the manifest does not accept; stream counts are checked here.
int collect(const char* dataPort, Inputs& in) {
  for (uint32_t i = 0; i < plugin_get_input_count(); ++i) {
    const plugin_input_frame_t* f = plugin_get_input_frame(i);
    if (!f || !f->port_id || !f->payload) return fail("invalid-input", "malformed input frame");
    if (std::strcmp(f->port_id, "config") == 0) {
      if (in.config) return fail("invalid-input", "at most one config frame");
      flatbuffers::Verifier v(f->payload, f->payload_length);
      if (f->payload_length > kMaxConfigBytes || !R::ModuleConfigBufferHasIdentifier(f->payload) ||
          !R::VerifyModuleConfigBuffer(v)) {
        return fail("invalid-input", "config is not a ModuleConfig (MCFG)");
      }
      in.config = R::GetModuleConfig(f->payload);
    } else if (std::strcmp(f->port_id, dataPort) == 0) {
      if (in.data) return fail("invalid-input", std::string("exactly one frame on ") + dataPort);
      in.data = f;
    }
  }
  if (!in.data) return fail("invalid-input", std::string("no frame on ") + dataPort);
  return 0;
}

// Every key a method accepts is named here; any other key is refused, never ignored.
int configString(const R::ModuleConfig* config, const char* key, std::string& out) {
  if (!config || !config->ENTRIES()) return 0;
  for (const R::ConfigEntry* e : *config->ENTRIES()) {
    if (!e || !e->KEY()) return fail("invalid-config", "config entry without a key");
    if (e->KEY()->str() != key) return fail("invalid-config", "unsupported config key: " + e->KEY()->str());
    if (e->KIND() != R::configValueKind_String || !e->STRING_VALUE()) {
      return fail("invalid-config", std::string("config.") + key + " must be a String");
    }
    out = e->STRING_VALUE()->str();
  }
  return 0;
}

int configBool(const R::ModuleConfig* config, const char* key, bool& out) {
  if (!config || !config->ENTRIES()) return 0;
  for (const R::ConfigEntry* e : *config->ENTRIES()) {
    if (!e || !e->KEY()) return fail("invalid-config", "config entry without a key");
    if (e->KEY()->str() != key) return fail("invalid-config", "unsupported config key: " + e->KEY()->str());
    if (e->KIND() != R::configValueKind_Bool) return fail("invalid-config", std::string("config.") + key + " must be a Bool");
    out = e->BOOL_VALUE();
  }
  return 0;
}

// ---- plan_requests -----------------------------------------------------------------------------

int planRequests() {
  Inputs in;
  if (collect("tick", in)) return 1;
  flatbuffers::Verifier v(in.data->payload, in.data->payload_length);
  if (!R::TimerTickBufferHasIdentifier(in.data->payload) || !R::VerifyTimerTickBuffer(v)) {
    return fail("invalid-input", "tick is not a TimerTick (TICK)");
  }
  std::string url = kDefaultUrl;
  if (configString(in.config, "source_url", url)) return 1;
  if (url.rfind("https://", 0) != 0) return fail("invalid-config", "config.source_url must be an https:// URL");

  R::HttpRequestT request;
  request.METHOD = "GET";
  request.URL = url;
  auto accept = std::make_unique<R::HeaderT>();
  accept->NAME = "accept";
  accept->VALUE = kMediaType;
  request.HEADERS.push_back(std::move(accept));
  request.TIMEOUT_MS = kTimeoutMs;
  request.MAX_BYTES = kMaxBodyBytes;
  flatbuffers::FlatBufferBuilder b(256);
  R::FinishHttpRequestBuffer(b, R::HttpRequest::Pack(b, &request));
  if (pushTyped("request", "HttpRequest.fbs", "HREQ", "HttpRequest", b) < 0) {
    return fail("output", "could not emit HttpRequest");
  }
  return 0;
}

// ---- parse_records -----------------------------------------------------------------------------

// SHA-256 (FIPS 180-4) of the source bytes: the batch id and the provenance receipt.
std::string sha256Hex(const uint8_t* data, size_t size) {
  static const uint32_t k[64] = {
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
  uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  std::vector<uint8_t> m(data, data + size);
  m.push_back(0x80);
  while (m.size() % 64 != 56) m.push_back(0);
  const uint64_t bits = static_cast<uint64_t>(size) * 8;
  for (int i = 7; i >= 0; --i) m.push_back(static_cast<uint8_t>(bits >> (i * 8)));
  auto rotr = [](uint32_t x, int n) { return (x >> n) | (x << (32 - n)); };
  for (size_t off = 0; off < m.size(); off += 64) {
    uint32_t w[64];
    for (int i = 0; i < 16; ++i) {
      w[i] = (uint32_t(m[off + 4 * i]) << 24) | (uint32_t(m[off + 4 * i + 1]) << 16) |
             (uint32_t(m[off + 4 * i + 2]) << 8) | uint32_t(m[off + 4 * i + 3]);
    }
    for (int i = 16; i < 64; ++i) {
      const uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
      const uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; ++i) {
      const uint32_t t1 = hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i];
      const uint32_t t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      hh = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  char out[65];
  for (int i = 0; i < 8; ++i) std::snprintf(out + 8 * i, 9, "%08x", h[i]);
  return std::string(out, 64);
}

// RFC 3339 UTC with milliseconds from Unix milliseconds (civil-from-days, proleptic Gregorian).
std::string rfc3339(uint64_t ms) {
  const int64_t days = static_cast<int64_t>(ms / 86400000ull);
  const uint64_t rem = ms % 86400000ull;
  const int64_t z = days + 719468;
  const int64_t era = (z >= 0 ? z : z - 146096) / 146097;
  const int64_t doe = z - era * 146097;
  const int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  const int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  const int64_t mp = (5 * doy + 2) / 153;
  const int64_t d = doy - (153 * mp + 2) / 5 + 1;
  const int64_t m = mp + (mp < 10 ? 3 : -9);
  const int64_t y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  char out[32];
  std::snprintf(out, sizeof out, "%04lld-%02lld-%02lldT%02llu:%02llu:%02llu.%03lluZ", static_cast<long long>(y),
                static_cast<long long>(m), static_cast<long long>(d), static_cast<unsigned long long>(rem / 3600000),
                static_cast<unsigned long long>(rem / 60000 % 60), static_cast<unsigned long long>(rem / 1000 % 60),
                static_cast<unsigned long long>(rem % 1000));
  return out;
}

std::string headerValue(const R::HttpResponse* response, const char* name) {
  if (!response->HEADERS()) return "";
  for (const R::Header* h : *response->HEADERS()) {
    if (h && h->NAME() && h->VALUE() && h->NAME()->str() == name) return h->VALUE()->str();
  }
  return "";
}

std::string mediaTypeOf(const std::string& contentType) {
  std::string out;
  for (char c : contentType.substr(0, contentType.find(';'))) {
    if (c != ' ' && c != '\t') out.push_back(static_cast<char>(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c));
  }
  return out;
}

// One data line of the GFZ table: YYYY MM DD days days_m Bsr dB Kp1..Kp8 ap1..ap8 Ap SN F10.7obs
// F10.7adj D (28 blank-separated columns; -1 marks a missing value). SN is never read: its
// licence (CC BY-NC 4.0) is not the table's.
bool splitColumns(const std::string& line, double (&v)[28]) {
  const char* p = line.c_str();
  int n = 0;
  while (*p) {
    while (*p == ' ' || *p == '\t' || *p == '\r') ++p;
    if (!*p) break;
    if (n == 28) return false;
    char* end = nullptr;
    v[n] = std::strtod(p, &end);
    if (end == p || !std::isfinite(v[n])) return false;
    ++n;
    p = end;
  }
  return n == 28;
}

int parseRecords() {
  Inputs in;
  if (collect("response", in)) return 1;
  flatbuffers::Verifier v(in.data->payload, in.data->payload_length);
  if (!R::HttpResponseBufferHasIdentifier(in.data->payload) || !R::VerifyHttpResponseBuffer(v)) {
    return fail("invalid-input", "response is not an HttpResponse (HRSP)");
  }
  bool includePartial = false;
  if (configBool(in.config, "include_partial_days", includePartial)) return 1;

  const R::HttpResponse* response = R::GetHttpResponse(in.data->payload);
  if (response->ERROR() && response->ERROR()->size() > 0) {
    return fail("source-refused", "host could not fetch the source: " + response->ERROR()->str());
  }
  if (response->STATUS() != 200) {
    return fail("source-refused", "source answered HTTP " + std::to_string(response->STATUS()));
  }
  const std::string contentType = headerValue(response, "content-type");
  if (mediaTypeOf(contentType) != kMediaType) {
    return fail("source-refused", "source media type is \"" + contentType + "\", expected " + kMediaType);
  }
  if (!response->BODY() || response->BODY()->size() == 0) return fail("source-refused", "empty source body");
  const uint8_t* body = response->BODY()->data();
  const size_t bodySize = response->BODY()->size();
  const std::string text(reinterpret_cast<const char*>(body), bodySize);
  if (text.find(kLicenseLine) == std::string::npos) {
    return fail("source-refused", "source is not the GFZ Kp/ap/Ap/F10.7 table (licence line missing)");
  }

  const std::string sourceUrl = response->URL() ? response->URL()->str() : "";
  const std::string sha256 = sha256Hex(body, bodySize);
  const uint64_t retrievedMs = response->RETRIEVED_MS();
  const std::string retrievedAt = rfc3339(retrievedMs);
  const std::string lastModified = headerValue(response, "last-modified");

  std::vector<uint8_t> stream;
  std::string first, last;
  uint64_t count = 0, skipped = 0;
  size_t start = 0;
  while (start < text.size()) {
    size_t end = text.find('\n', start);
    if (end == std::string::npos) end = text.size();
    const std::string line = text.substr(start, end - start);
    start = end + 1;
    if (line.empty() || line[0] == '#' || line.find_first_not_of(" \t\r") == std::string::npos) continue;
    double c[28];
    if (!splitColumns(line, c)) return fail("source-refused", "malformed data line: " + line);
    const int y = static_cast<int>(c[0]), mo = static_cast<int>(c[1]), d = static_cast<int>(c[2]);
    if (y < 1932 || mo < 1 || mo > 12 || d < 1 || d > 31) return fail("source-refused", "bad date: " + line);
    char date[16];
    std::snprintf(date, sizeof date, "%04d-%02d-%02d", y, mo, d);
    if (!last.empty() && std::string(date) <= last) return fail("source-refused", "dates out of order at " + std::string(date));

    int kp[8], ap[8];
    bool complete = c[23] >= 0;
    for (int i = 0; i < 8; ++i) {
      kp[i] = c[7 + i] < 0 ? -1 : static_cast<int>(std::lround(c[7 + i] * 10));  // Kp in tenths: 0+ is 3, 1- is 7
      ap[i] = c[15 + i] < 0 ? -1 : static_cast<int>(c[15 + i]);
      complete = complete && kp[i] >= 0 && ap[i] >= 0;
    }
    if (!complete && !includePartial) {
      ++skipped;
      continue;
    }

    SPWT record;
    record.DATE = date;
    record.BSRN = static_cast<int>(c[5]);
    record.ND = static_cast<int>(c[6]);
    record.KP1 = kp[0]; record.KP2 = kp[1]; record.KP3 = kp[2]; record.KP4 = kp[3];
    record.KP5 = kp[4]; record.KP6 = kp[5]; record.KP7 = kp[6]; record.KP8 = kp[7];
    int kpSum = 0;
    for (int k : kp) kpSum = (kpSum < 0 || k < 0) ? -1 : kpSum + k;
    record.KP_SUM = kpSum;
    record.AP1 = ap[0]; record.AP2 = ap[1]; record.AP3 = ap[2]; record.AP4 = ap[3];
    record.AP5 = ap[4]; record.AP6 = ap[5]; record.AP7 = ap[6]; record.AP8 = ap[7];
    record.AP_AVG = c[23] < 0 ? -1 : static_cast<int>(c[23]);
    // Not in this source, or not read from it: -1, never a silent 0.
    record.CP = -1; record.C9 = -1; record.ISN = -1;
    record.F107_OBS = static_cast<float>(c[25]);
    record.F107_ADJ = static_cast<float>(c[26]);
    record.F107_DATA_TYPE = F107DataType_OBS;
    record.F107_OBS_CENTER81 = -1; record.F107_OBS_LAST81 = -1;
    record.F107_ADJ_CENTER81 = -1; record.F107_ADJ_LAST81 = -1;
    record.PROVENANCE = std::make_unique<PVNT>();
    record.PROVENANCE->SOURCE_ID = kSourceId;
    record.PROVENANCE->SOURCE_KIND = pvnSourceKind_Observation;
    record.PROVENANCE->ORIGINATOR = "GFZ Helmholtz Centre for Geosciences";
    record.PROVENANCE->PROVIDER_ID = kProviderId;
    record.PROVENANCE->PRODUCER = kProducer;
    record.PROVENANCE->LICENSE_CLASS = pvnLicenseClass_Reproducible;
    record.PROVENANCE->LICENSE_ID = "CC-BY-4.0";
    record.PROVENANCE->LINEAGE = "gfz-kp";
    record.PROVENANCE->SOURCE_URL = sourceUrl;
    record.PROVENANCE->SOURCE_VERSION = lastModified;
    record.PROVENANCE->RETRIEVED_AT = retrievedAt;
    record.PROVENANCE->SOURCE_SHA256 = sha256;
    record.PROVENANCE->SOURCE_BYTES = bodySize;
    flatbuffers::FlatBufferBuilder rb(1024);
    FinishSizePrefixedSPWBuffer(rb, SPW::Pack(rb, &record));
    stream.insert(stream.end(), rb.GetBufferPointer(), rb.GetBufferPointer() + rb.GetSize());
    if (first.empty()) first = date;
    last = date;
    ++count;
  }
  if (count == 0) return fail("source-refused", "no complete day in the source");

  R::IngestRequestT meta;
  meta.SCHEMA = "SPW.fbs";
  meta.RECONCILE = R::reconcileMode_Duplicates;
  meta.TAGS = std::make_unique<R::SourceTagsT>();
  meta.TAGS->PROVIDER_ID = kProviderId;
  meta.TAGS->SOURCE_NAME = kSourceName;
  meta.TAGS->BATCH_ID = sha256;
  meta.TAGS->SOURCE_URL = sourceUrl;
  meta.TAGS->LICENSE = "CC-BY-4.0";
  meta.TAGS->LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";
  meta.TAGS->CITATION = kCitation;
  meta.PROVENANCE = std::make_unique<R::ProvenanceT>();
  meta.PROVENANCE->SOURCE_URL = sourceUrl;
  meta.PROVENANCE->HTTP_STATUS = response->STATUS();
  meta.PROVENANCE->ETAG = headerValue(response, "etag");
  meta.PROVENANCE->LAST_MODIFIED = lastModified;
  meta.PROVENANCE->CONTENT_TYPE = contentType;
  meta.PROVENANCE->RETRIEVED_MS = retrievedMs;
  meta.PROVENANCE->PARSER = "__PLUGIN_ID__";
  meta.PROVENANCE->PARSER_VERSION = kParserVersion;
  meta.PROVENANCE->SOURCE_SHA256 = sha256;
  meta.PROVENANCE->NORMALIZED_COUNT = count;
  meta.PROVENANCE->SCHEMAS = {meta.SCHEMA};
  meta.PROVENANCE->SCHEMA_COUNTS = {count};
  if (skipped) meta.PROVENANCE->WARNINGS = {"skipped-partial-days:" + std::to_string(skipped)};
  flatbuffers::FlatBufferBuilder mb(1024);
  R::FinishIngestRequestBuffer(mb, R::IngestRequest::Pack(mb, &meta));

  R::FlowNoticeT notice;
  notice.KIND = R::flowNoticeKind_Info;
  notice.SCHEMA = "SPW.fbs";
  notice.PROVIDER_ID = kProviderId;
  notice.SOURCE_NAME = kSourceName;
  notice.BATCH_ID = sha256;
  notice.COUNT = count;
  notice.REASON = "ok";
  notice.ITEMS = {"first=" + first, "last=" + last, "skipped-partial-days=" + std::to_string(skipped)};
  notice.AT_MS = retrievedMs;
  flatbuffers::FlatBufferBuilder nb(512);
  R::FinishFlowNoticeBuffer(nb, R::FlowNotice::Pack(nb, &notice));

  if (plugin_push_output_ex("records", "SPW.fbs", "$SPW", PLUGIN_PAYLOAD_WIRE_FORMAT_FLATBUFFER, "SPW", 0, 0,
                            stream.data(), static_cast<uint32_t>(stream.size())) < 0 ||
      pushTyped("meta", "IngestRequest.fbs", "INGQ", "IngestRequest", mb) < 0 ||
      pushTyped("report", "FlowNotice.fbs", "FNTC", "FlowNotice", nb) < 0) {
    return fail("output", "could not emit outputs");
  }
  return 0;
}

// A failed stage emits nothing but its error: partial outputs never leave the module.
int guard(int (*stage)()) {
  plugin_reset_output_state();
  errorCode.clear();
  errorMessage.clear();
  if (stage() != 0 || !errorCode.empty()) {
    plugin_reset_output_state();
    plugin_set_error(errorCode.empty() ? "failed" : errorCode.c_str(), errorMessage.c_str());
    return 1;
  }
  return 0;
}

}  // namespace

extern "C" int plan_requests() { return guard(planRequests); }
extern "C" int parse_records() { return guard(parseRecords); }
