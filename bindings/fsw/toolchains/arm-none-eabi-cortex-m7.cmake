# =========================================================================
# CMake Cross-Compilation Toolchain: ARM Cortex-M7 (Hard-Float FPv5-D16)
#
# Targets bare-metal / RTOS flight microcontrollers with double-precision
# hardware FPU (e.g., SAMV71Q21RT / STM32H7 / radiation-tolerant Cortex-M7).
#
# Usage:
#   cmake -S bindings/fsw -B build-m7 \
#     -DCMAKE_TOOLCHAIN_FILE=bindings/fsw/toolchains/arm-none-eabi-cortex-m7.cmake
#   cmake --build build-m7
# =========================================================================

set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)

set(SDM_ARM_PREFIX "arm-none-eabi-" CACHE STRING "ARM bare-metal GCC toolchain prefix")

set(CMAKE_C_COMPILER   "${SDM_ARM_PREFIX}gcc")
set(CMAKE_CXX_COMPILER "${SDM_ARM_PREFIX}g++")
set(CMAKE_ASM_COMPILER "${SDM_ARM_PREFIX}gcc")
set(CMAKE_AR           "${SDM_ARM_PREFIX}ar")
set(CMAKE_RANLIB       "${SDM_ARM_PREFIX}ranlib")
set(CMAKE_OBJCOPY      "${SDM_ARM_PREFIX}objcopy")
set(CMAKE_SIZE         "${SDM_ARM_PREFIX}size")

set(SDM_M7_ARCH_FLAGS "-mcpu=cortex-m7 -mthumb -mfpu=fpv5-d16 -mfloat-abi=hard")
set(SDM_M7_COMMON_FLAGS "${SDM_M7_ARCH_FLAGS} -ffunction-sections -fdata-sections -fno-common -fstack-usage")

set(CMAKE_C_FLAGS_INIT   "${SDM_M7_COMMON_FLAGS} -O2")
set(CMAKE_CXX_FLAGS_INIT "${SDM_M7_COMMON_FLAGS} -O2 -fno-exceptions -fno-rtti -fno-threadsafe-statics -fno-use-cxa-atexit")

set(SDM_FSW_BUILD_VERIFY OFF CACHE BOOL "Disable host verification harness when cross-compiling")

set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
