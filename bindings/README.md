# Space Data Module SDK — Multi-Language Native Bindings

All language bindings in this directory wrap one authoritative native C++17 / ISO C99 ABI library (`bindings/cpp/`, `libsdm_native`), ensuring zero duplicated framing/verification logic, zero JS physics, and 100% byte-identical SHA-256 outputs across every supported language.

## Architecture

- **`bindings/cpp/` (`CAP-270`)**: Authoritative installable CMake C++17 library (`libsdm_native` shared + static) with strict ISO C99 ABI (`include/sdm_c_api.h`), header-only C++17 RAII wrapper (`include/sdm_cpp.hpp`), `SdmNativeConfig.cmake`, `sdm-native.pc`, FIPS 180-4 SHA-256, structural SDS FlatBuffer verification, canonical size-prefixed SDS framing, `SDN1` binary invocation envelopes, two-way callback dispatch (`sdm_register_callback`), WASM custom-section manifest inspection, and dynamic in-process WasmEdge C API dispatch adapter.
- **`bindings/dotnet/` (`CAP-269`)**: .NET 8/9 bindings (`SpaceDataModule.Bindings`) using `[LibraryImport]` P/Invoke, `SafeHandle`, `IDisposable`, `ReadOnlySpan<byte>`, zero-copy FlatBuffer reading, and two-way managed C# callbacks, plus zero-dependency E2E suite (`SpaceDataModule.Bindings.Tests`).
- **`bindings/java/` (`CAP-269`)**: Java 22+ bindings (`org.spacedatastandards.sdm`) using the finalized Foreign Function & Memory API (`java.lang.foreign`) — zero JNI glue — with `AutoCloseable` `SdmRuntime`, `Arena` lifecycle management, and FFM upcall stubs for two-way Java callbacks.
- **`bindings/matlab/` (`CAP-271`)**: Two-way MATLAB interface (`+sdm/Host.m`, `+sdm/invoke.m`, `+sdm/loadModule.m`, `+sdm/buildMex.m`) backed by the C++17 MEX gateway (`mex/sdm_mex.cpp`) supporting MATLAB function-handle callbacks (`mexCallMATLABWithTrap("feval", ...)`) and a zero-compiler `loadlibrary`/`calllib` backend over `include/sdm_c_api.h`.
- **`bindings/python/` (`CAP-270`)**: Cross-OS Python wheel package (`space-data-module-native`) over `ctypes` bundling `libsdm_native` for `linux-x86_64`, `windows-x64`, `macos-arm64`, and `macos-x86_64` via `.github/workflows/native-and-wheels.yml`.
- **`bindings/fsw/` (`CAP-311`, `TM-024`, `TM-090`)**: Deterministic, zero-heap, static-memory onboard flight-software static library (`libsdm_fsw.a`) with a strict ISO C99 public API (`include/sdm_fsw.h`), RK4 ECI J2000 propagator (WGS-84/EGM96 J2/J3/J4 + piecewise exponential atmospheric drag + GMST/ECI/ECEF/geodetic/topocentric transforms), 6-state onboard EKF (analytical J2 STM, Joseph-form stabilized covariance update, static Cholesky solver, chi-square NIS innovation gating, 6D GPS PVT + 3D GPS position + range/range-rate updates), onboard ground-station contact prediction (Brent/bisection AOS/LOS + golden-section TCA refinement), and bare-metal CMake cross-compilation toolchain profiles (`toolchains/arm-none-eabi-cortex-m7.cmake` and `toolchains/riscv32-flight.cmake`). Note: `bindings/fsw/` delivers the verified zero-heap embedded FSW engineering build target for `TM-024` and `TM-090`; achieving TRL-8 flight heritage still requires qualification and operation on an actual orbital mission.

## Running the Onboard FSW Static-Memory E2E

```bash
npm run test:fsw
# or directly:
node bindings/fsw/test-fsw.e2e.mjs
```

The FSW E2E builds `libsdm_fsw.a` with `-fno-exceptions -fno-rtti -fno-threadsafe-statics -ffunction-sections -fdata-sections -Wall -Wextra -Werror -O2`, verifies strict ISO C99 header compatibility and C-only linking (zero C++ runtime), audits `nm -u libsdm_fsw.a` and `size libsdm_fsw.a` for zero dynamic-allocation symbols and compact static footprint (`sizeof(sdm_fsw_ekf_t) <= 4096` B), and executes the poisoned-heap C99 verification harness across J2 Sun-Synchronous RAAN drift, GPS PVT EKF convergence & outlier gating, ground-station range/range-rate EKF updates, and bit-identical ground contact prediction.

## Running the Unified Multi-Language Parity E2E

```bash
node bindings/test-bindings.e2e.mjs
```

The runner builds `libsdm_native` via CMake, generates genuine SDS FlatBuffer binary fixtures (`$OEM`, `$OMM`, `$PCE`, multi-record framed stream, WASM manifest binary, and malformed negative inputs) from `spacedatastandards.org`, executes the C++17, C#/.NET, Java FFM, MATLAB MEX C-ABI harness, and Python `ctypes` suites against the same compiled shared library, and asserts 100% byte-identical SHA-256 digests, decoded field values, manifest metadata, two-way callback outputs, and error status codes across all languages.
