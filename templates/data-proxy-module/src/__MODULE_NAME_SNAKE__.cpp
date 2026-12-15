// __MODULE_NAME__: an SDN data-proxy module, scaffolded from space-data-module-sdk's data-proxy-module
// template. Replace the GFZ example with your source; keep the shape.
//
// A data proxy keeps a metadata record of one external source ($DSR) and serves its records by pass-through:
// a $QRP request becomes upstream HTTP, the reply becomes SDS records streamed back behind a $QRP page header,
// and nothing is stored. Five pure, deterministic methods; HTTP, the timer and the $DSR store are the host's:
//   describe        [TimerTick] (+ ModuleConfig)  -> $DSR on "source": identity, terms, served types, limits, and
//                                                    REFRESH_CADENCE_S from the tick's INTERVAL_MS.
//   probe_requests  TimerTick (+ ModuleConfig)    -> HttpRequest(s) on "requests": cheap upstream probes,
//                                                    each CONTEXT a size-prefixed $DSR naming its target.
//   fold_probe      HttpResponse(s) + $DSR        -> $DSR on "source": revision, freshness, counts, status.
//   plan_request    $HTQ or $QRP (+ ModuleConfig) -> HttpRequest(s) on "upstream" (CONTEXT = the $QRP), or a
//                                                    $QRP Error on "refusal".
//   translate       HttpResponse(s)               -> the $QRP on "decision" and the page on "page": a $QRP
//                                                    header and RECORD_COUNT size-prefixed $SPW, or an Error.
//
// flows/__MODULE_NAME__-proxy.flow.json mounts plan_request -> hostcap/http-request -> translate ->
// foundation/http-respond at /api/v1/source/__MODULE_NAME__/records; flows/__MODULE_NAME__-probe.flow.json
// runs describe and probe_requests -> hostcap/http-request -> fold_probe on a timer and emits the $DSR.
//
// No exceptions (the SDK compiles -fno-exceptions): every check returns through fail(). No clock: every time
// comes from an input (the HttpResponse's RETRIEVED_MS), so equal inputs give equal bytes everywhere.
#include "HttpRequest_generated.h"
#include "HttpRequestAbi_generated.h"
#include "HttpResponse_generated.h"
#include "ModuleConfig_generated.h"
#include "TimerTick_generated.h"
#include "space_data_module_invoke.h"
#include "space_data_module_sha256.hpp"  // the SDK's one SHA-256 (sdm::sha256_hex)
#include "SPW_generated.h"  // build.mjs replaces the SDS includes with the header of the module's own pin.
#include "QRP_generated.h"
#include "DSR_generated.h"
#include "space_data_module_proxy.hpp"  // after the SDS header: the request grammar (sdm::proxy)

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

// ---- the source ---------------------------------------------------------------------------------------
constexpr const char* kSourceId = "__MODULE_NAME__";  // the route: /api/v1/source/__MODULE_NAME__/records
constexpr const char* kProducer = "__PLUGIN_ID__@0.1.0";
constexpr const char* kName = "GFZ Kp, ap, Ap and F10.7 nowcast";
constexpr const char* kProvider = "GFZ Helmholtz Centre for Geosciences";
constexpr const char* kDescription =
    "Daily planetary geomagnetic indices Kp, ap and Ap with the F10.7 solar radio flux, nowcast, served as SDS $SPW.";
constexpr const char* kDefaultUrl = "https://kp.gfz.de/fileadmin/files_for_gfz_cms/Kp_ap_Ap_SN_F107_nowcast.txt";
// The foreign wire format, checked rather than trusted. A source in XML or JSON is parsed the same way, here.
constexpr const char* kMediaType = "text/plain";
constexpr const char* kLicenseLine = "# LICENSE: CC BY 4.0, except for the sunspot numbers";
constexpr const char* kLicense = "CC-BY-4.0";
constexpr const char* kLicenseUrl = "https://creativecommons.org/licenses/by/4.0/";
constexpr const char* kAttribution =
    "Matzka, J., Stolle, C., Yamazaki, Y., Bronkalla, O. and Morschhauser, A. (2021). The geomagnetic Kp "
    "index and derived indices of geomagnetic activity. Space Weather, doi:10.1029/2020SW002641. "
    "F10.7: Dominion Radio Astrophysical Observatory and Natural Resources Canada.";
