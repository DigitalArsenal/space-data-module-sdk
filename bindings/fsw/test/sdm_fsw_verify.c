#include "sdm_fsw.h"

#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(SDM_FSW_POISON_HEAP) && defined(__APPLE__)
#include <malloc/malloc.h>
#endif

/* =========================================================================
 * Dynamic Heap Poisoning (Zero-Heap Runtime Enforcement)
 *
 * While g_heap_poison_armed == 1, any call to malloc/calloc/realloc/free
 * from libsdm_fsw.a or the benchmark drivers increments g_heap_alloc_calls
 * and aborts immediately.
 * ========================================================================= */

static volatile int g_heap_poison_armed = 0;
static volatile unsigned long long g_heap_alloc_calls = 0ULL;

#if defined(SDM_FSW_POISON_HEAP)
#if defined(__APPLE__)
void* malloc(size_t size) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  return malloc_zone_malloc(malloc_default_zone(), size);
}

void* calloc(size_t count, size_t size) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  return malloc_zone_calloc(malloc_default_zone(), count, size);
}

void* realloc(void* ptr, size_t size) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  return malloc_zone_realloc(malloc_default_zone(), ptr, size);
}

void free(void* ptr) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  if (ptr != NULL) {
    malloc_zone_free(malloc_default_zone(), ptr);
  }
}
#elif defined(__linux__)
extern void* __real_malloc(size_t size);
extern void* __real_calloc(size_t count, size_t size);
extern void* __real_realloc(void* ptr, size_t size);
extern void __real_free(void* ptr);

void* __wrap_malloc(size_t size) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  return __real_malloc(size);
}

void* __wrap_calloc(size_t count, size_t size) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  return __real_calloc(count, size);
}

void* __wrap_realloc(void* ptr, size_t size) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  return __real_realloc(ptr, size);
}

void __wrap_free(void* ptr) {
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
  __real_free(ptr);
}
#else
void* malloc(size_t size) {
  (void)size;
  g_heap_alloc_calls += 1ULL;
  abort();
}

void* calloc(size_t count, size_t size) {
  (void)count;
  (void)size;
  g_heap_alloc_calls += 1ULL;
  abort();
}

void* realloc(void* ptr, size_t size) {
  (void)ptr;
  (void)size;
  g_heap_alloc_calls += 1ULL;
  abort();
}

void free(void* ptr) {
  (void)ptr;
  if (g_heap_poison_armed) {
    g_heap_alloc_calls += 1ULL;
    abort();
  }
}
#endif
#endif /* SDM_FSW_POISON_HEAP */

/* =========================================================================
 * Constants, Deterministic PRNG & Orbital Helpers (Zero Heap)
 * ========================================================================= */

#define FSW_PI 3.14159265358979323846
#define FSW_DEG2RAD (FSW_PI / 180.0)
#define FSW_RAD2DEG (180.0 / FSW_PI)

/* Static .bss allocations (simulating embedded flight-computer static RAM) */
static sdm_fsw_ekf_t g_ekf_bss;
static sdm_fsw_ekf_t g_ekf_rr_bss;
static sdm_fsw_pass_t g_passes_a[SDM_FSW_MAX_PASSES];
static sdm_fsw_pass_t g_passes_b[SDM_FSW_MAX_PASSES];
static sdm_fsw_pass_t g_passes_sso[SDM_FSW_MAX_PASSES];

typedef struct prng_state {
  uint64_t state;
  int has_spare;
  double spare;
} prng_state_t;

static uint64_t splitmix64_next(prng_state_t* rng) {
  uint64_t z = (rng->state += 0x9e3779b97f4a7c15ULL);
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
  return z ^ (z >> 31);
}

static double prng_uniform01(prng_state_t* rng) {
  const uint64_t bits = splitmix64_next(rng) >> 11;
  return ((double)bits + 0.5) * (1.0 / 9007199254740992.0);
}

static double prng_normal(prng_state_t* rng) {
  if (rng->has_spare) {
    rng->has_spare = 0;
    return rng->spare;
  }
  const double u1 = prng_uniform01(rng);
  const double u2 = prng_uniform01(rng);
  const double mag = sqrt(-2.0 * log(u1));
  const double theta = 2.0 * FSW_PI * u2;
  rng->spare = mag * sin(theta);
  rng->has_spare = 1;
  return mag * cos(theta);
}

static void make_circular_orbit(
  double epoch_unix_s,
  double alt_m,
  double inc_deg,
  double raan_deg,
  double u_deg,
  double cd_area_over_mass,
  sdm_fsw_state_t* out
) {
  const double a = SDM_FSW_RE_EARTH + alt_m;
  const double v = sqrt(SDM_FSW_MU_EARTH / a);
  const double inc = inc_deg * FSW_DEG2RAD;
  const double raan = raan_deg * FSW_DEG2RAD;
  const double u = u_deg * FSW_DEG2RAD;

  const double cu = cos(u);
  const double su = sin(u);
  const double cO = cos(raan);
  const double sO = sin(raan);
  const double ci = cos(inc);
  const double si = sin(inc);

  /* Position in perifocal-like nodal frame rotated by (raan, inc, u) */
  const double rx_p = a * cu;
  const double ry_p = a * su;
  const double vx_p = -v * su;
  const double vy_p = v * cu;

  out->epoch_unix_s = epoch_unix_s;
  out->r_eci[0] = cO * rx_p - sO * ci * ry_p;
  out->r_eci[1] = sO * rx_p + cO * ci * ry_p;
  out->r_eci[2] = si * ry_p;
  out->v_eci[0] = cO * vx_p - sO * ci * vy_p;
  out->v_eci[1] = sO * vx_p + cO * ci * vy_p;
  out->v_eci[2] = si * vy_p;
  out->cd_area_over_mass = cd_area_over_mass;
}

