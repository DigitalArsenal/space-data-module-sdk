#include "fsw_internal.hpp"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace {

using namespace sdm_fsw_internal;

static constexpr double kInternalMaxRk4StepS = 10.0;
static constexpr double kRootElTolRad = 1.0e-10;
static constexpr double kRootTimeTolS = 1.0e-7;
static constexpr double kGoldenTimeTolS = 1.0e-5;
static constexpr double kGoldenRatio = 0.6180339887498948482; /* (sqrt(5)-1)/2 */

struct StationGeometry {
  uint32_t station_id;
  double r_ecef[3];
  double east[3];
  double north[3];
  double up[3];
  double min_el_rad;
};

struct StationTracker {
  bool in_pass;
  bool waiting_for_peak_hi;
  double prev_el;
  double aos_unix_s;
  double aos_az_rad;
  double coarse_max_el;
  sdm_fsw_state_t prev_sample_state;
  sdm_fsw_state_t peak_lo_state;
  double peak_hi_unix_s;
};

double wrap_two_pi(double a) noexcept {
  double r = std::fmod(a, kTwoPi);
  if (r < 0.0) {
    r += kTwoPi;
  }
  return r;
}

sdm_fsw_status_t init_station_geometry(
  const sdm_fsw_station_t& st,
  StationGeometry* out
) noexcept {
  const sdm_fsw_status_t rc =
    sdm_fsw_geodetic_to_ecef(st.lat_rad, st.lon_rad, st.alt_m, out->r_ecef);
  if (rc != SDM_FSW_OK) {
    return rc;
  }
  const double sin_lat = std::sin(st.lat_rad);
  const double cos_lat = std::cos(st.lat_rad);
  const double sin_lon = std::sin(st.lon_rad);
  const double cos_lon = std::cos(st.lon_rad);

  out->station_id = st.station_id;
  out->min_el_rad = st.min_elevation_rad;

  out->east[0] = -sin_lon;
  out->east[1] = cos_lon;
  out->east[2] = 0.0;

  out->north[0] = -sin_lat * cos_lon;
  out->north[1] = -sin_lat * sin_lon;
  out->north[2] = cos_lat;

  out->up[0] = cos_lat * cos_lon;
  out->up[1] = cos_lat * sin_lon;
  out->up[2] = sin_lat;
  return SDM_FSW_OK;
}

sdm_fsw_status_t eval_station_from_ecef(
  const StationGeometry& g,
  const double r_sat_ecef[3],
  double* out_el,
  double* out_az,
  double* out_range
) noexcept {
  const double dx = r_sat_ecef[0] - g.r_ecef[0];
  const double dy = r_sat_ecef[1] - g.r_ecef[1];
  const double dz = r_sat_ecef[2] - g.r_ecef[2];
  const double range = std::sqrt(dx * dx + dy * dy + dz * dz);
  if (!std::isfinite(range) || range < 1.0e-6) {
    return SDM_FSW_ERR_SINGULAR;
  }
  const double east = g.east[0] * dx + g.east[1] * dy + g.east[2] * dz;
  const double north = g.north[0] * dx + g.north[1] * dy + g.north[2] * dz;
  const double up = g.up[0] * dx + g.up[1] * dy + g.up[2] * dz;
  const double horiz = std::sqrt(east * east + north * north);

  *out_el = std::atan2(up, horiz);
  if (out_az != nullptr) {
    *out_az = wrap_two_pi(std::atan2(east, north));
  }
  if (out_range != nullptr) {
    *out_range = range;
  }
  return SDM_FSW_OK;
}

sdm_fsw_status_t propagate_short(
  const sdm_fsw_state_t& base,
  double tau_s,
  sdm_fsw_state_t* out
) noexcept {
  const double step = (std::fabs(tau_s) <= kInternalMaxRk4StepS && std::fabs(tau_s) > 0.0)
                        ? std::fabs(tau_s)
                        : kInternalMaxRk4StepS;
  return sdm_fsw_propagate_rk4(&base, tau_s, step, out);
}

