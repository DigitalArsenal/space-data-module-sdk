// __MODULE_NAME__: an SDN data-source module, scaffolded from space-data-module-sdk's
// data-source-module template. Replace the GFZ example with your source; keep the shape.
//
// Two pure, deterministic stages. HTTP, storage and the clock belong to the host:
//   plan_requests   TimerTick (+ optional ModuleConfig `source_url`, `timeout_ms`)
//                     -> one HttpRequest (HREQ) on "request", for hostcap/http-request.
//   parse_records   HttpResponse (HRSP) whose BODY is the source's own wire format, here the
//                   GFZ Kp/ap/Ap/F10.7 text table (text/plain), parsed in WASM
//                   (+ optional ModuleConfig `include_partial_days`)
//                     -> size-prefixed $SPW stream on "records" and one IngestRequest (INGQ)
//                        on "meta", for hostcap/storage-ingest; one FlowNotice (FNTC) on "report".
//
// flows/__MODULE_NAME__-ingest.flow.json wires the two stages to hostcap/http-request and
// hostcap/storage-ingest, each record type on its own port (a flow output port carries one type).
//
// No exceptions (the SDK compiles -fno-exceptions): every check returns through fail().
// SDS enums are scoped (pvnSourceKind::Observation: C++17, as the modules repository generates
// them); the SDK's runtime frames keep theirs unscoped (R::reconcileMode_Duplicates).
#include "FlowNotice_generated.h"
#include "HttpRequest_generated.h"
#include "HttpResponse_generated.h"
#include "IngestRequest_generated.h"
#include "ModuleConfig_generated.h"
#include "TimerTick_generated.h"
#include "space_data_module_invoke.h"
#include "space_data_module_sha256.hpp"  // the SDK's one SHA-256 (sdm::sha256_hex)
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
constexpr double kTimeoutMs = 30000;  // config timeout_ms: 1000 to 120000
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