constexpr uint32_t kRateLimitPerMin = 30;      // upstream requests per minute the node's edge may pass
constexpr uint32_t kMaxRecords = 1000;         // MAX_RECORDS_PER_RESPONSE: the LIMIT ceiling
constexpr uint32_t kDefaultLimit = 100;        // LIMIT absent or 0
constexpr uint64_t kMaxBodyBytes = 8ull << 20;  // the since-1932 file is about 3.4 MiB
constexpr double kTimeoutMs = 30000;            // config timeout_ms: 1000 to 120000
constexpr uint32_t kMaxConfigBytes = 64 * 1024;
// The record types served, each with the SDS schema version build.mjs read from the module's pin.
struct ServedType {
  const char* code;
  const char* version;
};
constexpr ServedType kServed[] = {{"SPW", SDS_SCHEMA_VERSION_SPW}};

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

// One size-prefixed record appended to a stream. Every generated Pack is given its third argument (the
// rehasher, nullptr) explicitly: called through a template, a function has no default arguments.
template <typename Table, typename Native>
void appendRecord(std::vector<uint8_t>& stream, const Native& record, const char* identifier) {
  flatbuffers::FlatBufferBuilder b(1024);
  b.FinishSizePrefixed(Table::Pack(b, &record, nullptr), identifier);
  stream.insert(stream.end(), b.GetBufferPointer(), b.GetBufferPointer() + b.GetSize());
}

template <typename Table, typename Native>
std::vector<uint8_t> sizePrefixed(const Native& record, const char* identifier) {
  std::vector<uint8_t> out;
  appendRecord<Table>(out, record, identifier);
  return out;
}

// ---- inputs -------------------------------------------------------------------------------------------

struct Inputs {
  std::vector<const plugin_input_frame_t*> frames[2];  // the method's data ports, in the order named
  const R::ModuleConfig* config = nullptr;
};

// Frames by port: `ports[i]` collects into frames[i]; at most one ModuleConfig on "config". The SDK has
// already refused a frame whose type the manifest does not accept; counts are checked by each method.
int collect(const char* const (&ports)[2], Inputs& in) {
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
      continue;
    }
    for (int p = 0; p < 2; ++p) {
      if (ports[p] && std::strcmp(f->port_id, ports[p]) == 0) in.frames[p].push_back(f);
    }
  }
  return 0;
}

// The ModuleConfig keys of this source, one table for every method (the source's configuration is one
// thing): each typed, a Number within [lo, hi] and whole when `whole`. An unknown, repeated, mistyped or
// out-of-range key is refused, never ignored or defaulted. Adding configuration is one row here and its line
// in each config port's description in the manifest.
struct ConfigKey {
  const char* key;
  R::configValueKind kind;
  std::string* text = nullptr;
  double* number = nullptr;
  double lo = 0, hi = 0;
  bool whole = false;
};

std::string numberText(double v) {
  char out[32];
  std::snprintf(out, sizeof out, "%.15g", v);
  return out;
}

struct SourceConfig {
  std::string url = kDefaultUrl;
  double timeoutMs = kTimeoutMs;
};

int readConfig(const R::ModuleConfig* config, SourceConfig& out) {
  ConfigKey keys[2] = {{"source_url", R::configValueKind_String}, {"timeout_ms", R::configValueKind_Number}};
  keys[0].text = &out.url;
  keys[1].number = &out.timeoutMs;
  keys[1].lo = 1000;
  keys[1].hi = 120000;
  keys[1].whole = true;
  bool seen[2] = {};
  if (config && config->ENTRIES()) {
    for (const R::ConfigEntry* e : *config->ENTRIES()) {
      if (!e || !e->KEY()) return fail("invalid-config", "config entry without a key");
      const std::string name = e->KEY()->str();
      size_t i = 0;
      while (i < 2 && name != keys[i].key) ++i;
      if (i == 2) return fail("invalid-config", "unsupported config key: " + name);
      if (seen[i]) return fail("invalid-config", "config." + name + " given twice");
      seen[i] = true;
      const ConfigKey& k = keys[i];
      if (e->KIND() != k.kind) return fail("invalid-config", "config." + name + " has the wrong kind");
      if (k.kind == R::configValueKind_String) {
        if (!e->STRING_VALUE()) return fail("invalid-config", "config." + name + " must be a String");
        *k.text = e->STRING_VALUE()->str();
      } else {
        const double v = e->NUMBER_VALUE();
        if (!std::isfinite(v) || v < k.lo || v > k.hi || (k.whole && v != std::floor(v))) {
          return fail("invalid-config", "config." + name + " must be a " + (k.whole ? "whole " : "") + "Number from " +
                                            numberText(k.lo) + " to " + numberText(k.hi));
        }
        *k.number = v;
      }
    }
  }
  if (out.url.rfind("https://", 0) != 0) return fail("invalid-config", "config.source_url must be an https:// URL");
  return 0;
}