static double osculating_raan_rad(const sdm_fsw_state_t* s) {
  const double hx = s->r_eci[1] * s->v_eci[2] - s->r_eci[2] * s->v_eci[1];
  const double hy = s->r_eci[2] * s->v_eci[0] - s->r_eci[0] * s->v_eci[2];
  const double nx = -hy;
  const double ny = hx;
  return atan2(ny, nx);
}

static double wrap_delta_pi(double d) {
  while (d > FSW_PI) d -= 2.0 * FSW_PI;
  while (d < -FSW_PI) d += 2.0 * FSW_PI;
  return d;
}

static double vec3_diff_norm(const double a[3], const double b[3]) {
  const double dx = a[0] - b[0];
  const double dy = a[1] - b[1];
  const double dz = a[2] - b[2];
  return sqrt(dx * dx + dy * dy + dz * dz);
}

/* =========================================================================
 * Results Structure (Populated While Heap Poison Is Armed, Printed After)
 * ========================================================================= */

typedef struct verify_report {
  int failed;
  int fail_code;

  /* Benchmark 1: J2 SSO RAAN drift & energy conservation */
  double b1_raan_analytic_deg;
  double b1_raan_numeric_deg;
  double b1_raan_err_deg;
  double b1_sma_drift_m;
  double b1_rel_energy_drift;
  double b1_drag_energy_loss_j_kg;
  double b1_geodetic_roundtrip_err_m;

  /* Benchmark 2: GPS PVT 6D EKF convergence + NIS + outlier gating */
  double b2_init_pos_err_m;
  double b2_pos_rmse_m;
  double b2_vel_rmse_mps;
  double b2_mean_nis_all;
  double b2_mean_nis_post;
  double b2_min_chol_diag;
  double b2_max_asym;
  int b2_spd_ok;
  int b2_outlier_gated;
  double b2_outlier_nis;
  int b2_outlier_state_preserved;
  int b2_gps_pos_3d_ok;

  /* Benchmark 3: Range + Range-Rate ground-station EKF */
  double b3_err_before_m;
  double b3_err_after_step1_m;
  double b3_err_final_m;
  int b3_monotonic_first_step;
  int b3_spd_all_steps;
  int b3_outlier_gated;

  /* Benchmark 4: Ground contact prediction + determinism */
  size_t b4_leo51_pass_count;
  size_t b4_leo51_boulder_count;
  size_t b4_leo51_svalbard_count;
  double b4_max_aos_el_err_deg;
  double b4_max_los_el_err_deg;
  double b4_max_tca_peak_err_deg;
  int b4_order_ok;
  int b4_tca_ge_endpoints_ok;
  int b4_bit_identical;
  int b4_buffer_full_ok;
  size_t b4_sso_boulder_count;
  size_t b4_sso_svalbard_count;
  double b4_sso_max_aos_el_err_deg;
  double b4_sso_max_los_el_err_deg;
  int b4_sso_order_ok;

  /* Dynamic zero-heap accounting */
  unsigned long long heap_alloc_calls;
  size_t zone_blocks_delta;
  size_t zone_bytes_delta;
} verify_report_t;

