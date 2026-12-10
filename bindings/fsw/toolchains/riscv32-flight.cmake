# =========================================================================
# CMake Cross-Compilation Toolchain: Rad-Hard RISC-V RV32IMAFDC Flight Profile
#
# Targets radiation-hardened 32-bit RISC-V flight processors with hardware
# single/double-precision IEEE-754 FPU (ILP32D ABI), e.g., NOEL-V / GRV32 /
# rad-hard RISC-V flight SoCs.
#
# Usage:
#   cmake -S bindings/fsw -B build-rv32 \
#     -DCMAKE_TOOLCHAIN_FILE=bindings/fsw/toolchains/riscv32-flight.cmake
#   cmake --build build-rv32
#
# For multilib riscv64-unknown-elf toolchains, override:
#   -DSDM_RISCV_PREFIX=riscv64-unknown-elf-
# =========================================================================

set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR riscv32)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)

set(SDM_RISCV_PREFIX "riscv32-unknown-elf-" CACHE STRING "RISC-V bare-metal GCC toolchain prefix")

set(CMAKE_C_COMPILER   "${SDM_RISCV_PREFIX}gcc")
set(CMAKE_CXX_COMPILER "${SDM_RISCV_PREFIX}g++")
set(CMAKE_ASM_COMPILER "${SDM_RISCV_PREFIX}gcc")
set(CMAKE_AR           "${SDM_RISCV_PREFIX}ar")
set(CMAKE_RANLIB       "${SDM_RISCV_PREFIX}ranlib")
set(CMAKE_OBJCOPY      "${SDM_RISCV_PREFIX}objcopy")
set(CMAKE_SIZE         "${SDM_RISCV_PREFIX}size")

set(SDM_RV32_ARCH_FLAGS "-march=rv32imafdc -mabi=ilp32d -mcmodel=medlow")
set(SDM_RV32_COMMON_FLAGS "${SDM_RV32_ARCH_FLAGS} -ffunction-sections -fdata-sections -fno-common -fstack-usage")

set(CMAKE_C_FLAGS_INIT   "${SDM_RV32_COMMON_FLAGS} -O2")
set(CMAKE_CXX_FLAGS_INIT "${SDM_RV32_COMMON_FLAGS} -O2 -fno-exceptions -fno-rtti -fno-threadsafe-statics -fno-use-cxa-atexit")

set(SDM_FSW_BUILD_VERIFY OFF CACHE BOOL "Disable host verification harness when cross-compiling")

set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
