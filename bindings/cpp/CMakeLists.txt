cmake_minimum_required(VERSION 3.16)

project(
  SdmNative
  VERSION 0.15.1
  DESCRIPTION "Space Data Module SDK Native C++17 Library and C ABI"
  LANGUAGES C CXX
)

include(GNUInstallDirs)
include(CMakePackageConfigHelpers)

option(SDM_NATIVE_BUILD_TESTS "Build the native C++17 E2E verification executable" ON)

set(SDM_NATIVE_SOURCES
  src/sdm_native.cpp
  src/sdm_sha256.cpp
  src/sdm_wasmedge_adapter.cpp
)

set(SDM_NATIVE_HEADERS
  include/sdm_c_api.h
  include/sdm_cpp.hpp
)

function(sdm_apply_compile_options target_name)
  target_compile_features(${target_name} PUBLIC cxx_std_17)
  set_target_properties(${target_name} PROPERTIES
    CXX_STANDARD 17
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF
    C_STANDARD 99
    C_STANDARD_REQUIRED ON
    POSITION_INDEPENDENT_CODE ON
  )
  if(MSVC)
    target_compile_options(${target_name} PRIVATE /W4 /permissive-)
  else()
    target_compile_options(${target_name} PRIVATE -Wall -Wextra -Wpedantic)
  endif()
endfunction()

# Shared library: libsdm_native.dylib / libsdm_native.so / sdm_native.dll
add_library(sdm_native_shared SHARED ${SDM_NATIVE_SOURCES} ${SDM_NATIVE_HEADERS})
add_library(sdm_native::shared ALIAS sdm_native_shared)
sdm_apply_compile_options(sdm_native_shared)
target_compile_definitions(sdm_native_shared PRIVATE SDM_NATIVE_EXPORTS)
target_include_directories(sdm_native_shared
  PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>
)
set_target_properties(sdm_native_shared PROPERTIES
  OUTPUT_NAME sdm_native
  VERSION ${PROJECT_VERSION}
  SOVERSION ${PROJECT_VERSION_MAJOR}
  CXX_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON
)
if(UNIX AND NOT APPLE)
  target_link_libraries(sdm_native_shared PRIVATE ${CMAKE_DL_LIBS})
endif()

# Static library: libsdm_native.a / sdm_native_static.lib
add_library(sdm_native_static STATIC ${SDM_NATIVE_SOURCES} ${SDM_NATIVE_HEADERS})
add_library(sdm_native::static ALIAS sdm_native_static)
sdm_apply_compile_options(sdm_native_static)
target_compile_definitions(sdm_native_static PUBLIC SDM_NATIVE_STATIC)
target_include_directories(sdm_native_static
  PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>
)
if(WIN32)
  set_target_properties(sdm_native_static PROPERTIES OUTPUT_NAME sdm_native_static)
else()
  set_target_properties(sdm_native_static PROPERTIES OUTPUT_NAME sdm_native)
endif()
if(UNIX AND NOT APPLE)
  target_link_libraries(sdm_native_static PRIVATE ${CMAKE_DL_LIBS})
endif()

# Native C++17 E2E test binary
if(SDM_NATIVE_BUILD_TESTS)
  add_executable(sdm_native_e2e test/sdm_native_e2e.cpp)
  sdm_apply_compile_options(sdm_native_e2e)
  target_link_libraries(sdm_native_e2e PRIVATE sdm_native_shared)
  if(APPLE)
    set_target_properties(sdm_native_e2e PROPERTIES
      BUILD_RPATH "@loader_path"
      INSTALL_RPATH "@loader_path"
    )
  elseif(UNIX)
    set_target_properties(sdm_native_e2e PROPERTIES
      BUILD_RPATH "$ORIGIN"
      INSTALL_RPATH "$ORIGIN"
    )
  endif()
endif()

# Install headers, libraries, CMake package config, and pkg-config file
install(
  FILES ${SDM_NATIVE_HEADERS}
  DESTINATION ${CMAKE_INSTALL_INCLUDEDIR}
)

install(
  TARGETS sdm_native_shared sdm_native_static
  EXPORT SdmNativeTargets
  ARCHIVE DESTINATION ${CMAKE_INSTALL_LIBDIR}
  LIBRARY DESTINATION ${CMAKE_INSTALL_LIBDIR}
  RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR}
)

install(
  EXPORT SdmNativeTargets
  FILE SdmNativeTargets.cmake
  NAMESPACE sdm_native::
  DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/SdmNative
)

configure_package_config_file(
  ${CMAKE_CURRENT_SOURCE_DIR}/cmake/SdmNativeConfig.cmake.in
  ${CMAKE_CURRENT_BINARY_DIR}/SdmNativeConfig.cmake
  INSTALL_DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/SdmNative
)

write_basic_package_version_file(
  ${CMAKE_CURRENT_BINARY_DIR}/SdmNativeConfigVersion.cmake
  VERSION ${PROJECT_VERSION}
  COMPATIBILITY SameMajorVersion
)

install(
  FILES
    ${CMAKE_CURRENT_BINARY_DIR}/SdmNativeConfig.cmake
    ${CMAKE_CURRENT_BINARY_DIR}/SdmNativeConfigVersion.cmake
  DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/SdmNative
)

configure_file(
  ${CMAKE_CURRENT_SOURCE_DIR}/cmake/sdm-native.pc.in
  ${CMAKE_CURRENT_BINARY_DIR}/sdm-native.pc
  @ONLY
)

install(
  FILES ${CMAKE_CURRENT_BINARY_DIR}/sdm-native.pc
  DESTINATION ${CMAKE_INSTALL_LIBDIR}/pkgconfig
)