static void run_all_benchmarks(verify_report_t* rep) {
  const double epoch0 = 1796860800.0; /* 2026-12-10T00:00:00Z */
  memset(rep, 0, sizeof(*rep));

  /* -----------------------------------------------------------------------
   * Benchmark 1: J2 Sun-Synchronous RAAN Drift + Energy Conservation + Drag
   * ----------------------------------------------------------------------- */
  {
    const double alt_m = 550000.0;
    const double inc_deg = 97.59;
    const double raan0_deg = 30.0;
    const double a0 = SDM_FSW_RE_EARTH + alt_m;
    const double n0 = sqrt(SDM_FSW_MU_EARTH / (a0 * a0 * a0));
    const double re_over_p = SDM_FSW_RE_EARTH / a0;
    const double raan_dot_analytic =
      -1.5 * n0 * SDM_FSW_J2 * (re_over_p * re_over_p) * cos(inc_deg * FSW_DEG2RAD);
    const double delta_raan_analytic_deg = raan_dot_analytic * 86400.0 * FSW_RAD2DEG;

    sdm_fsw_state_t s0;
    sdm_fsw_state_t s1;
    make_circular_orbit(epoch0, alt_m, inc_deg, raan0_deg, 0.0, 0.0, &s0);

    const double e0 = sdm_fsw_specific_energy(&s0);
    const double a_eff0 = -SDM_FSW_MU_EARTH / (2.0 * e0);
    const double raan0_rad = osculating_raan_rad(&s0);

    if (sdm_fsw_propagate_rk4(&s0, 86400.0, 10.0, &s1) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 101;
      return;
    }

    const double e1 = sdm_fsw_specific_energy(&s1);
    const double a_eff1 = -SDM_FSW_MU_EARTH / (2.0 * e1);
    const double raan1_rad = osculating_raan_rad(&s1);
    const double delta_raan_num_deg = wrap_delta_pi(raan1_rad - raan0_rad) * FSW_RAD2DEG;

    rep->b1_raan_analytic_deg = delta_raan_analytic_deg;
    rep->b1_raan_numeric_deg = delta_raan_num_deg;
    rep->b1_raan_err_deg = fabs(delta_raan_num_deg - delta_raan_analytic_deg);
    rep->b1_sma_drift_m = fabs(a_eff1 - a_eff0);
    rep->b1_rel_energy_drift = fabs(e1 - e0) / fabs(e0);

    /* Drag-ON sanity check at 400 km over 1 orbit (5550 s) */
    sdm_fsw_state_t d0;
    sdm_fsw_state_t d1;
    make_circular_orbit(epoch0, 400000.0, 51.6, 0.0, 0.0, 0.02, &d0);
    if (sdm_fsw_propagate_rk4(&d0, 5550.0, 10.0, &d1) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 102;
      return;
    }
    rep->b1_drag_energy_loss_j_kg =
      sdm_fsw_specific_energy(&d0) - sdm_fsw_specific_energy(&d1);

    /* ECI <-> ECEF <-> WGS-84 geodetic round-trip precision */
    double ecef_b[3];
    double lat_rt = 0.0;
    double lon_rt = 0.0;
    double alt_rt = 0.0;
    double ecef_rt[3];
    if (sdm_fsw_geodetic_to_ecef(40.015 * FSW_DEG2RAD, -105.270 * FSW_DEG2RAD, 1655.0, ecef_b) != SDM_FSW_OK ||
        sdm_fsw_ecef_to_geodetic(ecef_b, &lat_rt, &lon_rt, &alt_rt) != SDM_FSW_OK ||
        sdm_fsw_geodetic_to_ecef(lat_rt, lon_rt, alt_rt, ecef_rt) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 103;
      return;
    }
    rep->b1_geodetic_roundtrip_err_m = vec3_diff_norm(ecef_b, ecef_rt);
  }

  /* -----------------------------------------------------------------------
   * Benchmark 2: GPS PVT 6D EKF Convergence + NIS + Outlier Rejection Gate
   * ----------------------------------------------------------------------- */
  {
    sdm_fsw_state_t truth;
    sdm_fsw_state_t init_est;
    make_circular_orbit(epoch0, 550000.0, 51.6, 45.0, 20.0, 0.015, &truth);
    init_est = truth;
    init_est.r_eci[0] += 500.0;
    init_est.r_eci[1] -= 350.0;
    init_est.r_eci[2] += 250.0;
    init_est.v_eci[0] += 0.4;
    init_est.v_eci[1] -= 0.3;
    init_est.v_eci[2] += 0.2;

    rep->b2_init_pos_err_m = vec3_diff_norm(init_est.r_eci, truth.r_eci);

    /* Chi-square 0.999 gates: 6-DOF = 22.45774, 2-DOF = 13.81551 */
    if (sdm_fsw_ekf_init(&g_ekf_bss, &init_est, 1000.0, 1.0, 1.0e-10, 22.45774, 13.81551) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 201;
      return;
    }

    prng_state_t rng;
    rng.state = 0x5d4f5357373630ULL;
    rng.has_spare = 0;
    rng.spare = 0.0;

    const double sigma_r = 5.0;
    const double sigma_v = 0.05;
    const int n_updates = 180; /* 30 min at 10 s cadence */
    const int burn_in = 30;    /* First 5 min transient */

    double pos_sq_sum = 0.0;
    double vel_sq_sum = 0.0;
    double nis_sum_all = 0.0;
    double nis_sum_post = 0.0;
    int post_count = 0;

    for (int k = 1; k <= n_updates; ++k) {
      if (sdm_fsw_propagate_rk4(&truth, 10.0, 5.0, &truth) != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 202;
        return;
      }
      if (sdm_fsw_ekf_predict(&g_ekf_bss, 10.0, 5.0) != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 203;
        return;
      }

      double z_r[3];
      double z_v[3];
      for (int axis = 0; axis < 3; ++axis) {
        z_r[axis] = truth.r_eci[axis] + sigma_r * prng_normal(&rng);
        z_v[axis] = truth.v_eci[axis] + sigma_v * prng_normal(&rng);
      }

      double nis = 0.0;
      const sdm_fsw_status_t st =
        sdm_fsw_ekf_update_gps_pvt(&g_ekf_bss, z_r, z_v, sigma_r, sigma_v, &nis);
      if (st != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 204;
        return;
      }
      nis_sum_all += nis;

      if (k > burn_in) {
        const double pe = vec3_diff_norm(g_ekf_bss.state.r_eci, truth.r_eci);
        const double ve = vec3_diff_norm(g_ekf_bss.state.v_eci, truth.v_eci);
        pos_sq_sum += pe * pe;
        vel_sq_sum += ve * ve;
        nis_sum_post += nis;
        post_count += 1;
      }
    }

    rep->b2_pos_rmse_m = sqrt(pos_sq_sum / (double)post_count);
    rep->b2_vel_rmse_mps = sqrt(vel_sq_sum / (double)post_count);
    rep->b2_mean_nis_all = nis_sum_all / (double)n_updates;
    rep->b2_mean_nis_post = nis_sum_post / (double)post_count;

    double min_chol = 0.0;
    double max_asym = 0.0;
    rep->b2_spd_ok =
      (sdm_fsw_ekf_is_covariance_spd(&g_ekf_bss, &min_chol, &max_asym) == SDM_FSW_OK) ? 1 : 0;
    rep->b2_min_chol_diag = min_chol;
    rep->b2_max_asym = max_asym;

    /* Out-of-family +500 m GPS outlier rejection check */
    const sdm_fsw_ekf_t snap = g_ekf_bss;
    double bad_r[3];
    bad_r[0] = truth.r_eci[0] + 500.0;
    bad_r[1] = truth.r_eci[1] - 300.0;
    bad_r[2] = truth.r_eci[2] + 200.0;
    double outlier_nis = 0.0;
    const sdm_fsw_status_t gate_rc =
      sdm_fsw_ekf_update_gps_pvt(&g_ekf_bss, bad_r, truth.v_eci, sigma_r, sigma_v, &outlier_nis);
    rep->b2_outlier_gated =
      (gate_rc == SDM_FSW_ERR_GATED && g_ekf_bss.gated_count == snap.gated_count + 1ULL) ? 1 : 0;
    rep->b2_outlier_nis = outlier_nis;
    rep->b2_outlier_state_preserved =
      (memcmp(&g_ekf_bss.state, &snap.state, sizeof(snap.state)) == 0 &&
       memcmp(g_ekf_bss.P, snap.P, sizeof(snap.P)) == 0) ? 1 : 0;

    /* Also verify 3D GPS position-only update path (3x3 static Cholesky) */
    sdm_fsw_ekf_t pos_only = g_ekf_bss;
    double pos_nis = 0.0;
    const sdm_fsw_status_t pos_rc =
      sdm_fsw_ekf_update_gps_pos(&pos_only, truth.r_eci, sigma_r, &pos_nis);
    rep->b2_gps_pos_3d_ok =
      (pos_rc == SDM_FSW_OK &&
       sdm_fsw_ekf_is_covariance_spd(&pos_only, NULL, NULL) == SDM_FSW_OK) ? 1 : 0;
  }

  /* -----------------------------------------------------------------------
   * Benchmark 3: Ground-Station Range + Range-Rate EKF Update (TM-024)
   * ----------------------------------------------------------------------- */
  {
    sdm_fsw_station_t boulder;
    boulder.station_id = 101U;
    boulder.lat_rad = 40.015 * FSW_DEG2RAD;
    boulder.lon_rad = -105.270 * FSW_DEG2RAD;
    boulder.alt_m = 1655.0;
    boulder.min_elevation_rad = 10.0 * FSW_DEG2RAD;

    /* Construct a 550 km orbit passing directly over Boulder at epoch0 */
    double sta_ecef[3];
    double sta_eci[3];
    if (sdm_fsw_geodetic_to_ecef(boulder.lat_rad, boulder.lon_rad, boulder.alt_m, sta_ecef) != SDM_FSW_OK ||
        sdm_fsw_ecef_to_eci(epoch0, sta_ecef, NULL, sta_eci, NULL) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 301;
      return;
    }
    const double sta_r = sqrt(sta_eci[0] * sta_eci[0] + sta_eci[1] * sta_eci[1] + sta_eci[2] * sta_eci[2]);
    const double sat_r = SDM_FSW_RE_EARTH + 550000.0;
    const double v_circ = sqrt(SDM_FSW_MU_EARTH / sat_r);

    /* Radial unit vector over Boulder, tangential prograde velocity */
    const double ur[3] = {sta_eci[0] / sta_r, sta_eci[1] / sta_r, sta_eci[2] / sta_r};
    /* Cross product z_hat x ur gives eastward tangent, tilted by ~51.6 deg */
    double east[3] = {-ur[1], ur[0], 0.0};
    const double e_norm = sqrt(east[0] * east[0] + east[1] * east[1]);
    east[0] /= e_norm;
    east[1] /= e_norm;
    double north[3] = {
      ur[1] * east[2] - ur[2] * east[1],
      ur[2] * east[0] - ur[0] * east[2],
      ur[0] * east[1] - ur[1] * east[0]
    };

    sdm_fsw_state_t overhead;
    overhead.epoch_unix_s = epoch0;
    overhead.cd_area_over_mass = 0.0;
    for (int i = 0; i < 3; ++i) {
      overhead.r_eci[i] = sat_r * ur[i];
      overhead.v_eci[i] = v_circ * (0.78 * east[i] + 0.6257795 * north[i]);
    }

    /* Back-propagate 90 s so the pass sweeps smoothly across Boulder */
    sdm_fsw_state_t truth_rr;
    if (sdm_fsw_propagate_rk4(&overhead, -90.0, 5.0, &truth_rr) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 302;
      return;
    }

    /* Perturb initial estimate strongly along/across line of sight */
    sdm_fsw_state_t est_rr = truth_rr;
    est_rr.r_eci[0] += 300.0;
    est_rr.r_eci[1] -= 250.0;
    est_rr.r_eci[2] += 180.0;
    est_rr.v_eci[0] += 0.25;
    est_rr.v_eci[1] -= 0.20;
    est_rr.v_eci[2] += 0.15;

    rep->b3_err_before_m = vec3_diff_norm(est_rr.r_eci, truth_rr.r_eci);

    if (sdm_fsw_ekf_init(&g_ekf_rr_bss, &est_rr, 600.0, 0.6, 1.0e-10, 22.45774, 25.0) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 303;
      return;
    }

    rep->b3_spd_all_steps = 1;
    for (int k = 0; k < 36; ++k) {
      if (k > 0) {
        if (sdm_fsw_propagate_rk4(&truth_rr, 5.0, 5.0, &truth_rr) != SDM_FSW_OK ||
            sdm_fsw_ekf_predict(&g_ekf_rr_bss, 5.0, 5.0) != SDM_FSW_OK) {
          rep->failed = 1;
          rep->fail_code = 304;
          return;
        }
      }

      double sat_ecef[3];
      double sat_vecef[3];
      sdm_fsw_topocentric_t topo;
      if (sdm_fsw_eci_to_ecef(truth_rr.epoch_unix_s, truth_rr.r_eci, truth_rr.v_eci, sat_ecef, sat_vecef) != SDM_FSW_OK ||
          sdm_fsw_topocentric_az_el_range(&boulder, sat_ecef, sat_vecef, &topo) != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 305;
        return;
      }

      double nis = 0.0;
      const sdm_fsw_status_t urc = sdm_fsw_ekf_update_range_rate(
        &g_ekf_rr_bss, &boulder, topo.range_m, topo.range_rate_mps, 2.0, 0.01, &nis);
      if (urc != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 306;
        return;
      }

      if (sdm_fsw_ekf_is_covariance_spd(&g_ekf_rr_bss, NULL, NULL) != SDM_FSW_OK) {
        rep->b3_spd_all_steps = 0;
      }

      if (k == 0) {
        rep->b3_err_after_step1_m = vec3_diff_norm(g_ekf_rr_bss.state.r_eci, truth_rr.r_eci);
      }
    }
    rep->b3_err_final_m = vec3_diff_norm(g_ekf_rr_bss.state.r_eci, truth_rr.r_eci);
    rep->b3_monotonic_first_step = (rep->b3_err_after_step1_m < rep->b3_err_before_m) ? 1 : 0;

    /* Range-rate outlier gate check */
    const sdm_fsw_ekf_t rr_snap = g_ekf_rr_bss;
    double rr_bad_nis = 0.0;
    const sdm_fsw_status_t rr_gate = sdm_fsw_ekf_update_range_rate(
      &g_ekf_rr_bss, &boulder, 1500000.0 + 5000.0, 0.0, 2.0, 0.01, &rr_bad_nis);
    rep->b3_outlier_gated =
      (rr_gate == SDM_FSW_ERR_GATED &&
       memcmp(&g_ekf_rr_bss.state, &rr_snap.state, sizeof(rr_snap.state)) == 0 &&
       memcmp(g_ekf_rr_bss.P, rr_snap.P, sizeof(rr_snap.P)) == 0) ? 1 : 0;
  }

  /* -----------------------------------------------------------------------
   * Benchmark 4: Ground Contact Prediction + Bit-Identical Determinism
   * ----------------------------------------------------------------------- */
  {
    sdm_fsw_station_t stations[2];
    stations[0].station_id = 101U;
    stations[0].lat_rad = 40.015 * FSW_DEG2RAD;
    stations[0].lon_rad = -105.270 * FSW_DEG2RAD;
    stations[0].alt_m = 1655.0;
    stations[0].min_elevation_rad = 10.0 * FSW_DEG2RAD;

    stations[1].station_id = 202U;
    stations[1].lat_rad = 78.229 * FSW_DEG2RAD;
    stations[1].lon_rad = 15.408 * FSW_DEG2RAD;
    stations[1].alt_m = 460.0;
    stations[1].min_elevation_rad = 10.0 * FSW_DEG2RAD;

    sdm_fsw_state_t leo51;
    make_circular_orbit(epoch0, 550000.0, 51.6, 15.0, 0.0, 0.015, &leo51);

    /* Pre-fill output buffers with distinct patterns to detect any uninitialized padding */
    memset(g_passes_a, 0xAA, sizeof(g_passes_a));
    memset(g_passes_b, 0x55, sizeof(g_passes_b));

    size_t count_a = 0U;
    size_t count_b = 0U;
    if (sdm_fsw_predict_contacts(&leo51, 86400.0, 20.0, stations, 2U, g_passes_a, SDM_FSW_MAX_PASSES, &count_a) != SDM_FSW_OK ||
        sdm_fsw_predict_contacts(&leo51, 86400.0, 20.0, stations, 2U, g_passes_b, SDM_FSW_MAX_PASSES, &count_b) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 401;
      return;
    }

    rep->b4_leo51_pass_count = count_a;
    rep->b4_bit_identical =
      (count_a == count_b &&
       memcmp(g_passes_a, g_passes_b, count_a * sizeof(sdm_fsw_pass_t)) == 0) ? 1 : 0;

    rep->b4_order_ok = 1;
    rep->b4_tca_ge_endpoints_ok = 1;
    rep->b4_max_aos_el_err_deg = 0.0;
    rep->b4_max_los_el_err_deg = 0.0;
    rep->b4_max_tca_peak_err_deg = 0.0;

    for (size_t i = 0U; i < count_a; ++i) {
      const sdm_fsw_pass_t* p = &g_passes_a[i];
      const sdm_fsw_station_t* st = &stations[p->station_index];

      if (p->station_id == 101U) rep->b4_leo51_boulder_count += 1U;
      if (p->station_id == 202U) rep->b4_leo51_svalbard_count += 1U;

      if (!(p->aos_unix_s < p->tca_unix_s && p->tca_unix_s < p->los_unix_s)) {
        rep->b4_order_ok = 0;
      }
      if (i > 0U && g_passes_a[i - 1U].aos_unix_s > p->aos_unix_s) {
        rep->b4_order_ok = 0;
      }

      /* Independently re-propagate from epoch0 to AOS, TCA, LOS and check exact elevations */
      sdm_fsw_state_t s_aos, s_tca, s_los;
      double ecef[3];
      sdm_fsw_topocentric_t topo_aos, topo_tca, topo_los;

      if (sdm_fsw_propagate_rk4(&leo51, p->aos_unix_s - epoch0, 10.0, &s_aos) != SDM_FSW_OK ||
          sdm_fsw_eci_to_ecef(s_aos.epoch_unix_s, s_aos.r_eci, NULL, ecef, NULL) != SDM_FSW_OK ||
          sdm_fsw_topocentric_az_el_range(st, ecef, NULL, &topo_aos) != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 402;
        return;
      }
      if (sdm_fsw_propagate_rk4(&leo51, p->tca_unix_s - epoch0, 10.0, &s_tca) != SDM_FSW_OK ||
          sdm_fsw_eci_to_ecef(s_tca.epoch_unix_s, s_tca.r_eci, NULL, ecef, NULL) != SDM_FSW_OK ||
          sdm_fsw_topocentric_az_el_range(st, ecef, NULL, &topo_tca) != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 403;
        return;
      }
      if (sdm_fsw_propagate_rk4(&leo51, p->los_unix_s - epoch0, 10.0, &s_los) != SDM_FSW_OK ||
          sdm_fsw_eci_to_ecef(s_los.epoch_unix_s, s_los.r_eci, NULL, ecef, NULL) != SDM_FSW_OK ||
          sdm_fsw_topocentric_az_el_range(st, ecef, NULL, &topo_los) != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 404;
        return;
      }

      const double aos_err_deg = fabs(topo_aos.elevation_rad - st->min_elevation_rad) * FSW_RAD2DEG;
      const double los_err_deg = fabs(topo_los.elevation_rad - st->min_elevation_rad) * FSW_RAD2DEG;
      if (aos_err_deg > rep->b4_max_aos_el_err_deg) rep->b4_max_aos_el_err_deg = aos_err_deg;
      if (los_err_deg > rep->b4_max_los_el_err_deg) rep->b4_max_los_el_err_deg = los_err_deg;

      if (!(p->max_elevation_rad >= topo_aos.elevation_rad &&
            p->max_elevation_rad >= topo_los.elevation_rad)) {
        rep->b4_tca_ge_endpoints_ok = 0;
      }

      /* Dense 1-second local scan around TCA (+/- 25 s) to verify global/local maximum */
      double dense_max_el = topo_tca.elevation_rad;
      for (int dt_i = -25; dt_i <= 25; ++dt_i) {
        const double t_probe = p->tca_unix_s + (double)dt_i;
        if (t_probe <= p->aos_unix_s || t_probe >= p->los_unix_s) continue;
        sdm_fsw_state_t s_p;
        sdm_fsw_topocentric_t tp;
        if (sdm_fsw_propagate_rk4(&s_tca, (double)dt_i, 5.0, &s_p) == SDM_FSW_OK &&
            sdm_fsw_eci_to_ecef(s_p.epoch_unix_s, s_p.r_eci, NULL, ecef, NULL) == SDM_FSW_OK &&
            sdm_fsw_topocentric_az_el_range(st, ecef, NULL, &tp) == SDM_FSW_OK) {
          if (tp.elevation_rad > dense_max_el) {
            dense_max_el = tp.elevation_rad;
          }
        }
      }
      const double tca_err_deg = fabs(dense_max_el - p->max_elevation_rad) * FSW_RAD2DEG;
      if (tca_err_deg > rep->b4_max_tca_peak_err_deg) rep->b4_max_tca_peak_err_deg = tca_err_deg;
    }

    /* Verify BUFFER_FULL status when caller supplies tiny 1-entry buffer */
    sdm_fsw_pass_t single_pass[1];
    size_t single_count = 0U;
    const sdm_fsw_status_t full_rc =
      sdm_fsw_predict_contacts(&leo51, 86400.0, 20.0, stations, 2U, single_pass, 1U, &single_count);
    rep->b4_buffer_full_ok = (full_rc == SDM_FSW_ERR_BUFFER_FULL && single_count == 1U) ? 1 : 0;

    /* Dual-station polar SSO pass verification (both Boulder and Svalbard visible) */
    sdm_fsw_state_t sso;
    make_circular_orbit(epoch0, 550000.0, 97.59, 30.0, 0.0, 0.015, &sso);
    size_t sso_count = 0U;
    if (sdm_fsw_predict_contacts(&sso, 86400.0, 20.0, stations, 2U, g_passes_sso, SDM_FSW_MAX_PASSES, &sso_count) != SDM_FSW_OK) {
      rep->failed = 1;
      rep->fail_code = 405;
      return;
    }
    rep->b4_sso_order_ok = 1;
    rep->b4_sso_max_aos_el_err_deg = 0.0;
    rep->b4_sso_max_los_el_err_deg = 0.0;
    for (size_t i = 0U; i < sso_count; ++i) {
      const sdm_fsw_pass_t* p = &g_passes_sso[i];
      const sdm_fsw_station_t* st = &stations[p->station_index];
      if (p->station_id == 101U) rep->b4_sso_boulder_count += 1U;
      if (p->station_id == 202U) rep->b4_sso_svalbard_count += 1U;
      if (!(p->aos_unix_s < p->tca_unix_s && p->tca_unix_s < p->los_unix_s)) {
        rep->b4_sso_order_ok = 0;
      }
      if (i > 0U && g_passes_sso[i - 1U].aos_unix_s > p->aos_unix_s) {
        rep->b4_sso_order_ok = 0;
      }
      sdm_fsw_state_t s_a, s_l;
      double ecef_s[3];
      sdm_fsw_topocentric_t t_a, t_l;
      if (sdm_fsw_propagate_rk4(&sso, p->aos_unix_s - epoch0, 10.0, &s_a) != SDM_FSW_OK ||
          sdm_fsw_eci_to_ecef(s_a.epoch_unix_s, s_a.r_eci, NULL, ecef_s, NULL) != SDM_FSW_OK ||
          sdm_fsw_topocentric_az_el_range(st, ecef_s, NULL, &t_a) != SDM_FSW_OK ||
          sdm_fsw_propagate_rk4(&sso, p->los_unix_s - epoch0, 10.0, &s_l) != SDM_FSW_OK ||
          sdm_fsw_eci_to_ecef(s_l.epoch_unix_s, s_l.r_eci, NULL, ecef_s, NULL) != SDM_FSW_OK ||
          sdm_fsw_topocentric_az_el_range(st, ecef_s, NULL, &t_l) != SDM_FSW_OK) {
        rep->failed = 1;
        rep->fail_code = 406;
        return;
      }
      const double ea = fabs(t_a.elevation_rad - st->min_elevation_rad) * FSW_RAD2DEG;
      const double el = fabs(t_l.elevation_rad - st->min_elevation_rad) * FSW_RAD2DEG;
      if (ea > rep->b4_sso_max_aos_el_err_deg) rep->b4_sso_max_aos_el_err_deg = ea;
      if (el > rep->b4_sso_max_los_el_err_deg) rep->b4_sso_max_los_el_err_deg = el;
    }
  }
}

