# Builds the EraEPUB program of The OpenReadEra Project (GPL-2.0) as a
# standalone executable. Fólio runs it as a separate process and talks to it
# over two named pipes, as ReadEra does. Only the build files in this folder
# are Fólio's; the sources under ORE keep their own licenses.
cmake_minimum_required(VERSION 3.18)
project(eraepub C CXX)
set(CMAKE_CXX_STANDARD 14)
set(ORE ${CMAKE_CURRENT_SOURCE_DIR}/openreadera CACHE PATH "OpenReadEra sources, unpacked from openreadera-src.zip")
if(NOT EXISTS ${ORE}/eraepub/EraEpubMain.cpp)
  # The sources ship as one archive; unpack it on first configure.
  file(ARCHIVE_EXTRACT INPUT ${CMAKE_CURRENT_SOURCE_DIR}/openreadera-src.zip DESTINATION ${ORE})
endif()
include(${CMAKE_CURRENT_SOURCE_DIR}/srcs.cmake)
option(CODICE_STATIC "Link a static executable (Android builds made without the NDK)" OFF)

# CoolReader-derived code calls methods on null node pointers and tests
# "this == NULL" inside them (ldomNode::isNull). Keep those tests at -O2.
add_compile_options(-fno-delete-null-pointer-checks)

if(WIN32)
  list(REMOVE_ITEM OREBRIDGE_SRCS ${ORE}/orebridge/StSocket.cpp)
  list(APPEND OREBRIDGE_SRCS ${CMAKE_CURRENT_SOURCE_DIR}/compat/windows/StSocket_win.cpp)
endif()
add_library(orebridge STATIC ${OREBRIDGE_SRCS})
add_library(orelibjpeg STATIC ${ORELIBJPEG_SRCS})
add_library(orelibpng STATIC ${ORELIBPNG_SRCS})
add_library(webp STATIC ${WEBP_SRCS})
target_include_directories(orelibpng PUBLIC ${ORE}/orelibpng)
target_include_directories(orelibjpeg PUBLIC ${ORE}/orelibjpeg)
target_compile_definitions(orelibpng PRIVATE HAVE_CONFIG_H PNG_ARM_NEON_OPT=0)
target_include_directories(orebridge PUBLIC ${ORE}/orebridge/include)
target_include_directories(webp PUBLIC ${ORE}/libwebp/src ${ORE}/libwebp)
target_compile_definitions(webp PRIVATE HAVE_PTHREAD WEBP_USE_THREAD)

add_executable(eraepub ${ERAEPUB_SRCS})
target_compile_definitions(eraepub PRIVATE HAVE_CONFIG_H LINUX=1 _LINUX=1 FT2_BUILD_LIBRARY=1
  CR3_ANTIWORD_PATCH=1 ENABLE_ANTIWORD=1 JPEG_LIB_VERSION=80)
target_include_directories(eraepub PRIVATE ${ORE}/eraepub ${ORE}/orebridge/include ${ORE} ${ORE}/eraepub/libpng ${ORE}/eraepub/freetype/include)
# Bionic headers pull in <math.h> transitively; glibc and MSVC do not.
target_compile_options(eraepub PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-include ${CMAKE_CURRENT_SOURCE_DIR}/compat/ore_prelude.h>)
find_package(ZLIB QUIET)
if(ZLIB_FOUND AND NOT CODICE_STATIC)
  target_link_libraries(eraepub PRIVATE ZLIB::ZLIB)
else()
  # zlib as shipped in The OpenReadEra Project's minizip folder.
  set(ZDIR ${ORE}/minizip/zlib)
  add_library(orezlib STATIC ${ZDIR}/adler32.c ${ZDIR}/compress.c ${ZDIR}/crc32.c ${ZDIR}/deflate.c
    ${ZDIR}/gzclose.c ${ZDIR}/gzlib.c ${ZDIR}/gzread.c ${ZDIR}/gzwrite.c ${ZDIR}/infback.c ${ZDIR}/inffast.c
    ${ZDIR}/inflate.c ${ZDIR}/inftrees.c ${ZDIR}/trees.c ${ZDIR}/uncompr.c ${ZDIR}/zutil.c)
  target_include_directories(orezlib PUBLIC ${ZDIR})
  target_compile_definitions(orezlib PRIVATE Z_HAVE_UNISTD_H)
  target_link_libraries(eraepub PRIVATE orezlib)
  target_include_directories(orelibpng PRIVATE ${ZDIR})
endif()
target_link_libraries(eraepub PRIVATE orebridge orelibjpeg orelibpng webp)
if(ANDROID)
  target_link_libraries(eraepub PRIVATE log)
  set_target_properties(eraepub PROPERTIES OUTPUT_NAME "eraepub" SUFFIX ".so" PREFIX "lib")
elseif(WIN32)
  # MinGW-w64 (build-windows.ps1): named pipes through the C runtime.
  set(WINCOMPAT ${CMAKE_CURRENT_SOURCE_DIR}/compat/windows)
  foreach(t orebridge eraepub)
    target_compile_options(${t} PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-include${WINCOMPAT}/ore_win.h>)
    target_include_directories(${t} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/compat ${WINCOMPAT})
  endforeach()
  # Draw pages into plain memory, top row first, as on Android, instead of
  # CoolReader's bottom-up GDI bitmaps (QT_GL only guards that GDI code).
  target_compile_definitions(eraepub PRIVATE QT_GL=1)
  target_sources(eraepub PRIVATE ${WINCOMPAT}/win_init.c)
  target_link_options(eraepub PRIVATE -static -s)
  target_link_libraries(eraepub PRIVATE ws2_32)
else()
  if(CODICE_STATIC)
    target_link_options(eraepub PRIVATE -static -s)
  endif()
  foreach(t orebridge eraepub)
    target_include_directories(${t} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/compat)
  endforeach()
  find_package(Threads REQUIRED)
  target_link_libraries(eraepub PRIVATE Threads::Threads)
endif()
