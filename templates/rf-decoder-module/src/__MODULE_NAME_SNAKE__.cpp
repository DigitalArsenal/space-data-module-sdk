// __MODULE_NAME__: an SDN RF & protocol decoder module, scaffolded from
// space-data-module-sdk's rf-decoder-module template.
//
// Two pure, deterministic, zero-capability WASM methods:
//   measure_rf_observation  SigMF $IQC capture (+ optional ModuleConfig)
//                             -> canonical $RFO carrier, one-way Doppler FREQUENCY_SHIFT (MHz),
//                                and first-order RANGE_RATE (km/s) via exact SI c = 299792.458 km/s.
//   decode_transfer_frame   Raw CCSDS 132.0-B-2 transfer frame in $TMF.DATA (+ optional ModuleConfig)
//                             -> decoded $TMF (6-byte primary header, data field, optional 4-byte OCF,
//                                optional CRC-16-CCITT FECF) + canonical CCSDS XTCE 1.2 descriptor ($XTC).
//
// Zero ambient I/O capabilities, no exceptions (-fno-exceptions), no JSON on any port.
// One dist/isomorphic/module.wasm runs identically in the browser and on WasmEdge ground nodes.
#include "ModuleConfig_generated.h"
#include "space_data_module_invoke.h"
#include "space_data_module_sha256.hpp"
#include "IQC_generated.h"  // build.mjs replaces these includes with the SDS header of this module's pin.
#include "RFO_generated.h"
#include "TMF_generated.h"
#include "XTC_generated.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

namespace R = sdn::runtime;

namespace {

constexpr const char* kProducer = "__PLUGIN_ID__@0.1.0";
// Exact SI speed of light (BIPM 1983): 299,792,458 m/s = 299,792.458 km/s.
constexpr double kSpeedOfLightKmPerSec = 299792.458;
constexpr uint32_t kMaxConfigBytes = 64 * 1024;
constexpr size_t kCcsdsPrimaryHeaderBytes = 6;
constexpr size_t kCcsdsOcfBytes = 4;
constexpr size_t kCcsdsFecfBytes = 2;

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

// ---- inputs & typed ModuleConfig ---------------------------------------------------------------

struct Inputs {
  const plugin_input_frame_t* data = nullptr;
  const R::ModuleConfig* config = nullptr;
};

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

struct ConfigKey {
  const char* key;
  R::configValueKind kind;
  std::string* text = nullptr;
  double* number = nullptr;
  bool* flag = nullptr;
  bool* present = nullptr;
  double lo = 0, hi = 0;
  bool whole = false;
};

ConfigKey stringKey(const char* key, std::string& out, bool* present = nullptr) {
  ConfigKey k{key, R::configValueKind_String};
  k.text = &out;
  k.present = present;
  return k;
}

ConfigKey numberKey(const char* key, double& out, double lo, double hi, bool whole, bool* present = nullptr) {
  ConfigKey k{key, R::configValueKind_Number};
  k.number = &out;
  k.present = present;
  k.lo = lo;
  k.hi = hi;
  k.whole = whole;
  return k;
}

ConfigKey boolKey(const char* key, bool& out, bool* present = nullptr) {
  ConfigKey k{key, R::configValueKind_Bool};
  k.flag = &out;
  k.present = present;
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
    if (k.present) *k.present = true;
  }
  return 0;
}

