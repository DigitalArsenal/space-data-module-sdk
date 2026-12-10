#include "fsw_internal.hpp"

#include <cmath>
#include <cstddef>
#include <cstdint>

namespace {

using namespace sdm_fsw_internal;

struct AtmoLayer {
  double h0_km;
  double rho0_kg_m3;
  double scale_h_km;
};

/* Vallado (4th Ed.) Table 8-4 piecewise exponential atmosphere (0 - 1000+ km) */
static constexpr AtmoLayer kAtmoLayers[] = {
  {0.0, 1.225, 7.249},
  {25.0, 3.899e-2, 6.349},
  {30.0, 1.774e-2, 6.682},
  {40.0, 3.972e-3, 7.554},
  {50.0, 1.057e-3, 8.382},
  {60.0, 3.206e-4, 7.714},
  {70.0, 8.770e-5, 6.549},
  {80.0, 1.905e-5, 5.799},
  {90.0, 3.396e-6, 5.382},
  {100.0, 5.297e-7, 5.877},
  {110.0, 9.661e-8, 7.263},
  {120.0, 2.438e-8, 9.473},
  {130.0, 8.484e-9, 12.636},
  {140.0, 3.845e-9, 16.149},
  {150.0, 2.070e-9, 22.523},
  {180.0, 5.464e-10, 29.740},
  {200.0, 2.789e-10, 37.105},
  {250.0, 7.248e-11, 45.546},
  {300.0, 2.418e-11, 53.628},
  {350.0, 9.518e-12, 53.298},
  {400.0, 3.725e-12, 58.515},
  {450.0, 1.585e-12, 60.828},
  {500.0, 6.967e-13, 63.822},
  {600.0, 1.454e-13, 71.835},
  {700.0, 3.614e-14, 88.667},
  {800.0, 1.170e-14, 124.64},
  {900.0, 5.245e-15, 181.05},
  {1000.0, 3.019e-15, 268.00},
};

static constexpr size_t kNumAtmoLayers = sizeof(kAtmoLayers) / sizeof(kAtmoLayers[0]);

/* Exact axisymmetric WGS-84 geodetic altitude from (x, y, z) in either ECI or ECEF */
void compute_geodetic_lat_alt(
  double x,
  double y,
  double z,
  double* out_lat_rad,
  double* out_alt_m
) noexcept {
  const double p = std::sqrt(x * x + y * y);
  if (p < 1.0e-9) {
    const double b = SDM_FSW_RE_EARTH * (1.0 - SDM_FSW_WGS84_F);
    *out_lat_rad = (z >= 0.0) ? kHalfPi : -kHalfPi;
    *out_alt_m = std::fabs(z) - b;
    return;
  }

  double lat = std::atan2(z, p * (1.0 - kWgs84E2));
  double N = SDM_FSW_RE_EARTH;
  for (int iter = 0; iter < 5; ++iter) {
    const double sin_lat = std::sin(lat);
    N = SDM_FSW_RE_EARTH / std::sqrt(1.0 - kWgs84E2 * sin_lat * sin_lat);
    lat = std::atan2(z + kWgs84E2 * N * sin_lat, p);
  }
  const double sin_lat = std::sin(lat);
  const double cos_lat = std::cos(lat);
  N = SDM_FSW_RE_EARTH / std::sqrt(1.0 - kWgs84E2 * sin_lat * sin_lat);

  double alt = 0.0;
  if (std::fabs(cos_lat) > 1.0e-8) {
    alt = p / cos_lat - N;
  } else {
    alt = std::fabs(z) / std::fabs(sin_lat) - N * (1.0 - kWgs84E2);
  }
  *out_lat_rad = lat;
  *out_alt_m = alt;
}

double wrap_two_pi(double angle_rad) noexcept {
  double a = std::fmod(angle_rad, kTwoPi);
  if (a < 0.0) {
    a += kTwoPi;
  }
  return a;
}

}  // namespace

