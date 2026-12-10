#ifndef SDM_FSW_INTERNAL_HPP
#define SDM_FSW_INTERNAL_HPP

#include "sdm_fsw.h"

#include <cmath>
#include <cstddef>
#include <cstdint>

namespace sdm_fsw_internal {

inline constexpr double kPi = 3.14159265358979323846;
inline constexpr double kTwoPi = 6.28318530717958647692;
inline constexpr double kHalfPi = 1.57079632679489661923;
inline constexpr double kDegToRad = kPi / 180.0;
inline constexpr double kWgs84E2 = SDM_FSW_WGS84_F * (2.0 - SDM_FSW_WGS84_F);
inline constexpr double kMinRadiusM = 6.0e6; /* Below ~378 km sub-surface guard */

inline bool is_finite(double x) noexcept {
  return std::isfinite(x);
}

inline bool is_finite3(const double v[3]) noexcept {
  return std::isfinite(v[0]) && std::isfinite(v[1]) && std::isfinite(v[2]);
}

inline bool is_valid_state(const sdm_fsw_state_t* s) noexcept {
  if (s == nullptr) {
    return false;
  }
  if (!std::isfinite(s->epoch_unix_s) || !std::isfinite(s->cd_area_over_mass)) {
    return false;
  }
  if (s->cd_area_over_mass < 0.0) {
    return false;
  }
  if (!is_finite3(s->r_eci) || !is_finite3(s->v_eci)) {
    return false;
  }
  const double r2 =
    s->r_eci[0] * s->r_eci[0] + s->r_eci[1] * s->r_eci[1] + s->r_eci[2] * s->r_eci[2];
  return r2 >= kMinRadiusM * kMinRadiusM;
}

inline bool is_valid_station(const sdm_fsw_station_t* st) noexcept {
  if (st == nullptr) {
    return false;
  }
  if (!std::isfinite(st->lat_rad) || !std::isfinite(st->lon_rad) ||
      !std::isfinite(st->alt_m) || !std::isfinite(st->min_elevation_rad)) {
    return false;
  }
  if (st->lat_rad < -kHalfPi || st->lat_rad > kHalfPi) {
    return false;
  }
  if (st->min_elevation_rad < -kHalfPi || st->min_elevation_rad >= kHalfPi) {
    return false;
  }
  return true;
}

/* Shared ECI J2000 dynamics (WGS-84/EGM96 2-body + J2 + J3 + J4 + exponential drag) */
sdm_fsw_status_t compute_acceleration(
  const double r[3],
  const double v[3],
  double cd_area_over_mass,
  double a_out[3]
) noexcept;

/* Analytical 6x6 dynamics Jacobian A = d[r_dot; v_dot] / d[r; v] (2-body + J2 + drag) */
sdm_fsw_status_t compute_dynamics_jacobian(
  const double r[3],
  const double v[3],
  double cd_area_over_mass,
  double A_6x6[36]
) noexcept;

/* Single fixed-step RK4 advance on state (r, v) */
sdm_fsw_status_t rk4_step_state(
  double r[3],
  double v[3],
  double cd_area_over_mass,
  double h
) noexcept;

/* Static Cholesky decomposition A = L * L^T (N <= 6, zero heap) */
template <size_t N>
inline bool cholesky_decompose(
  const double A[N * N],
  double L[N * N],
  double* out_min_diag = nullptr
) noexcept {
  double min_diag = 1.0e300;
  for (size_t i = 0; i < N * N; ++i) {
    L[i] = 0.0;
  }
  for (size_t i = 0; i < N; ++i) {
    for (size_t j = 0; j <= i; ++j) {
      double sum = A[i * N + j];
      for (size_t k = 0; k < j; ++k) {
        sum -= L[i * N + k] * L[j * N + k];
      }
      if (i == j) {
        if (!std::isfinite(sum) || sum <= 1.0e-30) {
          return false;
        }
        const double diag = std::sqrt(sum);
        L[i * N + j] = diag;
        if (diag < min_diag) {
          min_diag = diag;
        }
      } else {
        L[i * N + j] = sum / L[j * N + j];
      }
    }
  }
  if (out_min_diag != nullptr) {
    *out_min_diag = min_diag;
  }
  return true;
}

/* Forward substitution L * y = b (L is N x N lower triangular) */
template <size_t N>
inline void cholesky_forward_sub(
  const double L[N * N],
  const double b[N],
  double y[N]
) noexcept {
  for (size_t i = 0; i < N; ++i) {
    double sum = b[i];
    for (size_t k = 0; k < i; ++k) {
      sum -= L[i * N + k] * y[k];
    }
    y[i] = sum / L[i * N + i];
  }
}

/* Solve (L * L^T) * x = b given Cholesky factor L */
template <size_t N>
inline void cholesky_solve(
  const double L[N * N],
  const double b[N],
  double x[N]
) noexcept {
  double y[N];
  cholesky_forward_sub<N>(L, b, y);
  for (size_t idx = N; idx > 0; --idx) {
    const size_t i = idx - 1;
    double sum = y[i];
    for (size_t k = i + 1; k < N; ++k) {
      sum -= L[k * N + i] * x[k];
    }
    x[i] = sum / L[i * N + i];
  }
}

}  // namespace sdm_fsw_internal

#endif /* SDM_FSW_INTERNAL_HPP */
