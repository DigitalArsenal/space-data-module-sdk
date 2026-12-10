#ifndef SDM_FSW_H
#define SDM_FSW_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* =========================================================================
 * Space Data Module SDK — Onboard Flight-Software (FSW) Static-Memory C99 API
 *
 * Zero-heap, deterministic, fixed-capacity flight-software primitives:
 *   - RK4 ECI J2000 orbit propagation (WGS-84/EGM96 J2, J3, J4 + exponential drag)
 *   - GMST / ECI <-> ECEF <-> WGS-84 geodetic <-> topocentric Az/El/Range
 *   - 6-state onboard EKF (analytical J2 STM, Joseph-form covariance update,
 *     static Cholesky solver, chi-square NIS gating, GPS PVT + range/range-rate)
 *   - Onboard ground-station contact prediction (bisection/Brent AOS/LOS +
 *     golden-section TCA refinement)
 *
 * All state structures are caller-supplied on the stack or in static .bss.
 * ========================================================================= */

#define SDM_FSW_VERSION_MAJOR 0U
#define SDM_FSW_VERSION_MINOR 15U
#define SDM_FSW_VERSION_PATCH 1U
#define SDM_FSW_ABI_VERSION 1U

/* Fixed compile-time capacities (zero dynamic allocation) */
#define SDM_FSW_MAX_STATIONS 32U
#define SDM_FSW_MAX_PASSES 256U
#define SDM_FSW_STATE_DIM 6U

/* Authoritative WGS-84 / EGM96 / IERS physical constants */
#define SDM_FSW_MU_EARTH 3.986004418e14
#define SDM_FSW_RE_EARTH 6378137.0
#define SDM_FSW_WGS84_F (1.0 / 298.257223563)
#define SDM_FSW_OMEGA_EARTH 7.292115146706979e-5
#define SDM_FSW_J2 1.0826266835531513e-3
#define SDM_FSW_J3 (-2.5326564853322355e-6)
#define SDM_FSW_J4 (-1.619621591367e-6)
#define SDM_FSW_J2000_UNIX_S 946728000.0

typedef enum sdm_fsw_status {
  SDM_FSW_OK = 0,
  SDM_FSW_ERR_INVALID_ARG = 1,
  SDM_FSW_ERR_SINGULAR = 2,
  SDM_FSW_ERR_BUFFER_FULL = 3,
  SDM_FSW_ERR_GATED = 4,
  SDM_FSW_ERR_NUMERICAL = 5
} sdm_fsw_status_t;

typedef struct sdm_fsw_state {
  double epoch_unix_s;      /* UTC/UT1 Unix epoch [s] (J2000.0 = 946728000.0) */
  double r_eci[3];          /* ECI J2000 position [m] */
  double v_eci[3];          /* ECI J2000 velocity [m/s] */
  double cd_area_over_mass; /* Ballistic drag term C_d * A / m [m^2/kg]; 0 disables drag */
} sdm_fsw_state_t;

typedef struct sdm_fsw_ekf {
  sdm_fsw_state_t state;    /* Estimated spacecraft state in ECI J2000 */
  double P[36];             /* 6x6 row-major symmetric state covariance */
  double q_accel_psd;       /* Continuous white-noise acceleration PSD [(m/s^2)^2/Hz] */
  double q_pos_psd;         /* Optional continuous position noise floor [m^2/s] */
  double gate_chi2_6d;      /* Chi-square NIS gate for 6D GPS PVT (<= 0 disables gating) */
  double gate_chi2_2d;      /* Chi-square NIS gate for 2D range/range-rate (<= 0 disables) */
  uint64_t update_count;    /* Accepted measurement updates */
  uint64_t gated_count;     /* Rejected measurements via NIS gate */
  double last_nis;          /* Most recent computed Normalized Innovation Squared */
} sdm_fsw_ekf_t;

typedef struct sdm_fsw_station {
  uint32_t station_id;      /* Caller-defined station identifier */
  double lat_rad;           /* WGS-84 geodetic latitude [-pi/2, pi/2] [rad] */
  double lon_rad;           /* WGS-84 geodetic longitude [-pi, pi] [rad] */
  double alt_m;             /* Altitude above WGS-84 ellipsoid [m] */
  double min_elevation_rad; /* Minimum elevation mask [rad] */
} sdm_fsw_station_t;

typedef struct sdm_fsw_pass {
  uint32_t station_id;      /* Station identifier copied from sdm_fsw_station_t */
  uint32_t station_index;   /* Index into input stations[] array */
  double aos_unix_s;        /* Acquisition of signal epoch [s] */
  double tca_unix_s;        /* Time of closest approach / max elevation epoch [s] */
  double los_unix_s;        /* Loss of signal epoch [s] */
  double duration_s;        /* Pass duration (los_unix_s - aos_unix_s) [s] */
  double aos_az_rad;        /* Topocentric azimuth at AOS [0, 2*pi) [rad] */
  double los_az_rad;        /* Topocentric azimuth at LOS [0, 2*pi) [rad] */
  double tca_az_rad;        /* Topocentric azimuth at TCA [0, 2*pi) [rad] */
  double max_elevation_rad; /* Maximum elevation at TCA [rad] */
  double min_range_m;       /* Slant range at TCA [m] */
} sdm_fsw_pass_t;