namespace sdm_fsw_internal {

sdm_fsw_status_t compute_acceleration(
  const double r[3],
  const double v[3],
  double cd_area_over_mass,
  double a_out[3]
) noexcept {
  const double x = r[0];
  const double y = r[1];
  const double z = r[2];
  const double r2 = x * x + y * y + z * z;
  if (!std::isfinite(r2) || r2 < kMinRadiusM * kMinRadiusM) {
    return SDM_FSW_ERR_NUMERICAL;
  }

  const double r_mag = std::sqrt(r2);
  const double inv_r = 1.0 / r_mag;
  const double inv_r2 = inv_r * inv_r;
  const double inv_r3 = inv_r2 * inv_r;
  const double inv_r5 = inv_r3 * inv_r2;
  const double inv_r7 = inv_r5 * inv_r2;

  const double s = z * inv_r;
  const double s2 = s * s;
  const double s4 = s2 * s2;

  /* 1. Two-body WGS-84 central gravity */
  const double mu_r3 = -SDM_FSW_MU_EARTH * inv_r3;
  double ax = mu_r3 * x;
  double ay = mu_r3 * y;
  double az = mu_r3 * z;

  /* 2. EGM96 / WGS-84 J2 zonal harmonic */
  const double re2 = SDM_FSW_RE_EARTH * SDM_FSW_RE_EARTH;
  const double c2 = -1.5 * SDM_FSW_MU_EARTH * SDM_FSW_J2 * re2 * inv_r5;
  const double f2_xy = 1.0 - 5.0 * s2;
  const double f2_z = 3.0 - 5.0 * s2;
  ax += c2 * x * f2_xy;
  ay += c2 * y * f2_xy;
  az += c2 * z * f2_z;

  /* 3. EGM96 J3 zonal harmonic */
  const double re3 = re2 * SDM_FSW_RE_EARTH;
  const double c3_base = -0.5 * SDM_FSW_MU_EARTH * SDM_FSW_J3 * re3;
  const double c3_xy = 5.0 * c3_base * inv_r7 * z * (3.0 - 7.0 * s2);
  ax += c3_xy * x;
  ay += c3_xy * y;
  az += c3_base * inv_r5 * (30.0 * s2 - 35.0 * s4 - 3.0);

  /* 4. EGM96 J4 zonal harmonic */
  const double re4 = re2 * re2;
  const double c4_xy = (15.0 / 8.0) * SDM_FSW_MU_EARTH * SDM_FSW_J4 * re4 * inv_r7 *
                       (1.0 - 14.0 * s2 + 21.0 * s4);
  const double c4_z = (5.0 / 8.0) * SDM_FSW_MU_EARTH * SDM_FSW_J4 * re4 * inv_r7 *
                      (15.0 - 70.0 * s2 + 63.0 * s4);
  ax += c4_xy * x;
  ay += c4_xy * y;
  az += c4_z * z;

  /* 5. Piecewise exponential atmospheric drag with co-rotating atmosphere */
  if (cd_area_over_mass > 0.0) {
    double lat_rad = 0.0;
    double alt_m = 0.0;
    compute_geodetic_lat_alt(x, y, z, &lat_rad, &alt_m);
    const double rho = sdm_fsw_atmosphere_density(alt_m);
    if (rho > 0.0) {
      const double vrel_x = v[0] + SDM_FSW_OMEGA_EARTH * y;
      const double vrel_y = v[1] - SDM_FSW_OMEGA_EARTH * x;
      const double vrel_z = v[2];
      const double vrel_mag =
        std::sqrt(vrel_x * vrel_x + vrel_y * vrel_y + vrel_z * vrel_z);
      const double drag_coeff = -0.5 * rho * cd_area_over_mass * vrel_mag;
      ax += drag_coeff * vrel_x;
      ay += drag_coeff * vrel_y;
      az += drag_coeff * vrel_z;
    }
  }

  a_out[0] = ax;
  a_out[1] = ay;
  a_out[2] = az;
  if (!is_finite3(a_out)) {
    return SDM_FSW_ERR_NUMERICAL;
  }
  return SDM_FSW_OK;
}

sdm_fsw_status_t compute_dynamics_jacobian(
  const double r[3],
  const double v[3],
  double cd_area_over_mass,
  double A_6x6[36]
) noexcept {
  for (size_t i = 0; i < 36; ++i) {
    A_6x6[i] = 0.0;
  }
  /* Upper-right 3x3 block: dr_dot / dv = I_3 */
  A_6x6[0 * 6 + 3] = 1.0;
  A_6x6[1 * 6 + 4] = 1.0;
  A_6x6[2 * 6 + 5] = 1.0;

  const double x = r[0];
  const double y = r[1];
  const double z = r[2];
  const double r2 = x * x + y * y + z * z;
  if (!std::isfinite(r2) || r2 < kMinRadiusM * kMinRadiusM) {
    return SDM_FSW_ERR_NUMERICAL;
  }

  const double r_mag = std::sqrt(r2);
  const double inv_r2 = 1.0 / r2;
  const double inv_r3 = inv_r2 / r_mag;
  const double inv_r5 = inv_r3 * inv_r2;

  /* 1. Two-body gravity gradient: G0_ij = mu / r^5 * (3 r_i r_j - r^2 delta_ij) */
  const double mu_r5 = SDM_FSW_MU_EARTH * inv_r5;
  double G[3][3];
  G[0][0] = mu_r5 * (3.0 * x * x - r2);
  G[0][1] = mu_r5 * (3.0 * x * y);
  G[0][2] = mu_r5 * (3.0 * x * z);
  G[1][0] = G[0][1];
  G[1][1] = mu_r5 * (3.0 * y * y - r2);
  G[1][2] = mu_r5 * (3.0 * y * z);
  G[2][0] = G[0][2];
  G[2][1] = G[1][2];
  G[2][2] = mu_r5 * (3.0 * z * z - r2);

  /* 2. Analytical J2 gravity gradient (symmetric, trace-free) */
  const double re2 = SDM_FSW_RE_EARTH * SDM_FSW_RE_EARTH;
  const double c2 = -1.5 * SDM_FSW_MU_EARTH * SDM_FSW_J2 * re2 * inv_r5;
  const double x2_r2 = (x * x) * inv_r2;
  const double y2_r2 = (y * y) * inv_r2;
  const double z2_r2 = (z * z) * inv_r2;
  const double xy_r2 = (x * y) * inv_r2;
  const double xz_r2 = (x * z) * inv_r2;
  const double yz_r2 = (y * z) * inv_r2;

  G[0][0] += c2 * (1.0 - 5.0 * (x2_r2 + z2_r2) + 35.0 * x2_r2 * z2_r2);
  G[0][1] += c2 * xy_r2 * (-5.0 + 35.0 * z2_r2);
  G[0][2] += c2 * xz_r2 * (-15.0 + 35.0 * z2_r2);
  G[1][0] = G[0][1];
  G[1][1] += c2 * (1.0 - 5.0 * (y2_r2 + z2_r2) + 35.0 * y2_r2 * z2_r2);
  G[1][2] += c2 * yz_r2 * (-15.0 + 35.0 * z2_r2);
  G[2][0] = G[0][2];
  G[2][1] = G[1][2];
  G[2][2] += c2 * (3.0 - 30.0 * z2_r2 + 35.0 * z2_r2 * z2_r2);

  for (size_t i = 0; i < 3; ++i) {
    for (size_t j = 0; j < 3; ++j) {
      A_6x6[(3 + i) * 6 + j] = G[i][j];
    }
  }

  /* 3. Drag velocity partial da_drag / dv when atmospheric drag is active */
  if (cd_area_over_mass > 0.0) {
    double lat_rad = 0.0;
    double alt_m = 0.0;
    compute_geodetic_lat_alt(x, y, z, &lat_rad, &alt_m);
    const double rho = sdm_fsw_atmosphere_density(alt_m);
    if (rho > 0.0) {
      const double vr[3] = {
        v[0] + SDM_FSW_OMEGA_EARTH * y,
        v[1] - SDM_FSW_OMEGA_EARTH * x,
        v[2]
      };
      const double vr_mag = std::sqrt(vr[0] * vr[0] + vr[1] * vr[1] + vr[2] * vr[2]);
      if (vr_mag > 1.0e-6) {
        const double factor = -0.5 * rho * cd_area_over_mass;
        const double inv_vr = 1.0 / vr_mag;
        for (size_t i = 0; i < 3; ++i) {
          for (size_t j = 0; j < 3; ++j) {
            const double delta = (i == j) ? vr_mag : 0.0;
            A_6x6[(3 + i) * 6 + (3 + j)] = factor * (delta + vr[i] * vr[j] * inv_vr);
          }
        }
      }
    }
  }

  return SDM_FSW_OK;
}

sdm_fsw_status_t rk4_step_state(
  double r[3],
  double v[3],
  double cd_area_over_mass,
  double h
) noexcept {
  double a1[3];
  sdm_fsw_status_t st = compute_acceleration(r, v, cd_area_over_mass, a1);
  if (st != SDM_FSW_OK) {
    return st;
  }

  const double half_h = 0.5 * h;
  double r2[3];
  double v2[3];
  for (int i = 0; i < 3; ++i) {
    r2[i] = r[i] + half_h * v[i];
    v2[i] = v[i] + half_h * a1[i];
  }
  double a2[3];
  st = compute_acceleration(r2, v2, cd_area_over_mass, a2);
  if (st != SDM_FSW_OK) {
    return st;
  }

  double r3[3];
  double v3[3];
  for (int i = 0; i < 3; ++i) {
    r3[i] = r[i] + half_h * v2[i];
    v3[i] = v[i] + half_h * a2[i];
  }
  double a3[3];
  st = compute_acceleration(r3, v3, cd_area_over_mass, a3);
  if (st != SDM_FSW_OK) {
    return st;
  }

  double r4[3];
  double v4[3];
  for (int i = 0; i < 3; ++i) {
    r4[i] = r[i] + h * v3[i];
    v4[i] = v[i] + h * a3[i];
  }
  double a4[3];
  st = compute_acceleration(r4, v4, cd_area_over_mass, a4);
  if (st != SDM_FSW_OK) {
    return st;
  }

  const double h6 = h / 6.0;
  for (int i = 0; i < 3; ++i) {
    r[i] += h6 * (v[i] + 2.0 * v2[i] + 2.0 * v3[i] + v4[i]);
    v[i] += h6 * (a1[i] + 2.0 * a2[i] + 2.0 * a3[i] + a4[i]);
  }
  if (!is_finite3(r) || !is_finite3(v)) {
    return SDM_FSW_ERR_NUMERICAL;
  }
  return SDM_FSW_OK;
}

}  // namespace sdm_fsw_internal