// ---- the upstream's wire format (the part to replace) --------------------------------------------------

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

// Unix milliseconds of 00:00 UTC on a proleptic Gregorian date (days-from-civil).
int64_t dayStartMs(int y, int m, int d) {
  y -= m <= 2 ? 1 : 0;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const unsigned yoe = static_cast<unsigned>(y - era * 400);
  const unsigned doy = (153u * static_cast<unsigned>(m + (m > 2 ? -3 : 9)) + 2u) / 5u + static_cast<unsigned>(d) - 1u;
  const unsigned doe = yoe * 365u + yoe / 4u - yoe / 100u + doy;
  return (static_cast<int64_t>(era) * 146097 + static_cast<int64_t>(doe) - 719468) * 86400000ll;
}

// One UT day of the GFZ table: YYYY MM DD days days_m Bsr dB Kp1..Kp8 ap1..ap8 Ap SN F10.7obs F10.7adj D
// (28 blank-separated columns; -1 marks a missing value). SN is never read: its licence (CC BY-NC 4.0) is not
// the table's.
struct Day {
  std::string date;
  int64_t epochMs = 0;
  double c[28];
};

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

// The upstream answer, checked (status, media type, licence line) and parsed. False with `why` set when the
// upstream failed or answered something else; the caller reports it (a $DSR DOWN, a 502 page).
bool readUpstream(const R::HttpResponse* response, std::vector<Day>& days, std::string& why) {
  if (response->ERROR() && response->ERROR()->size() > 0) {
    why = "host could not fetch the source: " + response->ERROR()->str();
    return false;
  }
  if (response->STATUS() != 200) {
    why = "source answered HTTP " + std::to_string(response->STATUS());
    return false;
  }
  const std::string contentType = headerValue(response, "content-type");
  if (mediaTypeOf(contentType) != kMediaType) {
    why = "source media type is \"" + contentType + "\", expected " + kMediaType;
    return false;
  }
  if (!response->BODY() || response->BODY()->size() == 0) {
    why = "empty source body";
    return false;
  }
  const std::string text(reinterpret_cast<const char*>(response->BODY()->data()), response->BODY()->size());
  if (text.find(kLicenseLine) == std::string::npos) {
    why = "source is not the GFZ Kp/ap/Ap/F10.7 table (licence line missing)";
    return false;
  }
  size_t start = 0;
  while (start < text.size()) {
    size_t end = text.find('\n', start);
    if (end == std::string::npos) end = text.size();
    const std::string line = text.substr(start, end - start);
    start = end + 1;
    if (line.empty() || line[0] == '#' || line.find_first_not_of(" \t\r") == std::string::npos) continue;
    Day day;
    if (!splitColumns(line, day.c)) {
      why = "malformed data line: " + line;
      return false;
    }
    const int y = static_cast<int>(day.c[0]), mo = static_cast<int>(day.c[1]), d = static_cast<int>(day.c[2]);
    if (y < 1932 || mo < 1 || mo > 12 || d < 1 || d > 31) {
      why = "bad date: " + line;
      return false;
    }
    char date[16];
    std::snprintf(date, sizeof date, "%04d-%02d-%02d", y, mo, d);
    if (!days.empty() && std::string(date) <= days.back().date) {
      why = "dates out of order at " + std::string(date);
      return false;
    }
    day.date = date;
    day.epochMs = dayStartMs(y, mo, d);
    days.push_back(day);
  }
  if (days.empty()) {
    why = "no data line in the source";
    return false;
  }
  return true;
}