sdm_fsw_status_t eval_station_at_tau(
  const StationGeometry& g,
  const sdm_fsw_state_t& base,
  double tau_s,
  sdm_fsw_state_t* out_state,
  double* out_el,
  double* out_az,
  double* out_range
) noexcept {
  sdm_fsw_state_t s;
  sdm_fsw_status_t rc = propagate_short(base, tau_s, &s);
  if (rc != SDM_FSW_OK) {
    return rc;
  }
  double r_ecef[3];
  rc = sdm_fsw_eci_to_ecef(s.epoch_unix_s, s.r_eci, nullptr, r_ecef, nullptr);
  if (rc != SDM_FSW_OK) {
    return rc;
  }
  rc = eval_station_from_ecef(g, r_ecef, out_el, out_az, out_range);
  if (rc != SDM_FSW_OK) {
    return rc;
  }
  if (out_state != nullptr) {
    *out_state = s;
  }
  return SDM_FSW_OK;
}

/*
 * Deterministic Brent-Dekker safeguarded root-finder for:
 *   f(tau) = elevation(base + tau) - g.min_el_rad = 0, tau in [0, span_s]
 * Guaranteed bracket shrinkage with bisection fallback; zero dynamic memory.
 */
sdm_fsw_status_t refine_elevation_crossing(
  const StationGeometry& g,
  const sdm_fsw_state_t& base,
  double span_s,
  double f_lo_init,
  double f_hi_init,
  sdm_fsw_state_t* out_state,
  double* out_az_rad
) noexcept {
  double a = 0.0;
  double b = span_s;
  double fa = f_lo_init;
  double fb = f_hi_init;

  /* Degenerate exact endpoint hits */
  if (std::fabs(fa) <= kRootElTolRad) {
    double el = 0.0;
    return eval_station_at_tau(g, base, a, out_state, &el, out_az_rad, nullptr);
  }
  if (std::fabs(fb) <= kRootElTolRad) {
    double el = 0.0;
    return eval_station_at_tau(g, base, b, out_state, &el, out_az_rad, nullptr);
  }

  /* Ensure b is the closer-to-zero endpoint, a is the contrapoint */
  if (std::fabs(fa) < std::fabs(fb)) {
    const double tmp_x = a; a = b; b = tmp_x;
    const double tmp_f = fa; fa = fb; fb = tmp_f;
  }

  double c = a;
  double fc = fa;
  double d = b - a;
  bool mflag = true;

  for (int iter = 0; iter < 64; ++iter) {
    if (std::fabs(fb) <= kRootElTolRad || std::fabs(b - a) <= kRootTimeTolS) {
      break;
    }

    double s = 0.0;
    if (fa != fc && fb != fc) {
      /* Inverse quadratic interpolation */
      s = (a * fb * fc) / ((fa - fb) * (fa - fc)) +
          (b * fa * fc) / ((fb - fa) * (fb - fc)) +
          (c * fa * fb) / ((fc - fa) * (fc - fb));
    } else {
      /* Secant step */
      s = b - fb * (b - a) / (fb - fa);
    }

    const double lo_bound = (3.0 * a + b) * 0.25;
    const bool cond1 = !((s > lo_bound && s < b) || (s < lo_bound && s > b));
    const bool cond2 = mflag && (std::fabs(s - b) >= 0.5 * std::fabs(b - c));
    const bool cond3 = !mflag && (std::fabs(s - b) >= 0.5 * std::fabs(c - d));
    const bool cond4 = mflag && (std::fabs(b - c) < kRootTimeTolS);
    const bool cond5 = !mflag && (std::fabs(c - d) < kRootTimeTolS);

    if (cond1 || cond2 || cond3 || cond4 || cond5 || !std::isfinite(s)) {
      s = 0.5 * (a + b);
      mflag = true;
    } else {
      mflag = false;
    }

    double el_s = 0.0;
    const sdm_fsw_status_t rc =
      eval_station_at_tau(g, base, s, nullptr, &el_s, nullptr, nullptr);
    if (rc != SDM_FSW_OK) {
      return rc;
    }
    const double fs = el_s - g.min_el_rad;

    d = c;
    c = b;
    fc = fb;

    if ((fa < 0.0 && fs > 0.0) || (fa > 0.0 && fs < 0.0)) {
      b = s;
      fb = fs;
    } else {
      a = s;
      fa = fs;
    }

    if (std::fabs(fa) < std::fabs(fb)) {
      const double tmp_x = a; a = b; b = tmp_x;
      const double tmp_f = fa; fa = fb; fb = tmp_f;
    }
  }

  double el_final = 0.0;
  return eval_station_at_tau(g, base, b, out_state, &el_final, out_az_rad, nullptr);
}

