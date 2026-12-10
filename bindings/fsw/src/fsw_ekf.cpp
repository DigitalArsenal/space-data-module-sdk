#include "fsw_internal.hpp"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace {

using namespace sdm_fsw_internal;

void mat6_mul(const double A[36], const double B[36], double C[36]) noexcept {
  for (size_t i = 0; i < 6; ++i) {
    for (size_t j = 0; j < 6; ++j) {
      double sum = 0.0;
      for (size_t k = 0; k < 6; ++k) {
        sum += A[i * 6 + k] * B[k * 6 + j];
      }
      C[i * 6 + j] = sum;
    }
  }
}

void mat6_mul_bt(const double A[36], const double B[36], double C[36]) noexcept {
  for (size_t i = 0; i < 6; ++i) {
    for (size_t j = 0; j < 6; ++j) {
      double sum = 0.0;
      for (size_t k = 0; k < 6; ++k) {
        sum += A[i * 6 + k] * B[j * 6 + k];
      }
      C[i * 6 + j] = sum;
    }
  }
}

void mat6_symmetrize(double P[36]) noexcept {
  for (size_t i = 0; i < 6; ++i) {
    for (size_t j = i + 1; j < 6; ++j) {
      const double avg = 0.5 * (P[i * 6 + j] + P[j * 6 + i]);
      P[i * 6 + j] = avg;
      P[j * 6 + i] = avg;
    }
  }
}

bool is_finite_mat6(const double M[36]) noexcept {
  for (size_t i = 0; i < 36; ++i) {
    if (!std::isfinite(M[i])) {
      return false;
    }
  }
  return true;
}

/* Coupled RK4 integration of state (r, v) and 6x6 State Transition Matrix Phi */
sdm_fsw_status_t rk4_step_state_and_stm(
  double r[3],
  double v[3],
  double cd_area_over_mass,
  double h,
  double Phi_out[36]
) noexcept {
  double I6[36];
  std::memset(I6, 0, sizeof(I6));
  for (size_t i = 0; i < 6; ++i) {
    I6[i * 6 + i] = 1.0;
  }

  /* Stage 1 at (r, v, Phi = I6) */
  double a1[3];
  double A1[36];
  sdm_fsw_status_t st = compute_acceleration(r, v, cd_area_over_mass, a1);
  if (st != SDM_FSW_OK) return st;
  st = compute_dynamics_jacobian(r, v, cd_area_over_mass, A1);
  if (st != SDM_FSW_OK) return st;
  /* k1_phi = A1 * I6 = A1 */

  const double half_h = 0.5 * h;
  double r2[3];
  double v2[3];
  for (size_t i = 0; i < 3; ++i) {
    r2[i] = r[i] + half_h * v[i];
    v2[i] = v[i] + half_h * a1[i];
  }
  double Phi2[36];
  for (size_t i = 0; i < 36; ++i) {
    Phi2[i] = I6[i] + half_h * A1[i];
  }

  /* Stage 2 */
  double a2[3];
  double A2[36];
  double k2_phi[36];
  st = compute_acceleration(r2, v2, cd_area_over_mass, a2);
  if (st != SDM_FSW_OK) return st;
  st = compute_dynamics_jacobian(r2, v2, cd_area_over_mass, A2);
  if (st != SDM_FSW_OK) return st;
  mat6_mul(A2, Phi2, k2_phi);

  double r3[3];
  double v3[3];
  for (size_t i = 0; i < 3; ++i) {
    r3[i] = r[i] + half_h * v2[i];
    v3[i] = v[i] + half_h * a2[i];
  }
  double Phi3[36];
  for (size_t i = 0; i < 36; ++i) {
    Phi3[i] = I6[i] + half_h * k2_phi[i];
  }

  /* Stage 3 */
  double a3[3];
  double A3[36];
  double k3_phi[36];
  st = compute_acceleration(r3, v3, cd_area_over_mass, a3);
  if (st != SDM_FSW_OK) return st;
  st = compute_dynamics_jacobian(r3, v3, cd_area_over_mass, A3);
  if (st != SDM_FSW_OK) return st;
  mat6_mul(A3, Phi3, k3_phi);

  double r4[3];
  double v4[3];
  for (size_t i = 0; i < 3; ++i) {
    r4[i] = r[i] + h * v3[i];
    v4[i] = v[i] + h * a3[i];
  }
  double Phi4[36];
  for (size_t i = 0; i < 36; ++i) {
    Phi4[i] = I6[i] + h * k3_phi[i];
  }

  /* Stage 4 */
  double a4[3];
  double A4[36];
  double k4_phi[36];
  st = compute_acceleration(r4, v4, cd_area_over_mass, a4);
  if (st != SDM_FSW_OK) return st;
  st = compute_dynamics_jacobian(r4, v4, cd_area_over_mass, A4);
  if (st != SDM_FSW_OK) return st;
  mat6_mul(A4, Phi4, k4_phi);

  const double h6 = h / 6.0;
  for (size_t i = 0; i < 3; ++i) {
    r[i] += h6 * (v[i] + 2.0 * v2[i] + 2.0 * v3[i] + v4[i]);
    v[i] += h6 * (a1[i] + 2.0 * a2[i] + 2.0 * a3[i] + a4[i]);
  }
  for (size_t i = 0; i < 36; ++i) {
    Phi_out[i] = I6[i] + h6 * (A1[i] + 2.0 * k2_phi[i] + 2.0 * k3_phi[i] + k4_phi[i]);
  }
  if (!is_finite3(r) || !is_finite3(v) || !is_finite_mat6(Phi_out)) {
    return SDM_FSW_ERR_NUMERICAL;
  }
  return SDM_FSW_OK;
}