extern "C" {

uint32_t sdm_fsw_abi_version(void) {
  return SDM_FSW_ABI_VERSION;
}

size_t sdm_fsw_sizeof_state(void) {
  return sizeof(sdm_fsw_state_t);
}

size_t sdm_fsw_sizeof_ekf(void) {
  return sizeof(sdm_fsw_ekf_t);
}

double sdm_fsw_gmst_rad(double epoch_unix_s) {
  /* IAU 1982 GMST (Vallado Eq. 3-47), keeping full precision relative to J2000.0 */
  const double d_ut1 = (epoch_unix_s - SDM_FSW_J2000_UNIX_S) / 86400.0;
  const double t_ut1 = d_ut1 / 36525.0;
  const double gmst_deg =
    280.46061837 +
    360.98564736629 * d_ut1 +
    0.000387933 * t_ut1 * t_ut1 -
    (t_ut1 * t_ut1 * t_ut1) / 38710000.0;
  return wrap_two_pi(gmst_deg * kDegToRad);
}

sdm_fsw_status_t sdm_fsw_eci_to_ecef(
  double epoch_unix_s,
  const double r_eci[3],
  const double v_eci[3],
  double r_ecef[3],
  double v_ecef[3]
) {
  if (!std::isfinite(epoch_unix_s) || r_eci == nullptr || r_ecef == nullptr) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if ((v_eci == nullptr) != (v_ecef == nullptr)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (!is_finite3(r_eci) || (v_eci != nullptr && !is_finite3(v_eci))) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  const double theta = sdm_fsw_gmst_rad(epoch_unix_s);
  const double c = std::cos(theta);
  const double s = std::sin(theta);

  const double rx = r_eci[0];
  const double ry = r_eci[1];
  const double rz = r_eci[2];

  const double ex = c * rx + s * ry;
  const double ey = -s * rx + c * ry;
  const double ez = rz;

  if (v_eci != nullptr) {
    const double vx = v_eci[0];
    const double vy = v_eci[1];
    const double vz = v_eci[2];
    const double vex = c * vx + s * vy + SDM_FSW_OMEGA_EARTH * ey;
    const double vey = -s * vx + c * vy - SDM_FSW_OMEGA_EARTH * ex;
    const double vez = vz;
    v_ecef[0] = vex;
    v_ecef[1] = vey;
    v_ecef[2] = vez;
  }

  r_ecef[0] = ex;
  r_ecef[1] = ey;
  r_ecef[2] = ez;
  return SDM_FSW_OK;
}

sdm_fsw_status_t sdm_fsw_ecef_to_eci(
  double epoch_unix_s,
  const double r_ecef[3],
  const double v_ecef[3],
  double r_eci[3],
  double v_eci[3]
) {
  if (!std::isfinite(epoch_unix_s) || r_ecef == nullptr || r_eci == nullptr) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if ((v_ecef == nullptr) != (v_eci == nullptr)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (!is_finite3(r_ecef) || (v_ecef != nullptr && !is_finite3(v_ecef))) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  const double theta = sdm_fsw_gmst_rad(epoch_unix_s);
  const double c = std::cos(theta);
  const double s = std::sin(theta);

  const double ex = r_ecef[0];
  const double ey = r_ecef[1];
  const double ez = r_ecef[2];

  const double rx = c * ex - s * ey;
  const double ry = s * ex + c * ey;
  const double rz = ez;

  if (v_ecef != nullptr) {
    const double vex = v_ecef[0] - SDM_FSW_OMEGA_EARTH * ey;
    const double vey = v_ecef[1] + SDM_FSW_OMEGA_EARTH * ex;
    const double vez = v_ecef[2];
    v_eci[0] = c * vex - s * vey;
    v_eci[1] = s * vex + c * vey;
    v_eci[2] = vez;
  }

  r_eci[0] = rx;
  r_eci[1] = ry;
  r_eci[2] = rz;
  return SDM_FSW_OK;
}

sdm_fsw_status_t sdm_fsw_geodetic_to_ecef(
  double lat_rad,
  double lon_rad,
  double alt_m,
  double r_ecef[3]
) {
  if (r_ecef == nullptr || !std::isfinite(lat_rad) || !std::isfinite(lon_rad) ||
      !std::isfinite(alt_m)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (lat_rad < -kHalfPi || lat_rad > kHalfPi) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  const double sin_lat = std::sin(lat_rad);
  const double cos_lat = std::cos(lat_rad);
  const double sin_lon = std::sin(lon_rad);
  const double cos_lon = std::cos(lon_rad);

  const double N = SDM_FSW_RE_EARTH / std::sqrt(1.0 - kWgs84E2 * sin_lat * sin_lat);
  r_ecef[0] = (N + alt_m) * cos_lat * cos_lon;
  r_ecef[1] = (N + alt_m) * cos_lat * sin_lon;
  r_ecef[2] = (N * (1.0 - kWgs84E2) + alt_m) * sin_lat;
  return SDM_FSW_OK;
}

sdm_fsw_status_t sdm_fsw_ecef_to_geodetic(
  const double r_ecef[3],
  double* out_lat_rad,
  double* out_lon_rad,
  double* out_alt_m
) {
  if (r_ecef == nullptr || out_lat_rad == nullptr || out_lon_rad == nullptr ||
      out_alt_m == nullptr || !is_finite3(r_ecef)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  double lat = 0.0;
  double alt = 0.0;
  compute_geodetic_lat_alt(r_ecef[0], r_ecef[1], r_ecef[2], &lat, &alt);
  *out_lat_rad = lat;
  *out_lon_rad = std::atan2(r_ecef[1], r_ecef[0]);
  *out_alt_m = alt;
  return SDM_FSW_OK;
}

sdm_fsw_status_t sdm_fsw_topocentric_az_el_range(
  const sdm_fsw_station_t* station,
  const double r_sat_ecef[3],
  const double v_sat_ecef[3],
  sdm_fsw_topocentric_t* out_topo
) {
  if (!is_valid_station(station) || r_sat_ecef == nullptr || out_topo == nullptr ||
      !is_finite3(r_sat_ecef)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (v_sat_ecef != nullptr && !is_finite3(v_sat_ecef)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  double r_sta[3];
  const sdm_fsw_status_t geo_st =
    sdm_fsw_geodetic_to_ecef(station->lat_rad, station->lon_rad, station->alt_m, r_sta);
  if (geo_st != SDM_FSW_OK) {
    return geo_st;
  }

  const double dx = r_sat_ecef[0] - r_sta[0];
  const double dy = r_sat_ecef[1] - r_sta[1];
  const double dz = r_sat_ecef[2] - r_sta[2];
  const double range = std::sqrt(dx * dx + dy * dy + dz * dz);
  if (range < 1.0e-6) {
    return SDM_FSW_ERR_SINGULAR;
  }

  const double sin_lat = std::sin(station->lat_rad);
  const double cos_lat = std::cos(station->lat_rad);
  const double sin_lon = std::sin(station->lon_rad);
  const double cos_lon = std::cos(station->lon_rad);

  /* Local East-North-Up (ENU) projection */
  const double east = -sin_lon * dx + cos_lon * dy;
  const double north = -sin_lat * cos_lon * dx - sin_lat * sin_lon * dy + cos_lat * dz;
  const double up = cos_lat * cos_lon * dx + cos_lat * sin_lon * dy + sin_lat * dz;

  const double horiz = std::sqrt(east * east + north * north);
  out_topo->range_m = range;
  out_topo->elevation_rad = std::atan2(up, horiz);
  out_topo->azimuth_rad = wrap_two_pi(std::atan2(east, north));
  if (v_sat_ecef != nullptr) {
    out_topo->range_rate_mps =
      (dx * v_sat_ecef[0] + dy * v_sat_ecef[1] + dz * v_sat_ecef[2]) / range;
  } else {
    out_topo->range_rate_mps = 0.0;
  }
  return SDM_FSW_OK;
}

double sdm_fsw_atmosphere_density(double altitude_m) {
  if (!std::isfinite(altitude_m)) {
    return 0.0;
  }
  const double alt_km = altitude_m * 1.0e-3;
  if (alt_km >= 1500.0) {
    return 0.0;
  }
  const double clamped_km = (alt_km < 0.0) ? 0.0 : alt_km;

  size_t idx = 0;
  for (size_t i = kNumAtmoLayers; i > 0; --i) {
    if (clamped_km >= kAtmoLayers[i - 1].h0_km) {
      idx = i - 1;
      break;
    }
  }
  const AtmoLayer& layer = kAtmoLayers[idx];
  return layer.rho0_kg_m3 * std::exp(-(clamped_km - layer.h0_km) / layer.scale_h_km);
}

double sdm_fsw_specific_energy(const sdm_fsw_state_t* state) {
  if (!is_valid_state(state)) {
    return 0.0;
  }
  const double x = state->r_eci[0];
  const double y = state->r_eci[1];
  const double z = state->r_eci[2];
  const double r2 = x * x + y * y + z * z;
  const double r = std::sqrt(r2);
  const double inv_r = 1.0 / r;
  const double s = z * inv_r;
  const double s2 = s * s;

  const double re_r = SDM_FSW_RE_EARTH * inv_r;
  const double re_r2 = re_r * re_r;
  const double re_r3 = re_r2 * re_r;
  const double re_r4 = re_r2 * re_r2;

  const double p2 = 0.5 * (3.0 * s2 - 1.0);
  const double p3 = 0.5 * s * (5.0 * s2 - 3.0);
  const double p4 = 0.125 * (35.0 * s2 * s2 - 30.0 * s2 + 3.0);

  const double U = (SDM_FSW_MU_EARTH * inv_r) *
                   (1.0 - SDM_FSW_J2 * re_r2 * p2 - SDM_FSW_J3 * re_r3 * p3 -
                    SDM_FSW_J4 * re_r4 * p4);

  const double v2 = state->v_eci[0] * state->v_eci[0] +
                    state->v_eci[1] * state->v_eci[1] +
                    state->v_eci[2] * state->v_eci[2];
  return 0.5 * v2 - U;
}

sdm_fsw_status_t sdm_fsw_propagate_rk4(
  const sdm_fsw_state_t* initial_state,
  double duration_s,
  double step_s,
  sdm_fsw_state_t* out_state
) {
  if (!is_valid_state(initial_state) || out_state == nullptr ||
      !std::isfinite(duration_s) || !std::isfinite(step_s) || step_s <= 0.0) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  sdm_fsw_state_t cur = *initial_state;
  const double abs_dur = std::fabs(duration_s);
  if (abs_dur == 0.0) {
    *out_state = cur;
    return SDM_FSW_OK;
  }

  const double steps_d = std::ceil(abs_dur / step_s);
  if (!std::isfinite(steps_d) || steps_d > 1.0e9) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  const uint64_t n_steps = static_cast<uint64_t>(steps_d);
  const double h = duration_s / static_cast<double>(n_steps);

  for (uint64_t k = 0; k < n_steps; ++k) {
    const sdm_fsw_status_t st =
      rk4_step_state(cur.r_eci, cur.v_eci, cur.cd_area_over_mass, h);
    if (st != SDM_FSW_OK) {
      return st;
    }
  }
  cur.epoch_unix_s = initial_state->epoch_unix_s + duration_s;
  *out_state = cur;
  return SDM_FSW_OK;
}

}  // extern "C"