int main(int argc, char** argv) {
  /* Disable stdio buffering before arming heap poison */
  setvbuf(stdout, NULL, _IONBF, 0);

  if (argc >= 2 && strcmp(argv[1], "--self-test-poison") == 0) {
    void* (*volatile alloc_fn)(size_t) = malloc;
    g_heap_poison_armed = 1;
    {
      void* volatile leaked = alloc_fn(64U);
      (void)leaked;
    }
    return 0; /* Unreachable when heap poison trap is active */
  }

  verify_report_t rep;

#if defined(SDM_FSW_POISON_HEAP) && defined(__APPLE__)
  malloc_statistics_t zone_before;
  malloc_statistics_t zone_after;
  malloc_zone_statistics(NULL, &zone_before);
#endif

  g_heap_alloc_calls = 0ULL;
  g_heap_poison_armed = 1;
  run_all_benchmarks(&rep);
  g_heap_poison_armed = 0;

#if defined(SDM_FSW_POISON_HEAP) && defined(__APPLE__)
  malloc_zone_statistics(NULL, &zone_after);
  rep.zone_blocks_delta =
    (zone_after.blocks_in_use >= zone_before.blocks_in_use)
      ? (zone_after.blocks_in_use - zone_before.blocks_in_use)
      : 0U;
  rep.zone_bytes_delta =
    (zone_after.size_in_use >= zone_before.size_in_use)
      ? (zone_after.size_in_use - zone_before.size_in_use)
      : 0U;
#endif
  rep.heap_alloc_calls = g_heap_alloc_calls;

  printf("abi.version=%u\n", sdm_fsw_abi_version());
  printf("sizeof.state=%lu\n", (unsigned long)sdm_fsw_sizeof_state());
  printf("sizeof.ekf=%lu\n", (unsigned long)sdm_fsw_sizeof_ekf());
  printf("sizeof.station=%lu\n", (unsigned long)sizeof(sdm_fsw_station_t));
  printf("sizeof.pass=%lu\n", (unsigned long)sizeof(sdm_fsw_pass_t));
  printf("harness.failed=%d\n", rep.failed);
  printf("harness.fail_code=%d\n", rep.fail_code);

  printf("b1.raan_analytic_deg=%.8f\n", rep.b1_raan_analytic_deg);
  printf("b1.raan_numeric_deg=%.8f\n", rep.b1_raan_numeric_deg);
  printf("b1.raan_err_deg=%.8f\n", rep.b1_raan_err_deg);
  printf("b1.sma_drift_m=%.8f\n", rep.b1_sma_drift_m);
  printf("b1.rel_energy_drift=%.12e\n", rep.b1_rel_energy_drift);
  printf("b1.drag_energy_loss_j_kg=%.6f\n", rep.b1_drag_energy_loss_j_kg);
  printf("b1.geodetic_roundtrip_err_m=%.12e\n", rep.b1_geodetic_roundtrip_err_m);

  printf("b2.init_pos_err_m=%.6f\n", rep.b2_init_pos_err_m);
  printf("b2.pos_rmse_m=%.6f\n", rep.b2_pos_rmse_m);
  printf("b2.vel_rmse_mps=%.6f\n", rep.b2_vel_rmse_mps);
  printf("b2.mean_nis_all=%.6f\n", rep.b2_mean_nis_all);
  printf("b2.mean_nis_post=%.6f\n", rep.b2_mean_nis_post);
  printf("b2.min_chol_diag=%.8e\n", rep.b2_min_chol_diag);
  printf("b2.max_asym=%.8e\n", rep.b2_max_asym);
  printf("b2.spd_ok=%d\n", rep.b2_spd_ok);
  printf("b2.outlier_gated=%d\n", rep.b2_outlier_gated);
  printf("b2.outlier_nis=%.4f\n", rep.b2_outlier_nis);
  printf("b2.outlier_state_preserved=%d\n", rep.b2_outlier_state_preserved);
  printf("b2.gps_pos_3d_ok=%d\n", rep.b2_gps_pos_3d_ok);

  printf("b3.err_before_m=%.6f\n", rep.b3_err_before_m);
  printf("b3.err_after_step1_m=%.6f\n", rep.b3_err_after_step1_m);
  printf("b3.err_final_m=%.6f\n", rep.b3_err_final_m);
  printf("b3.monotonic_first_step=%d\n", rep.b3_monotonic_first_step);
  printf("b3.spd_all_steps=%d\n", rep.b3_spd_all_steps);
  printf("b3.outlier_gated=%d\n", rep.b3_outlier_gated);

  printf("b4.leo51_pass_count=%lu\n", (unsigned long)rep.b4_leo51_pass_count);
  printf("b4.leo51_boulder_count=%lu\n", (unsigned long)rep.b4_leo51_boulder_count);
  printf("b4.leo51_svalbard_count=%lu\n", (unsigned long)rep.b4_leo51_svalbard_count);
  printf("b4.max_aos_el_err_deg=%.8f\n", rep.b4_max_aos_el_err_deg);
  printf("b4.max_los_el_err_deg=%.8f\n", rep.b4_max_los_el_err_deg);
  printf("b4.max_tca_peak_err_deg=%.8f\n", rep.b4_max_tca_peak_err_deg);
  printf("b4.order_ok=%d\n", rep.b4_order_ok);
  printf("b4.tca_ge_endpoints_ok=%d\n", rep.b4_tca_ge_endpoints_ok);
  printf("b4.bit_identical=%d\n", rep.b4_bit_identical);
  printf("b4.buffer_full_ok=%d\n", rep.b4_buffer_full_ok);
  printf("b4.sso_boulder_count=%lu\n", (unsigned long)rep.b4_sso_boulder_count);
  printf("b4.sso_svalbard_count=%lu\n", (unsigned long)rep.b4_sso_svalbard_count);
  printf("b4.sso_max_aos_el_err_deg=%.8f\n", rep.b4_sso_max_aos_el_err_deg);
  printf("b4.sso_max_los_el_err_deg=%.8f\n", rep.b4_sso_max_los_el_err_deg);
  printf("b4.sso_order_ok=%d\n", rep.b4_sso_order_ok);

  printf("heap.poison_enabled=%d\n",
#ifdef SDM_FSW_POISON_HEAP
         1
#else
         0
#endif
  );
  printf("heap.alloc_calls=%llu\n", rep.heap_alloc_calls);
  printf("heap.zone_blocks_delta=%lu\n", (unsigned long)rep.zone_blocks_delta);
  printf("heap.zone_bytes_delta=%lu\n", (unsigned long)rep.zone_bytes_delta);

  return rep.failed ? 1 : 0;
}
