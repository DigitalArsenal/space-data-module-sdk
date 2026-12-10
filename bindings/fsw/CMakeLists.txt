cmake_minimum_required(VERSION 3.16)

project(
  SdmFsw
  VERSION 0.15.1
  DESCRIPTION "Space Data Module SDK Onboard Flight-Software Static-Memory Library"
  LANGUAGES C CXX
)

include(GNUInstallDirs)

option(SDM_FSW_BUILD_VERIFY "Build the standalone C99 zero-heap verification harness" ON)
option(SDM_FSW_POISON_HEAP "Enable poisoned malloc/calloc/realloc/free trap in sdm_fsw_verify" ON)

set(SDM_FSW_SOURCES
  src/fsw_propagator.cpp
  src/fsw_ekf.cpp
  src/fsw_contacts.cpp
)

set(SDM_FSW_HEADERS
  include/sdm_fsw.h
)

# =========================================================================
# Static Library: libsdm_fsw.a (Zero-Heap, No Exceptions, No RTTI)
# =========================================================================
add_library(sdm_fsw STATIC ${SDM_FSW_SOURCES} ${SDM_FSW_HEADERS})
add_library(sdm_fsw::static ALIAS sdm_fsw)

set_target_properties(sdm_fsw PROPERTIES
  OUTPUT_NAME sdm_fsw
  CXX_STANDARD 17
  CXX_STANDARD_REQUIRED ON
  CXX_EXTENSIONS OFF
  C_STANDARD 99
  C_STANDARD_REQUIRED ON
)

target_include_directories(sdm_fsw
  PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>
  PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
)

if(MSVC)
  target_compile_options(sdm_fsw PRIVATE /W4 /WX /GR- /EHs-c- /O2)
else()
  target_compile_options(sdm_fsw PRIVATE
    -O2
    -fno-exceptions
    -fno-rtti
    -fno-threadsafe-statics
    -ffunction-sections
    -fdata-sections
    -Wall
    -Wextra
    -Werror
  )
endif()

# =========================================================================
# Standalone ISO C99 Verification Harness (Linked with C linker, zero C++ RT)
# =========================================================================
if(SDM_FSW_BUILD_VERIFY AND NOT CMAKE_CROSSCOMPILING)
  add_executable(sdm_fsw_verify test/sdm_fsw_verify.c)
  set_target_properties(sdm_fsw_verify PROPERTIES
    C_STANDARD 99
    C_STANDARD_REQUIRED ON
    C_EXTENSIONS OFF
    LINKER_LANGUAGE C
  )
  target_link_libraries(sdm_fsw_verify PRIVATE sdm_fsw)
  if(UNIX AND NOT APPLE)
    target_link_libraries(sdm_fsw_verify PRIVATE m)
  endif()

  if(MSVC)
    target_compile_options(sdm_fsw_verify PRIVATE /W4 /WX /O2)
  else()
    target_compile_options(sdm_fsw_verify PRIVATE
      -O2
      -Wall
      -Wextra
      -Werror
      -pedantic
    )
  endif()

  if(SDM_FSW_POISON_HEAP)
    target_compile_definitions(sdm_fsw_verify PRIVATE SDM_FSW_POISON_HEAP=1)
    if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
      target_link_options(sdm_fsw_verify PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
      )
    endif()
  endif()
endif()

# =========================================================================
# Install Rules (Static Library + C99 Public Header)
# =========================================================================
install(
  FILES ${SDM_FSW_HEADERS}
  DESTINATION ${CMAKE_INSTALL_INCLUDEDIR}
)

install(
  TARGETS sdm_fsw
  ARCHIVE DESTINATION ${CMAKE_INSTALL_LIBDIR}
)