// The $SPW record of one day, with $PVN provenance of the upstream answer it was read from.
SPWT spwOf(const Day& day, const R::HttpResponse* response, const std::string& sha256) {
  const double* c = day.c;
  int kp[8], ap[8];
  for (int i = 0; i < 8; ++i) {
    kp[i] = c[7 + i] < 0 ? -1 : static_cast<int>(std::lround(c[7 + i] * 10));  // Kp in tenths: 0+ is 3, 1- is 7
    ap[i] = c[15 + i] < 0 ? -1 : static_cast<int>(c[15 + i]);
  }
  SPWT record;
  record.DATE = day.date;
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
  record.PROVENANCE->ORIGINATOR = kProvider;
  record.PROVENANCE->PROVIDER_ID = "gfz";
  record.PROVENANCE->PRODUCER = kProducer;
  record.PROVENANCE->LICENSE_CLASS = pvnLicenseClass::Reproducible;
  record.PROVENANCE->LICENSE_ID = kLicense;
  record.PROVENANCE->LINEAGE = "gfz-kp";
  record.PROVENANCE->SOURCE_URL = response->URL() ? response->URL()->str() : "";
  record.PROVENANCE->SOURCE_VERSION = headerValue(response, "last-modified");
  record.PROVENANCE->RETRIEVED_AT = rfc3339(response->RETRIEVED_MS());
  record.PROVENANCE->SOURCE_SHA256 = sha256;
  record.PROVENANCE->SOURCE_BYTES = response->BODY()->size();
  return record;
}

// ---- describe -----------------------------------------------------------------------------------------

// The source as it is configured, before any probe: the one home of its identity, terms and limits.
// REFRESH_CADENCE_S is the node's, not the module's: the cadence the host runs the probe at (stack #2426).
void describeSource(const SourceConfig& cfg, uint32_t refreshCadenceS, DSRT& dsr) {
  dsr = DSRT();
  dsr.SOURCE_ID = kSourceId;
  dsr.NAME = kName;
  dsr.PROVIDER = kProvider;
  dsr.BASE_URL = cfg.url;
  dsr.DESCRIPTION = kDescription;
  dsr.LICENSE = kLicense;
  dsr.LICENSE_URL = kLicenseUrl;
  dsr.ATTRIBUTION = kAttribution;
  for (const ServedType& served : kServed) {
    auto type = std::make_unique<DSRServedTypeT>();
    type->SCHEMA_CODE = served.code;
    type->SCHEMA_VERSION = served.version;
    dsr.SERVED_TYPES.push_back(std::move(type));
  }
  dsr.REVISION_KIND = dsrRevisionKind::LAST_MODIFIED;
  dsr.REFRESH_CADENCE_S = refreshCadenceS;
  dsr.RATE_LIMIT_PER_MIN = kRateLimitPerMin;
  dsr.MAX_RECORDS_PER_RESPONSE = kMaxRecords;
}

int emitSource(const DSRT& dsr) {
  flatbuffers::FlatBufferBuilder b(1024);
  b.Finish(DSR::Pack(b, &dsr, nullptr), DSRIdentifier());
  return pushTyped("source", "DSR.fbs", "$DSR", "DSR", b) < 0 ? fail("output", "could not emit the $DSR") : 0;
}

int describeSourceStage() {
  Inputs in;
  const char* const ports[2] = {"tick", nullptr};
  if (collect(ports, in)) return 1;
  if (in.frames[0].size() > 1) return fail("invalid-input", "at most one frame on tick");
  // The tick's INTERVAL_MS is the cadence the node runs this probe at; no tick (not fired by a timer) is 0,
  // "not scheduled".
  uint64_t intervalMs = 0;
  if (!in.frames[0].empty()) {
    flatbuffers::Verifier v(in.frames[0][0]->payload, in.frames[0][0]->payload_length);
    if (!R::TimerTickBufferHasIdentifier(in.frames[0][0]->payload) || !R::VerifyTimerTickBuffer(v)) {
      return fail("invalid-input", "tick is not a TimerTick (TICK)");
    }
    intervalMs = R::GetTimerTick(in.frames[0][0]->payload)->INTERVAL_MS();
  }
  SourceConfig cfg;
  if (readConfig(in.config, cfg)) return 1;
  DSRT dsr;
  describeSource(cfg, sdm::proxy::refreshCadenceS(intervalMs), dsr);
  return emitSource(dsr);
}