bool containsIgnoreCase(const std::string& haystack, const char* needle) {
  const size_t needleLen = std::strlen(needle);
  if (needleLen == 0 || haystack.size() < needleLen) return false;
  for (size_t i = 0; i + needleLen <= haystack.size(); ++i) {
    bool match = true;
    for (size_t j = 0; j < needleLen; ++j) {
      char a = haystack[i + j];
      char b = needle[j];
      if (a >= 'A' && a <= 'Z') a = static_cast<char>(a - 'A' + 'a');
      if (b >= 'A' && b <= 'Z') b = static_cast<char>(b - 'A' + 'a');
      if (a != b) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

// ---- measure_rf_observation ($IQC -> $RFO) -----------------------------------------------------

int measureRfObservation() {
  Inputs in;
  if (collect("capture", in)) return 1;
  flatbuffers::Verifier v(in.data->payload, in.data->payload_length);
  if (!IQCBufferHasIdentifier(in.data->payload) || !VerifyIQCBuffer(v)) {
    return fail("invalid-input", "capture is not an IQC ($IQC)");
  }

  double nominalFreqHzConfig = 0.0;
  bool hasNominalConfig = false;
  std::string sensorIdConfig;
  bool hasSensorIdConfig = false;
  double snrDbConfig = 0.0;
  bool hasSnrConfig = false;
  bool requireLicense = false;

  const ConfigKey keys[] = {
      numberKey("nominal_frequency_hz", nominalFreqHzConfig, 1.0, 3.0e11, false, &hasNominalConfig),
      stringKey("sensor_id", sensorIdConfig, &hasSensorIdConfig),
      numberKey("snr_db", snrDbConfig, -100.0, 200.0, false, &hasSnrConfig),
      boolKey("require_license", requireLicense),
  };
  if (readConfig(in.config, keys)) return 1;

  const IQC* iqc = GetIQC(in.data->payload);
  if (!iqc->DATATYPE() || iqc->DATATYPE()->size() == 0) {
    return fail("invalid-capture", "$IQC.DATATYPE is required");
  }
  const std::string license = iqc->LICENSE() ? iqc->LICENSE()->str() : "";
  if (requireLicense && license.empty()) {
    return fail("missing-license", "$IQC.LICENSE is empty (unknown terms) and config.require_license is true");
  }

  double segmentCenterHz = iqc->CENTER_FREQ_HZ();
  std::string obTime = iqc->CAPTURE_START() ? iqc->CAPTURE_START()->str() : "";
  if (iqc->SEGMENTS() && iqc->SEGMENTS()->size() > 0) {
    const IQCSegment* seg0 = iqc->SEGMENTS()->Get(0);
    if (seg0) {
      if (seg0->CENTER_FREQ_HZ() > 0.0) segmentCenterHz = seg0->CENTER_FREQ_HZ();
      if (seg0->DATETIME() && seg0->DATETIME()->size() > 0) obTime = seg0->DATETIME()->str();
    }
  }

  // Determine measured received carrier frequency & occupied band in Hz from SigMF annotations
  // (or top-level edges / segment center when unannotated).
  double startHz = 0.0;
  double endHz = 0.0;
  double measuredHz = 0.0;
  double bandwidthHz = 0.0;
  std::string descriptor = iqc->TITLE() ? iqc->TITLE()->str() : "";

  if (iqc->ANNOTATIONS() && iqc->ANNOTATIONS()->size() > 0) {
    for (const IQCAnnotation* ann : *iqc->ANNOTATIONS()) {
      if (!ann) continue;
      const double lo = ann->FREQ_LOWER_EDGE_HZ();
      const double hi = ann->FREQ_UPPER_EDGE_HZ();
      if (std::isfinite(lo) && std::isfinite(hi) && lo > 0.0 && hi >= lo) {
        startHz = lo;
        endHz = hi;
        measuredHz = 0.5 * (lo + hi);
        bandwidthHz = hi - lo;
        if (ann->LABEL() && ann->LABEL()->size() > 0) descriptor = ann->LABEL()->str();
        break;
      }
    }
  }
  if (measuredHz <= 0.0 && iqc->FREQ_LOWER_EDGE_HZ() > 0.0 &&
      iqc->FREQ_UPPER_EDGE_HZ() >= iqc->FREQ_LOWER_EDGE_HZ()) {
    startHz = iqc->FREQ_LOWER_EDGE_HZ();
    endHz = iqc->FREQ_UPPER_EDGE_HZ();
    measuredHz = 0.5 * (startHz + endHz);
    bandwidthHz = endHz - startHz;
  }
  if (measuredHz <= 0.0) {
    measuredHz = segmentCenterHz;
    bandwidthHz = iqc->SAMPLE_RATE_HZ() > 0.0 ? iqc->SAMPLE_RATE_HZ() : 0.0;
    startHz = measuredHz - 0.5 * bandwidthHz;
    endHz = measuredHz + 0.5 * bandwidthHz;
  }

  const double nominalHz =
      hasNominalConfig ? nominalFreqHzConfig : (segmentCenterHz > 0.0 ? segmentCenterHz : measuredHz);
  if (!std::isfinite(measuredHz) || measuredHz <= 0.0 || !std::isfinite(nominalHz) || nominalHz <= 0.0) {
    return fail("invalid-capture", "measured and nominal carrier frequencies must be positive finite values (Hz)");
  }

  // Explicit Hz -> MHz conversion per $IQC (Hz) and $RFO (MHz) contracts.
  const double frequencyMhz = measuredHz * 1.0e-6;
  const double nominalFrequencyMhz = nominalHz * 1.0e-6;
  const double startFrequencyMhz = startHz * 1.0e-6;
  const double endFrequencyMhz = endHz * 1.0e-6;
  const double bandwidthMhz = bandwidthHz * 1.0e-6;
  const double frequencyShiftMhz = frequencyMhz - nominalFrequencyMhz;
  // First-order one-way Doppler relation per RFO/main.fbs:
  //   RANGE_RATE = -c * FREQUENCY_SHIFT / NOMINAL_FREQUENCY  (km/s; positive = opening/receding).
  const double rangeRateKmPerSec = -kSpeedOfLightKmPerSec * frequencyShiftMhz / nominalFrequencyMhz;

  const std::string digest = sdm::sha256_hex(in.data->payload, in.data->payload_length);
  const std::string signalName = iqc->SIGNAL_NAME() ? iqc->SIGNAL_NAME()->str() : "";

  RFOT rfo;
  rfo.ID = "rfo-" + digest.substr(0, 16);
  rfo.OB_TIME = obTime;
  if (hasSensorIdConfig && !sensorIdConfig.empty()) {
    rfo.ID_SENSOR = sensorIdConfig;
  } else if (iqc->SOURCE_NAME() && iqc->SOURCE_NAME()->size() > 0) {
    rfo.ID_SENSOR = iqc->SOURCE_NAME()->str();
  } else if (iqc->CAPTURE_ID() && iqc->CAPTURE_ID()->size() > 0) {
    rfo.ID_SENSOR = iqc->CAPTURE_ID()->str();
  }
  if (iqc->CAPTURE_ID() && iqc->CAPTURE_ID()->size() > 0) {
    rfo.ORIG_SENSOR_ID = iqc->CAPTURE_ID()->str();
  }
  rfo.OBS_TYPE = containsIgnoreCase(signalName, "beacon") ? rfObsType::BEACON : rfObsType::TELEMETRY;
  rfo.SAT_NO = iqc->NORAD_CAT_ID();
  if (iqc->OBJECT_ID()) rfo.ORIG_OBJECT_ID = iqc->OBJECT_ID()->str();
  rfo.UCT = (iqc->NORAD_CAT_ID() == 0);
  rfo.DETECTION_STATUS = rfDetectionStatus::DETECTED;
  rfo.RANGE_RATE = rangeRateKmPerSec;
  rfo.FREQUENCY = frequencyMhz;
  rfo.NOMINAL_FREQUENCY = nominalFrequencyMhz;
  rfo.START_FREQUENCY = startFrequencyMhz;
  rfo.END_FREQUENCY = endFrequencyMhz;
  rfo.FREQUENCY_SHIFT = frequencyShiftMhz;
  rfo.BANDWIDTH = bandwidthMhz;
  if (hasSnrConfig) rfo.SNR = snrDbConfig;
  rfo.INCOMING = true;
  rfo.CARRIER_STANDARD = signalName;
  if (iqc->MODULATION()) rfo.MODULATION = iqc->MODULATION()->str();
  rfo.DESCRIPTOR = descriptor;
  if (iqc->SOURCE_URL()) rfo.URL = iqc->SOURCE_URL()->str();

  if (iqc->GEOLOCATION()) {
    rfo.SENLAT = iqc->GEOLOCATION()->LATITUDE_DEG();
    rfo.SENLON = iqc->GEOLOCATION()->LONGITUDE_DEG();
    // Explicit meters ($IQC) -> kilometers ($RFO) conversion.
    rfo.SENALT = iqc->GEOLOCATION()->ALTITUDE_M() * 1.0e-3;
  }
  if (iqc->HARDWARE() && iqc->HARDWARE()->ANTENNA()) {
    rfo.ANTENNA_NAME = iqc->HARDWARE()->ANTENNA()->str();
  }
  if (iqc->PAYLOADS()) {
    for (const IQCPayloadRef* ref : *iqc->PAYLOADS()) {
      if (ref && ref->ROLE() == iqcPayloadRole::DATA && ref->URL() && ref->URL()->size() > 0) {
        rfo.RAW_FILE_URI = ref->URL()->str();
        break;
      }
    }
  }
  if (rfo.RAW_FILE_URI.empty() && iqc->SOURCE_URL()) {
    rfo.RAW_FILE_URI = iqc->SOURCE_URL()->str();
  }
  if (iqc->LABELS()) {
    for (const flatbuffers::String* tag : *iqc->LABELS()) {
      if (tag && tag->size() > 0) rfo.TAGS.push_back(tag->str());
    }
  }
  if (!license.empty()) {
    rfo.TAGS.push_back("license:" + license);
  }

  flatbuffers::FlatBufferBuilder b(1024);
  FinishRFOBuffer(b, RFO::Pack(b, &rfo, nullptr));
  if (pushTyped("observation", "RFO.fbs", "$RFO", "RFO", b) < 0) {
    return fail("output", "could not emit $RFO observation");
  }
  return 0;
}

// ---- decode_transfer_frame ($TMF -> $TMF + $XTC) -----------------------------------------------

// CCSDS 132.0-B-2 Annex B Frame Error Control Field: CRC-16-CCITT
// Polynomial x^16 + x^12 + x^5 + 1 (0x1021), initial value 0xFFFF, non-reflected, no final XOR.
uint16_t ccsdsCrc16Ccitt(const uint8_t* data, size_t length) {
  uint16_t crc = 0xFFFFu;
  for (size_t i = 0; i < length; ++i) {
    crc ^= static_cast<uint16_t>(data[i]) << 8;
    for (int bit = 0; bit < 8; ++bit) {
      crc = (crc & 0x8000u) != 0 ? static_cast<uint16_t>((crc << 1) ^ 0x1021u)
                                 : static_cast<uint16_t>(crc << 1);
    }
  }
  return crc;
}

int decodeTransferFrame() {
  Inputs in;
  if (collect("frame", in)) return 1;
  flatbuffers::Verifier v(in.data->payload, in.data->payload_length);
  if (!TMFBufferHasIdentifier(in.data->payload) || !VerifyTMFBuffer(v)) {
    return fail("invalid-input", "frame is not a TMF ($TMF)");
  }

  bool hasFecf = true;
  bool verifyFecf = true;
  double expectedScidVal = 0.0;
  bool hasExpectedScid = false;
  const ConfigKey keys[] = {
      boolKey("has_fecf", hasFecf),
      boolKey("verify_fecf", verifyFecf),
      numberKey("expected_scid", expectedScidVal, 0.0, 1023.0, true, &hasExpectedScid),
  };
  if (readConfig(in.config, keys)) return 1;

  const TMF* inputTmf = GetTMF(in.data->payload);
  if (!inputTmf->DATA() || inputTmf->DATA()->size() < kCcsdsPrimaryHeaderBytes) {
    return fail("invalid-frame", "CCSDS 132.0-B-2 transfer frame requires at least 6 octets");
  }
  const uint8_t* raw = inputTmf->DATA()->data();
  const size_t rawLen = inputTmf->DATA()->size();

  // CCSDS 132.0-B-2 Section 4.1.2: 6-octet Transfer Frame Primary Header (big-endian, MSB = bit 0).
  const uint8_t version = static_cast<uint8_t>((raw[0] >> 6) & 0x03u);
  if (version != 0u) {
    return fail("unsupported-tmf-version",
                "CCSDS 132.0-B-2 requires Transfer Frame Version Number 0, got " + std::to_string(version));
  }
  const uint16_t scid = static_cast<uint16_t>(((raw[0] & 0x3Fu) << 4) | ((raw[1] >> 4) & 0x0Fu));
  const uint8_t vcid = static_cast<uint8_t>((raw[1] >> 1) & 0x07u);
  const bool ocfFlag = (raw[1] & 0x01u) != 0;
  const uint8_t mcFrameCount = raw[2];
  const uint8_t vcFrameCount = raw[3];
  const bool secHdrFlag = (raw[4] & 0x80u) != 0;
  const bool synchFlag = (raw[4] & 0x40u) != 0;
  const bool pktOrderFlag = (raw[4] & 0x20u) != 0;
  const uint8_t segLenId = static_cast<uint8_t>((raw[4] >> 3) & 0x03u);
  const uint16_t firstHdrPtr = static_cast<uint16_t>(((raw[4] & 0x07u) << 8) | raw[5]);

  if (hasExpectedScid && scid != static_cast<uint16_t>(expectedScidVal)) {
    return fail("scid-mismatch", "expected SCID " + std::to_string(static_cast<uint16_t>(expectedScidVal)) +
                                     ", got " + std::to_string(scid));
  }

  const size_t trailerBytes = (ocfFlag ? kCcsdsOcfBytes : 0) + (hasFecf ? kCcsdsFecfBytes : 0);
  if (rawLen < kCcsdsPrimaryHeaderBytes + trailerBytes) {
    return fail("invalid-frame", "CCSDS 132.0-B-2 transfer frame truncated before OCF/FECF trailer");
  }

  uint16_t fecf = 0;
  if (hasFecf) {
    fecf = static_cast<uint16_t>((static_cast<uint16_t>(raw[rawLen - 2]) << 8) | raw[rawLen - 1]);
    if (verifyFecf) {
      const uint16_t computed = ccsdsCrc16Ccitt(raw, rawLen - kCcsdsFecfBytes);
      if (computed != fecf) {
        char msg[96];
        std::snprintf(msg, sizeof msg, "CCSDS CRC-16-CCITT FECF mismatch: expected 0x%04X, got 0x%04X", computed, fecf);
        return fail("fecf-mismatch", msg);
      }
    }
  }

  const size_t ocfOffset = rawLen - trailerBytes;
  const size_t dataEnd = ocfOffset;

  TMFT decoded;
  decoded.VERSION = version;
  decoded.SPACECRAFT_ID = scid;
  decoded.VIRTUAL_CHANNEL_ID = vcid;
  decoded.OCF_FLAG = ocfFlag;
  decoded.MASTER_FRAME_COUNT = mcFrameCount;
  decoded.VIRTUAL_FRAME_COUNT = vcFrameCount;
  decoded.SEC_HDR_FLAG = secHdrFlag;
  decoded.SYNCH_FLAG = synchFlag;
  decoded.PACKET_ORDER_FLAG = pktOrderFlag;
  decoded.SEGMENT_LENGTH_ID = segLenId;
  decoded.FIRST_HDR_POINTER = firstHdrPtr;
  decoded.DATA.assign(raw + kCcsdsPrimaryHeaderBytes, raw + dataEnd);
  if (ocfFlag) {
    decoded.OCF.assign(raw + ocfOffset, raw + ocfOffset + kCcsdsOcfBytes);
  }
  decoded.FECF = fecf;

  XTCT xtc;
  xtc.NAME = "ccsds-tm-scid-" + std::to_string(scid) + "-vcid-" + std::to_string(vcid);
  xtc.SHORT_DESCRIPTION = "CCSDS 132.0-B-2 Telemetry Transfer Frame";
  xtc.LONG_DESCRIPTION =
      "Fixed-length CCSDS 132.0-B-2 TM Transfer Frame stream decoded by __PLUGIN_ID__ with zero ambient I/O.";
  xtc.OPERATIONAL_STATUS = "operational";
  xtc.HEADER = std::make_unique<XTCHeaderT>();
  xtc.HEADER->VERSION = "1.0.0";
  xtc.HEADER->VALIDATION_STATUS = hasFecf && verifyFecf ? "verified-crc16-ccitt" : "unverified-fecf";
  xtc.HEADER->AUTHOR = kProducer;
  xtc.HEADER->NOTES = {
      "standard=CCSDS-132.0-B-2",
      "scid=" + std::to_string(scid),
      "vcid=" + std::to_string(vcid),
      "ocf=" + std::string(ocfFlag ? "present" : "absent"),
  };
  xtc.TELEMETRY_META_DATA = std::make_unique<TelemetryMetaDataT>();
  xtc.TELEMETRY_META_DATA->STREAM_SET = std::make_unique<StreamSetT>();
  auto stream = std::make_unique<FixedFrameStreamT>();
  stream->NAME = "CCSDS_132_0_B_2_TM_FRAME";
  stream->SHORT_DESCRIPTION = "CCSDS 132.0-B-2 TM Transfer Frame (CCSDS 131.0-B-4 ASM 1ACFFC1D)";
  stream->FRAME_SIZE_IN_BITS = static_cast<uint32_t>(rawLen * 8u);
  stream->SYNC_PATTERN = "1ACFFC1D";
  xtc.TELEMETRY_META_DATA->STREAM_SET->FIXED_FRAME_STREAMS.push_back(std::move(stream));

  flatbuffers::FlatBufferBuilder tb(512);
  FinishTMFBuffer(tb, TMF::Pack(tb, &decoded, nullptr));

  flatbuffers::FlatBufferBuilder xb(1024);
  FinishXTCBuffer(xb, XTC::Pack(xb, &xtc, nullptr));

  if (pushTyped("frame", "TMF.fbs", "$TMF", "TMF", tb) < 0 ||
      pushTyped("protocol", "XTC.fbs", "$XTC", "XTC", xb) < 0) {
    return fail("output", "could not emit decoded $TMF / $XTC outputs");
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

extern "C" int measure_rf_observation() { return guard(measureRfObservation); }
extern "C" int decode_transfer_frame() { return guard(decodeTransferFrame); }