/*
 * Generic zero-heap Joseph-form EKF measurement update for M-dimensional
 * measurement z with diagonal noise covariance R = diag(R_diag[0..M-1]).
 *
 * Uses static M x M Cholesky solver for NIS = y^T S^{-1} y and Kalman gain K.
 * Guarantees symmetry & positive-definiteness via:
 *   P+ = (I - K H) P- (I - K H)^T + K R K^T
 */
template <size_t M>
sdm_fsw_status_t ekf_joseph_update(
  sdm_fsw_ekf_t* ekf,
  const double H[M * 6],
  const double y[M],
  const double R_diag[M],
  double gate_chi2,
  double* out_nis
) noexcept {
  /* PHt = P * H^T  (6 x M) */
  double PHt[6 * M];
  for (size_t i = 0; i < 6; ++i) {
    for (size_t m = 0; m < M; ++m) {
      double sum = 0.0;
      for (size_t k = 0; k < 6; ++k) {
        sum += ekf->P[i * 6 + k] * H[m * 6 + k];
      }
      PHt[i * M + m] = sum;
    }
  }

  /* S = H * PHt + R  (M x M symmetric) */
  double S[M * M];
  for (size_t i = 0; i < M; ++i) {
    for (size_t j = 0; j < M; ++j) {
      double sum = 0.0;
      for (size_t k = 0; k < 6; ++k) {
        sum += H[i * 6 + k] * PHt[k * M + j];
      }
      if (i == j) {
        sum += R_diag[i];
      }
      S[i * M + j] = sum;
    }
  }
  /* Symmetrize S */
  for (size_t i = 0; i < M; ++i) {
    for (size_t j = i + 1; j < M; ++j) {
      const double avg = 0.5 * (S[i * M + j] + S[j * M + i]);
      S[i * M + j] = avg;
      S[j * M + i] = avg;
    }
  }

  /* Cholesky factor S = L * L^T */
  double L[M * M];
  if (!cholesky_decompose<M>(S, L)) {
    return SDM_FSW_ERR_SINGULAR;
  }

  /* NIS = y^T S^{-1} y = ||L^{-1} y||^2 */
  double w[M];
  cholesky_forward_sub<M>(L, y, w);
  double nis = 0.0;
  for (size_t i = 0; i < M; ++i) {
    nis += w[i] * w[i];
  }
  if (!std::isfinite(nis)) {
    return SDM_FSW_ERR_NUMERICAL;
  }

  ekf->last_nis = nis;
  if (out_nis != nullptr) {
    *out_nis = nis;
  }

  /* Chi-square Mahalanobis / NIS innovation gate */
  if (gate_chi2 > 0.0 && nis > gate_chi2) {
    ekf->gated_count += 1U;
    return SDM_FSW_ERR_GATED;
  }

  /* Kalman gain K = PHt * S^{-1} (6 x M). Since S is symmetric,
   * S * (row_i(K))^T = (row_i(PHt))^T for each state component i in 0..5. */
  double K[6 * M];
  for (size_t i = 0; i < 6; ++i) {
    double rhs[M];
    double sol[M];
    for (size_t m = 0; m < M; ++m) {
      rhs[m] = PHt[i * M + m];
    }
    cholesky_solve<M>(L, rhs, sol);
    for (size_t m = 0; m < M; ++m) {
      K[i * M + m] = sol[m];
    }
  }

  /* State update: x_new = x + K * y */
  sdm_fsw_state_t next_state = ekf->state;
  double dx[6];
  for (size_t i = 0; i < 6; ++i) {
    double sum = 0.0;
    for (size_t m = 0; m < M; ++m) {
      sum += K[i * M + m] * y[m];
    }
    dx[i] = sum;
  }
  next_state.r_eci[0] += dx[0];
  next_state.r_eci[1] += dx[1];
  next_state.r_eci[2] += dx[2];
  next_state.v_eci[0] += dx[3];
  next_state.v_eci[1] += dx[4];
  next_state.v_eci[2] += dx[5];
  if (!is_valid_state(&next_state)) {
    return SDM_FSW_ERR_NUMERICAL;
  }

  /* Joseph-form stabilized covariance update:
   *   M_mat = I_6 - K * H
   *   P_new = M_mat * P * M_mat^T + K * R * K^T */
  double M_mat[36];
  for (size_t i = 0; i < 6; ++i) {
    for (size_t j = 0; j < 6; ++j) {
      double sum = 0.0;
      for (size_t m = 0; m < M; ++m) {
        sum += K[i * M + m] * H[m * 6 + j];
      }
      M_mat[i * 6 + j] = ((i == j) ? 1.0 : 0.0) - sum;
    }
  }

  double MP[36];
  double P_new[36];
  mat6_mul(M_mat, ekf->P, MP);
  mat6_mul_bt(MP, M_mat, P_new);

  /* Add K * R * K^T (R is diagonal) */
  for (size_t i = 0; i < 6; ++i) {
    for (size_t j = 0; j < 6; ++j) {
      double sum = 0.0;
      for (size_t m = 0; m < M; ++m) {
        sum += K[i * M + m] * R_diag[m] * K[j * M + m];
      }
      P_new[i * 6 + j] += sum;
    }
  }
  mat6_symmetrize(P_new);
  if (!is_finite_mat6(P_new)) {
    return SDM_FSW_ERR_NUMERICAL;
  }

  ekf->state = next_state;
  std::memcpy(ekf->P, P_new, sizeof(P_new));
  ekf->update_count += 1U;
  return SDM_FSW_OK;
}

}  // namespace