// ---- probe_requests -----------------------------------------------------------------------------------

// Validators are the module's: the node sends the upstream exactly these headers. The client's If-None-Match
// rides the $QRP in CONTEXT to translate's decision, where foundation/http-respond answers 304; it is never
// sent upstream, so every upstream answer is a full body for translate and fold_probe.
R::HttpRequestT upstreamRequest(const SourceConfig& cfg, std::vector<uint8_t> context) {
  R::HttpRequestT request;
  request.METHOD = "GET";
  request.URL = cfg.url;
  auto accept = std::make_unique<R::HeaderT>();
  accept->NAME = "accept";
  accept->VALUE = kMediaType;
  request.HEADERS.push_back(std::move(accept));
  request.TIMEOUT_MS = static_cast<uint32_t>(cfg.timeoutMs);
  request.MAX_BYTES = kMaxBodyBytes;
  request.CONTEXT = std::move(context);
  return request;
}

int emitRequest(const char* port, const R::HttpRequestT& request) {
  flatbuffers::FlatBufferBuilder b(512);
  R::FinishHttpRequestBuffer(b, R::HttpRequest::Pack(b, &request, nullptr));
  return pushTyped(port, "HttpRequest.fbs", "HREQ", "HttpRequest", b) < 0 ? fail("output", "could not emit HttpRequest") : 0;
}

// One probe per upstream resource. This source is one file, so one source-level probe: its CONTEXT is a $DSR
// carrying only SOURCE_ID (a probe of one served type's own SOURCE_URL would also carry that SERVED_TYPES
// entry, e.g. DSN Now's config.xml), and the whole file is cheap enough to count its days.
int probeRequests() {
  Inputs in;
  const char* const ports[2] = {"tick", nullptr};
  if (collect(ports, in)) return 1;
  if (in.frames[0].size() != 1) return fail("invalid-input", "exactly one frame on tick");
  flatbuffers::Verifier v(in.frames[0][0]->payload, in.frames[0][0]->payload_length);
  if (!R::TimerTickBufferHasIdentifier(in.frames[0][0]->payload) || !R::VerifyTimerTickBuffer(v)) {
    return fail("invalid-input", "tick is not a TimerTick (TICK)");
  }
  SourceConfig cfg;
  if (readConfig(in.config, cfg)) return 1;
  DSRT target;
  target.SOURCE_ID = kSourceId;
  return emitRequest("requests", upstreamRequest(cfg, sizePrefixed<DSR>(target, DSRIdentifier())));
}

// ---- fold_probe ---------------------------------------------------------------------------------------