// One size-prefixed record appended to a port's stream. Every generated Pack is given its third
// argument (the rehasher, nullptr) explicitly: called through a pointer or a template, as here, a
// function has no default arguments.
template <typename Table, typename Native>
void appendRecord(std::vector<uint8_t>& stream, const Native& record, const char* identifier) {
  flatbuffers::FlatBufferBuilder b(1024);
  b.FinishSizePrefixed(Table::Pack(b, &record, nullptr), identifier);
  stream.insert(stream.end(), b.GetBufferPointer(), b.GetBufferPointer() + b.GetSize());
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

// The ModuleConfig keys one method accepts: each typed, a Number within [lo, hi] and whole when
// `whole`. A key the method does not name, a repeated key, or a value of another kind or out of
// range is refused, never ignored or defaulted. Adding configuration is one row in the method's
// table (and its line in the manifest's config port description).
struct ConfigKey {
  const char* key;
  R::configValueKind kind;
  std::string* text = nullptr;
  double* number = nullptr;
  bool* flag = nullptr;
  double lo = 0, hi = 0;
  bool whole = false;
};

ConfigKey stringKey(const char* key, std::string& out) {
  ConfigKey k{key, R::configValueKind_String};
  k.text = &out;
  return k;
}
ConfigKey numberKey(const char* key, double& out, double lo, double hi, bool whole) {
  ConfigKey k{key, R::configValueKind_Number};
  k.number = &out;
  k.lo = lo;
  k.hi = hi;
  k.whole = whole;
  return k;
}
ConfigKey boolKey(const char* key, bool& out) {
  ConfigKey k{key, R::configValueKind_Bool};
  k.flag = &out;
  return k;
}

std::string numberText(double v) {
  char out[32];
  std::snprintf(out, sizeof out, "%.15g", v);
  return out;
}

template <size_t N>
int readConfig(const R::ModuleConfig* config, const ConfigKey (&keys)[N]) {
  if (!config || !config->ENTRIES()) return 0;
  bool seen[N] = {};
  for (const R::ConfigEntry* e : *config->ENTRIES()) {
    if (!e || !e->KEY()) return fail("invalid-config", "config entry without a key");
    const std::string name = e->KEY()->str();
    size_t i = 0;
    while (i < N && name != keys[i].key) ++i;
    if (i == N) return fail("invalid-config", "unsupported config key: " + name);
    if (seen[i]) return fail("invalid-config", "config." + name + " given twice");
    seen[i] = true;
    const ConfigKey& k = keys[i];
    if (e->KIND() != k.kind) return fail("invalid-config", "config." + name + " has the wrong kind");
    if (k.kind == R::configValueKind_String) {
      if (!e->STRING_VALUE()) return fail("invalid-config", "config." + name + " must be a String");
      *k.text = e->STRING_VALUE()->str();
    } else if (k.kind == R::configValueKind_Number) {
      const double v = e->NUMBER_VALUE();
      if (!std::isfinite(v) || v < k.lo || v > k.hi || (k.whole && v != std::floor(v))) {
        return fail("invalid-config", "config." + name + " must be a " + (k.whole ? "whole " : "") + "Number from " +
                                          numberText(k.lo) + " to " + numberText(k.hi));
      }
      *k.number = v;
    } else {
      *k.flag = e->BOOL_VALUE();
    }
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
  double timeoutMs = kTimeoutMs;
  const ConfigKey keys[] = {stringKey("source_url", url), numberKey("timeout_ms", timeoutMs, 1000, 120000, true)};
  if (readConfig(in.config, keys)) return 1;
  if (url.rfind("https://", 0) != 0) return fail("invalid-config", "config.source_url must be an https:// URL");

  R::HttpRequestT request;
  request.METHOD = "GET";
  request.URL = url;
  auto accept = std::make_unique<R::HeaderT>();
  accept->NAME = "accept";
  accept->VALUE = kMediaType;
  request.HEADERS.push_back(std::move(accept));
  request.TIMEOUT_MS = static_cast<uint32_t>(timeoutMs);
  request.MAX_BYTES = kMaxBodyBytes;
  flatbuffers::FlatBufferBuilder b(256);
  R::FinishHttpRequestBuffer(b, R::HttpRequest::Pack(b, &request, nullptr));
  if (pushTyped("request", "HttpRequest.fbs", "HREQ", "HttpRequest", b) < 0) {
    return fail("output", "could not emit HttpRequest");
  }
  return 0;
}

// ---- parse_records -----------------------------------------------------------------------------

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
  const ConfigKey keys[] = {boolKey("include_partial_days", includePartial)};
  if (readConfig(in.config, keys)) return 1;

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
  const std::string sha256 = sdm::sha256_hex(body, bodySize);  // the batch id and the provenance receipt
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
    record.F107_DATA_TYPE = F107DataType::OBS;
    record.F107_OBS_CENTER81 = -1; record.F107_OBS_LAST81 = -1;
    record.F107_ADJ_CENTER81 = -1; record.F107_ADJ_LAST81 = -1;
    record.PROVENANCE = std::make_unique<PVNT>();
    record.PROVENANCE->SOURCE_ID = kSourceId;
    record.PROVENANCE->SOURCE_KIND = pvnSourceKind::Observation;
    record.PROVENANCE->ORIGINATOR = "GFZ Helmholtz Centre for Geosciences";
    record.PROVENANCE->PROVIDER_ID = kProviderId;
    record.PROVENANCE->PRODUCER = kProducer;
    record.PROVENANCE->LICENSE_CLASS = pvnLicenseClass::Reproducible;
    record.PROVENANCE->LICENSE_ID = "CC-BY-4.0";
    record.PROVENANCE->LINEAGE = "gfz-kp";
    record.PROVENANCE->SOURCE_URL = sourceUrl;
    record.PROVENANCE->SOURCE_VERSION = lastModified;
    record.PROVENANCE->RETRIEVED_AT = retrievedAt;
    record.PROVENANCE->SOURCE_SHA256 = sha256;
    record.PROVENANCE->SOURCE_BYTES = bodySize;
    appendRecord<SPW>(stream, record, SPWIdentifier());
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
  R::FinishIngestRequestBuffer(mb, R::IngestRequest::Pack(mb, &meta, nullptr));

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
  R::FinishFlowNoticeBuffer(nb, R::FlowNotice::Pack(nb, &notice, nullptr));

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