extern "C" {

sdm_fsw_status_t sdm_fsw_ekf_init(
  sdm_fsw_ekf_t* ekf,
  const sdm_fsw_state_t* initial_state,
  double sigma_r0_m,
  double sigma_v0_mps,
  double q_accel_psd,
  double gate_chi2_6d,
  double gate_chi2_2d
) {
  if (ekf == nullptr || !is_valid_state(initial_state)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (!std::isfinite(sigma_r0_m) || sigma_r0_m <= 0.0 ||
      !std::isfinite(sigma_v0_mps) || sigma_v0_mps <= 0.0 ||
      !std::isfinite(q_accel_psd) || q_accel_psd < 0.0 ||
      !std::isfinite(gate_chi2_6d) || !std::isfinite(gate_chi2_2d)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  std::memset(ekf, 0, sizeof(*ekf));
  ekf->state = *initial_state;
  const double var_r = sigma_r0_m * sigma_r0_m;
  const double var_v = sigma_v0_mps * sigma_v0_mps;
  ekf->P[0 * 6 + 0] = var_r;
  ekf->P[1 * 6 + 1] = var_r;
  ekf->P[2 * 6 + 2] = var_r;
  ekf->P[3 * 6 + 3] = var_v;
  ekf->P[4 * 6 + 4] = var_v;
  ekf->P[5 * 6 + 5] = var_v;
  ekf->q_accel_psd = q_accel_psd;
  ekf->q_pos_psd = 0.0;
  ekf->gate_chi2_6d = gate_chi2_6d;
  ekf->gate_chi2_2d = gate_chi2_2d;
  return SDM_FSW_OK;
}

sdm_fsw_status_t sdm_fsw_ekf_predict(
  sdm_fsw_ekf_t* ekf,
  double dt_s,
  double max_step_s
) {
  if (ekf == nullptr || !is_valid_state(&ekf->state) || !is_finite_mat6(ekf->P)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (!std::isfinite(dt_s) || dt_s < 0.0 || !std::isfinite(max_step_s) ||
      max_step_s <= 0.0 || !std::isfinite(ekf->q_accel_psd) ||
      ekf->q_accel_psd < 0.0 || !std::isfinite(ekf->q_pos_psd) ||
      ekf->q_pos_psd < 0.0) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  if (dt_s == 0.0) {
    return SDM_FSW_OK;
  }

  const double steps_d = std::ceil(dt_s / max_step_s);
  if (!std::isfinite(steps_d) || steps_d > 1.0e8) {
    return SDM_FSW_ERR_INVALID_ARG;
  }
  const uint64_t n_steps = static_cast<uint64_t>(steps_d);
  const double h = dt_s / static_cast<double>(n_steps);

  sdm_fsw_state_t cur_state = ekf->state;
  double cur_P[36];
  std::memcpy(cur_P, ekf->P, sizeof(cur_P));

  const double h2 = h * h;
  const double h3 = h2 * h;
  const double q_rr = ekf->q_accel_psd * (h3 / 3.0) + ekf->q_pos_psd * h;
  const double q_rv = ekf->q_accel_psd * (0.5 * h2);
  const double q_vv = ekf->q_accel_psd * h;

  for (uint64_t k = 0; k < n_steps; ++k) {
    double Phi[36];
    const sdm_fsw_status_t st = rk4_step_state_and_stm(
      cur_state.r_eci, cur_state.v_eci, cur_state.cd_area_over_mass, h, Phi);
    if (st != SDM_FSW_OK) {
      return st;
    }

    double PhiP[36];
    double next_P[36];
    mat6_mul(Phi, cur_P, PhiP);
    mat6_mul_bt(PhiP, Phi, next_P);

    /* Add continuous white-noise acceleration SNC process noise Q_d */
    for (size_t i = 0; i < 3; ++i) {
      next_P[i * 6 + i] += q_rr;
      next_P[i * 6 + (3 + i)] += q_rv;
      next_P[(3 + i) * 6 + i] += q_rv;
      next_P[(3 + i) * 6 + (3 + i)] += q_vv;
    }
    mat6_symmetrize(next_P);
    if (!is_finite_mat6(next_P)) {
      return SDM_FSW_ERR_NUMERICAL;
    }
    std::memcpy(cur_P, next_P, sizeof(cur_P));
  }

  cur_state.epoch_unix_s = ekf->state.epoch_unix_s + dt_s;
  ekf->state = cur_state;
  std::memcpy(ekf->P, cur_P, sizeof(cur_P));
  return SDM_FSW_OK;
}

sdm_fsw_status_t sdm_fsw_ekf_update_gps_pvt(
  sdm_fsw_ekf_t* ekf,
  const double z_r_eci[3],
  const double z_v_eci[3],
  double sigma_r_m,
  double sigma_v_mps,
  double* out_nis
) {
  if (ekf == nullptr || z_r_eci == nullptr || z_v_eci == nullptr ||
      !is_valid_state(&ekf->state) || !is_finite_mat6(ekf->P) ||
      !is_finite3(z_r_eci) || !is_finite3(z_v_eci) ||
      !std::isfinite(sigma_r_m) || sigma_r_m <= 0.0 ||
      !std::isfinite(sigma_v_mps) || sigma_v_mps <= 0.0) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  double H[36];
  std::memset(H, 0, sizeof(H));
  for (size_t i = 0; i < 6; ++i) {
    H[i * 6 + i] = 1.0;
  }

  const double y[6] = {
    z_r_eci[0] - ekf->state.r_eci[0],
    z_r_eci[1] - ekf->state.r_eci[1],
    z_r_eci[2] - ekf->state.r_eci[2],
    z_v_eci[0] - ekf->state.v_eci[0],
    z_v_eci[1] - ekf->state.v_eci[1],
    z_v_eci[2] - ekf->state.v_eci[2]
  };
  const double var_r = sigma_r_m * sigma_r_m;
  const double var_v = sigma_v_mps * sigma_v_mps;
  const double R_diag[6] = {var_r, var_r, var_r, var_v, var_v, var_v};

  return ekf_joseph_update<6>(ekf, H, y, R_diag, ekf->gate_chi2_6d, out_nis);
}

sdm_fsw_status_t sdm_fsw_ekf_update_gps_pos(
  sdm_fsw_ekf_t* ekf,
  const double z_r_eci[3],
  double sigma_r_m,
  double* out_nis
) {
  if (ekf == nullptr || z_r_eci == nullptr ||
      !is_valid_state(&ekf->state) || !is_finite_mat6(ekf->P) ||
      !is_finite3(z_r_eci) || !std::isfinite(sigma_r_m) || sigma_r_m <= 0.0) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  double H[18];
  std::memset(H, 0, sizeof(H));
  H[0 * 6 + 0] = 1.0;
  H[1 * 6 + 1] = 1.0;
  H[2 * 6 + 2] = 1.0;

  const double y[3] = {
    z_r_eci[0] - ekf->state.r_eci[0],
    z_r_eci[1] - ekf->state.r_eci[1],
    z_r_eci[2] - ekf->state.r_eci[2]
  };
  const double var_r = sigma_r_m * sigma_r_m;
  const double R_diag[3] = {var_r, var_r, var_r};

  /* Reuse 6D gate if configured (or disable if <= 0) */
  return ekf_joseph_update<3>(ekf, H, y, R_diag, ekf->gate_chi2_6d, out_nis);
}

sdm_fsw_status_t sdm_fsw_ekf_update_range_rate(
  sdm_fsw_ekf_t* ekf,
  const sdm_fsw_station_t* station,
  double meas_range_m,
  double meas_range_rate_mps,
  double sigma_range_m,
  double sigma_range_rate_mps,
  double* out_nis
) {
  if (ekf == nullptr || !is_valid_station(station) ||
      !is_valid_state(&ekf->state) || !is_finite_mat6(ekf->P) ||
      !std::isfinite(meas_range_m) || meas_range_m <= 0.0 ||
      !std::isfinite(meas_range_rate_mps) ||
      !std::isfinite(sigma_range_m) || sigma_range_m <= 0.0 ||
      !std::isfinite(sigma_range_rate_mps) || sigma_range_rate_mps <= 0.0) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  double r_sta_ecef[3];
  sdm_fsw_status_t st = sdm_fsw_geodetic_to_ecef(
    station->lat_rad, station->lon_rad, station->alt_m, r_sta_ecef);
  if (st != SDM_FSW_OK) {
    return st;
  }

  double r_sta_eci[3];
  double v_sta_eci[3];
  const double zero_v[3] = {0.0, 0.0, 0.0};
  st = sdm_fsw_ecef_to_eci(
    ekf->state.epoch_unix_s, r_sta_ecef, zero_v, r_sta_eci, v_sta_eci);
  if (st != SDM_FSW_OK) {
    return st;
  }

  const double dr[3] = {
    ekf->state.r_eci[0] - r_sta_eci[0],
    ekf->state.r_eci[1] - r_sta_eci[1],
    ekf->state.r_eci[2] - r_sta_eci[2]
  };
  const double dv[3] = {
    ekf->state.v_eci[0] - v_sta_eci[0],
    ekf->state.v_eci[1] - v_sta_eci[1],
    ekf->state.v_eci[2] - v_sta_eci[2]
  };

  const double rho = std::sqrt(dr[0] * dr[0] + dr[1] * dr[1] + dr[2] * dr[2]);
  if (!std::isfinite(rho) || rho < 1.0) {
    return SDM_FSW_ERR_SINGULAR;
  }
  const double inv_rho = 1.0 / rho;
  const double u[3] = {dr[0] * inv_rho, dr[1] * inv_rho, dr[2] * inv_rho};
  const double rho_dot = u[0] * dv[0] + u[1] * dv[1] + u[2] * dv[2];

  /* Exact 2x6 analytical Jacobian H = d[rho; rho_dot] / d[r_eci; v_eci] */
  double H[12];
  H[0 * 6 + 0] = u[0];
  H[0 * 6 + 1] = u[1];
  H[0 * 6 + 2] = u[2];
  H[0 * 6 + 3] = 0.0;
  H[0 * 6 + 4] = 0.0;
  H[0 * 6 + 5] = 0.0;

  H[1 * 6 + 0] = (dv[0] - rho_dot * u[0]) * inv_rho;
  H[1 * 6 + 1] = (dv[1] - rho_dot * u[1]) * inv_rho;
  H[1 * 6 + 2] = (dv[2] - rho_dot * u[2]) * inv_rho;
  H[1 * 6 + 3] = u[0];
  H[1 * 6 + 4] = u[1];
  H[1 * 6 + 5] = u[2];

  const double y[2] = {
    meas_range_m - rho,
    meas_range_rate_mps - rho_dot
  };
  const double R_diag[2] = {
    sigma_range_m * sigma_range_m,
    sigma_range_rate_mps * sigma_range_rate_mps
  };

  return ekf_joseph_update<2>(ekf, H, y, R_diag, ekf->gate_chi2_2d, out_nis);
}

sdm_fsw_status_t sdm_fsw_ekf_is_covariance_spd(
  const sdm_fsw_ekf_t* ekf,
  double* out_min_chol_diag,
  double* out_max_asym
) {
  if (ekf == nullptr || !is_finite_mat6(ekf->P)) {
    return SDM_FSW_ERR_INVALID_ARG;
  }

  double max_asym = 0.0;
  for (size_t i = 0; i < 6; ++i) {
    for (size_t j = i + 1; j < 6; ++j) {
      const double d = std::fabs(ekf->P[i * 6 + j] - ekf->P[j * 6 + i]);
      if (d > max_asym) {
        max_asym = d;
      }
    }
  }
  if (out_max_asym != nullptr) {
    *out_max_asym = max_asym;
  }

  /* Verify 3x3 position sub-block and full 6x6 covariance via static Cholesky */
  double P3[9];
  for (size_t i = 0; i < 3; ++i) {
    for (size_t j = 0; j < 3; ++j) {
      P3[i * 3 + j] = ekf->P[i * 6 + j];
    }
  }
  double L3[9];
  if (!cholesky_decompose<3>(P3, L3)) {
    return SDM_FSW_ERR_SINGULAR;
  }

  double L6[36];
  double min_diag = 0.0;
  if (!cholesky_decompose<6>(ekf->P, L6, &min_diag)) {
    return SDM_FSW_ERR_SINGULAR;
  }
  if (out_min_chol_diag != nullptr) {
    *out_min_chol_diag = min_diag;
  }
  return SDM_FSW_OK;
}

}  // extern "C"