// Folds every probe response into the $DSR it is given (describe's, or the one the node stored): a fact the
// probe did not establish keeps its prior value. LAST_CHECKED_AT_MS and LAST_ERROR_AT_MS are the host's
// RETRIEVED_MS; STATUS is OK when every probe succeeded, DOWN when none did, DEGRADED between.
int foldProbe() {
  Inputs in;
  const char* const ports[2] = {"response", "source"};
  if (collect(ports, in)) return 1;
  if (in.frames[0].empty()) return fail("invalid-input", "no frame on response");
  if (in.frames[1].size() != 1) return fail("invalid-input", "exactly one $DSR on source");
  const plugin_input_frame_t* sf = in.frames[1][0];
  flatbuffers::Verifier sv(sf->payload, sf->payload_length);
  if (!DSRBufferHasIdentifier(sf->payload) || !VerifyDSRBuffer(sv)) return fail("invalid-input", "source is not a $DSR");
  std::unique_ptr<DSRT> dsr = UnPackDSR(sf->payload);
  if (dsr->SOURCE_ID != kSourceId) return fail("invalid-input", "source $DSR is " + dsr->SOURCE_ID + ", not " + kSourceId);
  SourceConfig cfg;
  if (readConfig(in.config, cfg)) return 1;

  size_t ok = 0;
  for (const plugin_input_frame_t* f : in.frames[0]) {
    flatbuffers::Verifier v(f->payload, f->payload_length);
    if (!R::HttpResponseBufferHasIdentifier(f->payload) || !R::VerifyHttpResponseBuffer(v)) {
      return fail("invalid-input", "response is not an HttpResponse (HRSP)");
    }
    const R::HttpResponse* response = R::GetHttpResponse(f->payload);
    // The probe this answers, from the CONTEXT probe_requests gave it.
    const auto* context = response->CONTEXT();
    flatbuffers::Verifier cv(context ? context->data() : nullptr, context ? context->size() : 0);
    if (!context || context->size() < 8 || !flatbuffers::BufferHasIdentifier(context->data(), DSRIdentifier(), true) ||
        !VerifySizePrefixedDSRBuffer(cv)) {
      return fail("invalid-input", "response CONTEXT is not the size-prefixed $DSR of a probe");
    }
    const DSR* target = GetSizePrefixedDSR(context->data());
    if (!target->SOURCE_ID() || target->SOURCE_ID()->str() != kSourceId || (target->SERVED_TYPES() && target->SERVED_TYPES()->size())) {
      return fail("invalid-input", "response answers a probe this source did not make");
    }
    const int64_t at = static_cast<int64_t>(response->RETRIEVED_MS());
    if (at > dsr->LAST_CHECKED_AT_MS) dsr->LAST_CHECKED_AT_MS = at;
    std::vector<Day> days;
    std::string why;
    if (!readUpstream(response, days, why)) {
      dsr->LAST_ERROR = why;
      dsr->LAST_ERROR_AT_MS = at;
      continue;
    }
    ++ok;
    const std::string lastModified = headerValue(response, "last-modified");
    const int64_t updatedMs = sdm::proxy::httpDateMs(lastModified);
    dsr->REVISION_KIND = dsrRevisionKind::LAST_MODIFIED;
    dsr->REVISION = lastModified;
    dsr->ETAG = headerValue(response, "etag");
    dsr->LAST_MODIFIED = lastModified;
    dsr->UPSTREAM_UPDATED_AT_MS = updatedMs;
    for (auto& type : dsr->SERVED_TYPES) {
      if (type && type->SCHEMA_CODE == "SPW") {
        type->HAS_UPSTREAM_RECORD_COUNT = true;
        type->UPSTREAM_RECORD_COUNT = days.size();
        type->UPSTREAM_UPDATED_AT_MS = updatedMs;
      }
    }
  }
  dsr->STATUS = ok == in.frames[0].size() ? dsrStatus::OK : ok == 0 ? dsrStatus::DOWN : dsrStatus::DEGRADED;
  return emitSource(*dsr);
}

// ---- plan_request -------------------------------------------------------------------------------------

int refuseRequest(const sdm::proxy::Refusal& refusal) {
  QRPT error;
  sdm::proxy::errorFrame(refusal, error);
  flatbuffers::FlatBufferBuilder b(512);
  b.Finish(QRP::Pack(b, &error, nullptr), QRPIdentifier());
  return pushTyped("refusal", "QRP.fbs", "$QRP", "QRP", b) < 0 ? fail("output", "could not emit the refusal") : 0;
}

// What this source can select on: the served types, and FILTERS on DATE (YYYY-MM-DD, compared as text).
bool servable(const QRPT& query, sdm::proxy::Refusal& refusal) {
  bool served = false;
  for (const ServedType& type : kServed) served = served || query.SCHEMA_NAME == type.code;
  if (!served) return sdm::proxy::refuse(refusal, 404, "not-found", "source " + std::string(kSourceId) + " serves no " + query.SCHEMA_NAME);
  if (query.LIMIT > kMaxRecords) {
    return sdm::proxy::refuse(refusal, 400, "invalid-query", "LIMIT is at most " + std::to_string(kMaxRecords));
  }
  for (const auto& filter : query.FILTERS) {
    if (filter->FIELD != "DATE" || filter->OP == qrpFilterOp::Contains) {
      return sdm::proxy::refuse(refusal, 400, "unsupported-filter",
                                "this source filters on DATE only (Eq, Ne, Lt, Lte, Gt, Gte, In), not " + filter->FIELD + ":" +
                                    sdm::proxy::filterOpName(filter->OP));
    }
  }
  return true;
}