typedef struct sdm_fsw_topocentric {
  double azimuth_rad;       /* Azimuth clockwise from local North [0, 2*pi) [rad] */
  double elevation_rad;     /* Elevation above local ENU horizon [-pi/2, pi/2] [rad] */
  double range_m;           /* Slant range [m] */
  double range_rate_mps;    /* Slant range rate [m/s] (0 if velocity not supplied) */
} sdm_fsw_topocentric_t;

/* -------------------------------------------------------------------------
 * Library ABI & Footprint Introspection
 * ------------------------------------------------------------------------- */

uint32_t sdm_fsw_abi_version(void);
size_t sdm_fsw_sizeof_state(void);
size_t sdm_fsw_sizeof_ekf(void);

/* -------------------------------------------------------------------------
 * Coordinate Frames, Atmosphere & RK4 Orbit Propagator
 * ------------------------------------------------------------------------- */

double sdm_fsw_gmst_rad(double epoch_unix_s);

sdm_fsw_status_t sdm_fsw_eci_to_ecef(
  double epoch_unix_s,
  const double r_eci[3],
  const double v_eci[3],
  double r_ecef[3],
  double v_ecef[3]
);

sdm_fsw_status_t sdm_fsw_ecef_to_eci(
  double epoch_unix_s,
  const double r_ecef[3],
  const double v_ecef[3],
  double r_eci[3],
  double v_eci[3]
);

sdm_fsw_status_t sdm_fsw_geodetic_to_ecef(
  double lat_rad,
  double lon_rad,
  double alt_m,
  double r_ecef[3]
);

sdm_fsw_status_t sdm_fsw_ecef_to_geodetic(
  const double r_ecef[3],
  double* out_lat_rad,
  double* out_lon_rad,
  double* out_alt_m
);

sdm_fsw_status_t sdm_fsw_topocentric_az_el_range(
  const sdm_fsw_station_t* station,
  const double r_sat_ecef[3],
  const double v_sat_ecef[3],
  sdm_fsw_topocentric_t* out_topo
);

double sdm_fsw_atmosphere_density(double altitude_m);

double sdm_fsw_specific_energy(const sdm_fsw_state_t* state);

sdm_fsw_status_t sdm_fsw_propagate_rk4(
  const sdm_fsw_state_t* initial_state,
  double duration_s,
  double step_s,
  sdm_fsw_state_t* out_state
);

/* -------------------------------------------------------------------------
 * Onboard 6-State Extended Kalman Filter (GPS PVT + Range/Range-Rate)
 * ------------------------------------------------------------------------- */

sdm_fsw_status_t sdm_fsw_ekf_init(
  sdm_fsw_ekf_t* ekf,
  const sdm_fsw_state_t* initial_state,
  double sigma_r0_m,
  double sigma_v0_mps,
  double q_accel_psd,
  double gate_chi2_6d,
  double gate_chi2_2d
);

sdm_fsw_status_t sdm_fsw_ekf_predict(
  sdm_fsw_ekf_t* ekf,
  double dt_s,
  double max_step_s
);

sdm_fsw_status_t sdm_fsw_ekf_update_gps_pvt(
  sdm_fsw_ekf_t* ekf,
  const double z_r_eci[3],
  const double z_v_eci[3],
  double sigma_r_m,
  double sigma_v_mps,
  double* out_nis
);

sdm_fsw_status_t sdm_fsw_ekf_update_gps_pos(
  sdm_fsw_ekf_t* ekf,
  const double z_r_eci[3],
  double sigma_r_m,
  double* out_nis
);

sdm_fsw_status_t sdm_fsw_ekf_update_range_rate(
  sdm_fsw_ekf_t* ekf,
  const sdm_fsw_station_t* station,
  double meas_range_m,
  double meas_range_rate_mps,
  double sigma_range_m,
  double sigma_range_rate_mps,
  double* out_nis
);

sdm_fsw_status_t sdm_fsw_ekf_is_covariance_spd(
  const sdm_fsw_ekf_t* ekf,
  double* out_min_chol_diag,
  double* out_max_asym
);

/* -------------------------------------------------------------------------
 * Onboard Ground-Station Contact Prediction
 *
 * Outputs complete AOS -> TCA -> LOS passes within [t0, t0 + horizon_s],
 * sorted chronologically by aos_unix_s. Zero dynamic memory allocation.
 * ------------------------------------------------------------------------- */

sdm_fsw_status_t sdm_fsw_predict_contacts(
  const sdm_fsw_state_t* initial_state,
  double horizon_s,
  double dt_s,
  const sdm_fsw_station_t* stations,
  size_t station_count,
  sdm_fsw_pass_t* out_passes,
  size_t max_passes,
  size_t* out_pass_count
);

#ifdef __cplusplus
}
#endif

#endif /* SDM_FSW_H */