/*
 * Golden-section maximization of elevation(peak_lo_state + tau) over [0, span_s].
 */
sdm_fsw_status_t refine_tca_golden_section(
  const StationGeometry& g,
  const sdm_fsw_state_t& peak_lo_state,
  double span_s,
  double* out_tca_unix_s,
  double* out_max_el_rad,
  double* out_tca_az_rad,
  double* out_min_range_m
) noexcept {
  double a = 0.0;
  double b = span_s;
  if (b <= kGoldenTimeTolS) {
    double el = 0.0;
    double az = 0.0;
    double rng = 0.0;
    const double mid = 0.5 * b;
    const sdm_fsw_status_t rc =
      eval_station_at_tau(g, peak_lo_state, mid, nullptr, &el, &az, &rng);
    if (rc != SDM_FSW_OK) return rc;
    *out_tca_unix_s = peak_lo_state.epoch_unix_s + mid;
    *out_max_el_rad = el;
    *out_tca_az_rad = az;
    *out_min_range_m = rng;
    return SDM_FSW_OK;
  }

  double c = b - kGoldenRatio * (b - a);
  double d = a + kGoldenRatio * (b - a);
  double fc = 0.0;
  double fd = 0.0;

  sdm_fsw_status_t rc =
    eval_station_at_tau(g, peak_lo_state, c, nullptr, &fc, nullptr, nullptr);
  if (rc != SDM_FSW_OK) return rc;
  rc = eval_station_at_tau(g, peak_lo_state, d, nullptr, &fd, nullptr, nullptr);
  if (rc != SDM_FSW_OK) return rc;

  for (int iter = 0; iter < 64; ++iter) {
    if ((b - a) <= kGoldenTimeTolS) {
      break;
    }
    if (fc < fd) {
      a = c;
      c = d;
      fc = fd;
      d = a + kGoldenRatio * (b - a);
      rc = eval_station_at_tau(g, peak_lo_state, d, nullptr, &fd, nullptr, nullptr);
      if (rc != SDM_FSW_OK) return rc;
    } else {
      b = d;
      d = c;
      fd = fc;
      c = b - kGoldenRatio * (b - a);
      rc = eval_station_at_tau(g, peak_lo_state, c, nullptr, &fc, nullptr, nullptr);
      if (rc != SDM_FSW_OK) return rc;
    }
  }

  const double tau_best = 0.5 * (a + b);
  double el = 0.0;
  double az = 0.0;
  double rng = 0.0;
  rc = eval_station_at_tau(g, peak_lo_state, tau_best, nullptr, &el, &az, &rng);
  if (rc != SDM_FSW_OK) return rc;

  *out_tca_unix_s = peak_lo_state.epoch_unix_s + tau_best;
  *out_max_el_rad = el;
  *out_tca_az_rad = az;
  *out_min_range_m = rng;
  return SDM_FSW_OK;
}

void sort_passes_chronologically(sdm_fsw_pass_t* passes, size_t count) noexcept {
  for (size_t i = 1; i < count; ++i) {
    const sdm_fsw_pass_t key = passes[i];
    size_t j = i;
    while (j > 0) {
      const sdm_fsw_pass_t& prev = passes[j - 1];
      const bool greater =
        (prev.aos_unix_s > key.aos_unix_s) ||
        (prev.aos_unix_s == key.aos_unix_s && prev.station_index > key.station_index);
      if (!greater) {
        break;
      }
      passes[j] = prev;
      --j;
    }
    passes[j] = key;
  }
}

}  // namespace