int planRequest() {
  Inputs in;
  const char* const ports[2] = {"http", "query"};
  if (collect(ports, in)) return 1;
  if (in.frames[0].size() + in.frames[1].size() != 1) return fail("invalid-input", "exactly one frame on http or query");
  SourceConfig cfg;
  if (readConfig(in.config, cfg)) return 1;
  QRPT query;
  sdm::proxy::Refusal refusal;
  if (!in.frames[0].empty()) {
    const plugin_input_frame_t* f = in.frames[0][0];
    flatbuffers::Verifier v(f->payload, f->payload_length);
    if (!sdn::http::HttpRequestBufferHasIdentifier(f->payload) || !sdn::http::VerifyHttpRequestBuffer(v)) {
      return fail("invalid-input", "http is not an $HTQ HttpRequest");
    }
    if (!sdm::proxy::queryFromHttp(sdn::http::GetHttpRequest(f->payload), kSourceId, query, refusal)) {
      return refuseRequest(refusal);
    }
  } else {
    const plugin_input_frame_t* f = in.frames[1][0];
    flatbuffers::Verifier v(f->payload, f->payload_length);
    if (!QRPBufferHasIdentifier(f->payload) || !VerifyQRPBuffer(v)) return fail("invalid-input", "query is not a $QRP");
    std::unique_ptr<QRPT> given = UnPackQRP(f->payload);
    if (given->KIND != qrpKind::Request) return refuseRequest({400, "invalid-query", "query $QRP KIND must be Request"});
    query = std::move(*given);
    if (!sdm::proxy::validateRequest(query, refusal)) return refuseRequest(refusal);
  }
  if (!servable(query, refusal)) return refuseRequest(refusal);
  if (query.LIMIT == 0) query.LIMIT = kDefaultLimit;
  // The whole table is one upstream file; translate selects from it. A source with an index would emit one
  // request per record file here, all carrying the same CONTEXT.
  return emitRequest("upstream", upstreamRequest(cfg, sizePrefixed<QRP>(query, QRPIdentifier())));
}

// ---- translate ----------------------------------------------------------------------------------------

bool keep(const Day& day, const QRPT& query) {
  if (query.FROM_EPOCH_MS != 0 && day.epochMs < query.FROM_EPOCH_MS) return false;
  if (query.TO_EPOCH_MS != 0 && day.epochMs > query.TO_EPOCH_MS) return false;
  if (!query.CURSOR.empty() && day.date <= query.CURSOR) return false;
  for (const auto& filter : query.FILTERS) {
    const std::string& v = filter->VALUE;
    const std::string& d = day.date;
    bool pass = true;
    switch (filter->OP) {
      case qrpFilterOp::Eq: pass = d == v; break;
      case qrpFilterOp::Ne: pass = d != v; break;
      case qrpFilterOp::Lt: pass = d < v; break;
      case qrpFilterOp::Lte: pass = d <= v; break;
      case qrpFilterOp::Gt: pass = d > v; break;
      case qrpFilterOp::Gte: pass = d >= v; break;
      case qrpFilterOp::In: pass = ("," + v + ",").find("," + d + ",") != std::string::npos; break;
      default: pass = false; break;
    }
    if (!pass) return false;
  }
  return true;
}

int emitDecision(const QRPT& decision) {
  flatbuffers::FlatBufferBuilder b(512);
  b.Finish(QRP::Pack(b, &decision, nullptr), QRPIdentifier());
  return pushTyped("decision", "QRP.fbs", "$QRP", "QRP", b) < 0 ? fail("output", "could not emit the decision") : 0;
}

// The page: a $QRP header (KIND Page) and RECORD_COUNT size-prefixed $SPW in date order, after CURSOR, at
// most LIMIT; NEXT_CURSOR is the last date served when more remain. ETAG is weak, the SHA-256 of the records
// (sdm::proxy::pageEtag): AS_OF_MS and GENERATED_AT_MS are the upstream answer's RETRIEVED_MS and move with every
// fetch while the records do not. An upstream failure is a $QRP Error (HTTP 502) on "decision" and no page.
int translatePage() {
  Inputs in;
  const char* const ports[2] = {"response", nullptr};
  if (collect(ports, in)) return 1;
  if (in.frames[0].size() != 1) return fail("invalid-input", "exactly one frame on response (one upstream file)");
  SourceConfig cfg;
  if (readConfig(in.config, cfg)) return 1;
  const plugin_input_frame_t* f = in.frames[0][0];
  flatbuffers::Verifier v(f->payload, f->payload_length);
  if (!R::HttpResponseBufferHasIdentifier(f->payload) || !R::VerifyHttpResponseBuffer(v)) {
    return fail("invalid-input", "response is not an HttpResponse (HRSP)");
  }
  const R::HttpResponse* response = R::GetHttpResponse(f->payload);
  const auto* context = response->CONTEXT();
  flatbuffers::Verifier cv(context ? context->data() : nullptr, context ? context->size() : 0);
  if (!context || context->size() < 8 || !flatbuffers::BufferHasIdentifier(context->data(), QRPIdentifier(), true) ||
      !VerifySizePrefixedQRPBuffer(cv)) {
    return fail("invalid-input", "response CONTEXT is not the size-prefixed $QRP plan_request sent");
  }
  std::unique_ptr<QRPT> query = UnPackSizePrefixedQRP(context->data());

  std::vector<Day> days;
  std::string why;
  if (!readUpstream(response, days, why)) {
    QRPT error;
    sdm::proxy::errorFrame({502, "upstream-failed", why}, error);
    error.SCHEMA_NAME = query->SCHEMA_NAME;
    error.AS_OF_MS = static_cast<int64_t>(response->RETRIEVED_MS());
    return emitDecision(error);
  }
  const std::string sha256 = sdm::sha256_hex(response->BODY()->data(), response->BODY()->size());
  std::vector<uint8_t> records;
  uint32_t count = 0;
  std::string last;
  bool more = false;
  for (const Day& day : days) {
    if (!keep(day, *query)) continue;
    if (count == query->LIMIT) {
      more = true;
      break;
    }
    appendRecord<SPW>(records, spwOf(day, response, sha256), SPWIdentifier());
    last = day.date;
    ++count;
  }

  QRPT header;
  header.KIND = qrpKind::Page;
  header.SCHEMA_NAME = query->SCHEMA_NAME;
  header.FILE_IDENTIFIER = SPWIdentifier();
  header.FILTERS = std::move(query->FILTERS);
  header.FROM_EPOCH_MS = query->FROM_EPOCH_MS;
  header.TO_EPOCH_MS = query->TO_EPOCH_MS;
  header.LIMIT = query->LIMIT;
  header.CURSOR = query->CURSOR;
  header.NEXT_CURSOR = more ? last : "";
  header.RECORD_COUNT = count;
  header.SCANNED = days.size();
  header.AS_OF_MS = static_cast<int64_t>(response->RETRIEVED_MS());
  header.GENERATED_AT_MS = header.AS_OF_MS;
  header.ETAG = sdm::proxy::pageEtag(records.data(), records.size());
  std::vector<uint8_t> page;
  appendRecord<QRP>(page, header, QRPIdentifier());
  page.insert(page.end(), records.begin(), records.end());

  query->FILTERS = std::move(header.FILTERS);
  if (emitDecision(*query)) return 1;
  if (plugin_push_output_ex("page", "QRP.fbs", "$QRP", PLUGIN_PAYLOAD_WIRE_FORMAT_FLATBUFFER, "QRP", 0, 0, page.data(),
                            static_cast<uint32_t>(page.size())) < 0) {
    return fail("output", "could not emit the page");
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

extern "C" int describe() { return guard(describeSourceStage); }
extern "C" int probe_requests() { return guard(probeRequests); }
extern "C" int fold_probe() { return guard(foldProbe); }
extern "C" int plan_request() { return guard(planRequest); }
extern "C" int translate() { return guard(translatePage); }