extern "C" {

sdm_fsw_status_t sdm_fsw_predict_contacts(
  const sdm_fsw_state_t* initial_state,
  double horizon_s,
  double dt_s,
  const sdm_fsw_station_t* stations,
  size_t station_count,
  sdm_fsw_pass_t* out_passes,
  size_t max_passes,
  size_t* out_pass_count
) {
  if (!is_valid_state(initial_state) || stations == nullptr || out_passes == nullptr ||
      out_pass_count == nullptr) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (!std::isfinite(horizon_s) || horizon_s <= 0.0 ||
      !std::isfinite(dt_s) || dt_s <= 0.0 ||
      station_count == 0U || station_count > SDM_FSW_MAX_STATIONS ||
      max_passes == 0U) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  *out_pass_count = 0U;

  StationGeometry geom[SDM_FSW_MAX_STATIONS];
  StationTracker trackers[SDM_FSW_MAX_STATIONS];
  std::memset(trackers, 0, sizeof(trackers));

  for (size_t i = 0; i < station_count; ++i) {
    if (!is_valid_station(&stations[i])) {
      return SDM_FSW_ERR_INVALID_ARG;
    }
    const sdm_fsw_status_t rc = init_station_geometry(stations[i], &geom[i]);
    if (rc != SDM_FSW_OK) {
      return rc;
    }
  }

  /* Evaluate initial epoch elevations */
  sdm_fsw_state_t prev_state = *initial_state;
  double r_ecef[3];
  sdm_fsw_status_t rc =
    sdm_fsw_eci_to_ecef(prev_state.epoch_unix_s, prev_state.r_eci, nullptr, r_ecef, nullptr);
  if (rc != SDM_FSW_OK) {
    return rc;
  }

  for (size_t i = 0; i < station_count; ++i) {
    double el0 = 0.0;
    rc = eval_station_from_ecef(geom[i], r_ecef, &el0, nullptr, nullptr);
    if (rc != SDM_FSW_OK) {
      return rc;
    }
    trackers[i].in_pass = false;
    trackers[i].waiting_for_peak_hi = false;
    trackers[i].prev_el = el0;
    trackers[i].prev_sample_state = prev_state;
  }

  const double steps_d = std::ceil(horizon_s / dt_s);
  if (!std::isfinite(steps_d) || steps_d > 1.0e7) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  const uint64_t n_steps = static_cast<uint64_t>(steps_d);
  size_t pass_count = 0U;

  for (uint64_t k = 1U; k <= n_steps; ++k) {
    const double target_t =
      (k == n_steps) ? (initial_state->epoch_unix_s + horizon_s)
                     : (initial_state->epoch_unix_s + static_cast<double>(k) * dt_s);
    const double h = target_t - prev_state.epoch_unix_s;

    sdm_fsw_state_t curr_state;
    rc = propagate_short(prev_state, h, &curr_state);
    if (rc != SDM_FSW_OK) {
      return rc;
    }
    /* Pin exact epoch to eliminate floating-point accumulation across steps */
    curr_state.epoch_unix_s = target_t;

    rc = sdm_fsw_eci_to_ecef(curr_state.epoch_unix_s, curr_state.r_eci, nullptr, r_ecef, nullptr);
    if (rc != SDM_FSW_OK) {
      return rc;
    }

    for (size_t i = 0; i < station_count; ++i) {
      StationTracker& tr = trackers[i];
      const StationGeometry& g = geom[i];

      double curr_el = 0.0;
      rc = eval_station_from_ecef(g, r_ecef, &curr_el, nullptr, nullptr);
      if (rc != SDM_FSW_OK) {
        return rc;
      }

      const double prev_f = tr.prev_el - g.min_el_rad;
      const double curr_f = curr_el - g.min_el_rad;

      if (!tr.in_pass) {
        /* Upward crossing into visibility: prev_el < min_el && curr_el >= min_el */
        if (prev_f < 0.0 && curr_f >= 0.0) {
          sdm_fsw_state_t aos_state;
          double aos_az = 0.0;
          rc = refine_elevation_crossing(
            g, prev_state, h, prev_f, curr_f, &aos_state, &aos_az);
          if (rc != SDM_FSW_OK) {
            return rc;
          }
          tr.in_pass = true;
          tr.aos_unix_s = aos_state.epoch_unix_s;
          tr.aos_az_rad = aos_az;
          tr.coarse_max_el = curr_el;
          tr.peak_lo_state = aos_state;
          tr.peak_hi_unix_s = curr_state.epoch_unix_s;
          tr.waiting_for_peak_hi = true;
          tr.prev_sample_state = curr_state;
        }
      } else {
        /* Currently inside a tracked pass */
        if (curr_f < 0.0) {
          /* Downward crossing out of visibility -> refine LOS and TCA */
          sdm_fsw_state_t los_state;
          double los_az = 0.0;
          rc = refine_elevation_crossing(
            g, prev_state, h, prev_f, curr_f, &los_state, &los_az);
          if (rc != SDM_FSW_OK) {
            return rc;
          }
          if (tr.waiting_for_peak_hi) {
            tr.peak_hi_unix_s = los_state.epoch_unix_s;
            tr.waiting_for_peak_hi = false;
          }
          if (tr.peak_hi_unix_s > los_state.epoch_unix_s) {
            tr.peak_hi_unix_s = los_state.epoch_unix_s;
          }

          double tca_unix_s = 0.0;
          double max_el = 0.0;
          double tca_az = 0.0;
          double min_range = 0.0;
          const double peak_span = tr.peak_hi_unix_s - tr.peak_lo_state.epoch_unix_s;
          rc = refine_tca_golden_section(
            g, tr.peak_lo_state, (peak_span > 0.0) ? peak_span : 0.0,
            &tca_unix_s, &max_el, &tca_az, &min_range);
          if (rc != SDM_FSW_OK) {
            return rc;
          }

          if (pass_count >= max_passes) {
            sort_passes_chronologically(out_passes, pass_count);
            *out_pass_count = pass_count;
            return SDM_FSW_ERR_BUFFER_FULL;
          }

          sdm_fsw_pass_t& p = out_passes[pass_count++];
          std::memset(&p, 0, sizeof(p));
          p.station_id = g.station_id;
          p.station_index = static_cast<uint32_t>(i);
          p.aos_unix_s = tr.aos_unix_s;
          p.tca_unix_s = tca_unix_s;
          p.los_unix_s = los_state.epoch_unix_s;
          p.duration_s = p.los_unix_s - p.aos_unix_s;
          p.aos_az_rad = tr.aos_az_rad;
          p.los_az_rad = los_az;
          p.tca_az_rad = tca_az;
          p.max_elevation_rad = max_el;
          p.min_range_m = min_range;

          tr.in_pass = false;
          tr.waiting_for_peak_hi = false;
        } else {
          /* Still above mask: update TCA coarse bracket */
          if (tr.waiting_for_peak_hi) {
            tr.peak_hi_unix_s = curr_state.epoch_unix_s;
            tr.waiting_for_peak_hi = false;
          }
          if (curr_el > tr.coarse_max_el) {
            tr.coarse_max_el = curr_el;
            tr.peak_lo_state = tr.prev_sample_state;
            tr.peak_hi_unix_s = curr_state.epoch_unix_s;
            tr.waiting_for_peak_hi = true;
          }
          tr.prev_sample_state = curr_state;
        }
      }

      tr.prev_el = curr_el;
    }

    prev_state = curr_state;
  }

  sort_passes_chronologically(out_passes, pass_count);
  *out_pass_count = pass_count;
  return SDM_FSW_OK;
}

}  // extern "C"
