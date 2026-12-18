# Builds the EraPDF program of The OpenReadEra Project (MuPDF, AGPL-3.0) as a
# standalone executable. Códice runs it like EraEPUB: a separate process that
# talks over two named pipes, as ReadEra does. Only the build files in this
# folder are Códice's; the sources keep their own licenses.
#
# Sources: openreadera-pdf-src.zip (erapdf, jpeg-turbo, orecrop) and the
# orebridge folder of openreadera-src.zip, both unpacked into ../openreadera.
cmake_minimum_required(VERSION 3.18)
project(erapdf C CXX)
set(CMAKE_CXX_STANDARD 14)
set(ENGINE ${CMAKE_CURRENT_SOURCE_DIR}/..)
set(ORE ${ENGINE}/openreadera CACHE PATH "OpenReadEra sources")
if(NOT EXISTS ${ORE}/orebridge/StBridge.cpp)
  file(ARCHIVE_EXTRACT INPUT ${ENGINE}/openreadera-src.zip DESTINATION ${ORE})
endif()
if(NOT EXISTS ${ORE}/erapdf/erapdf/EraPdfMain.cpp)
  file(ARCHIVE_EXTRACT INPUT ${ENGINE}/openreadera-pdf-src.zip DESTINATION ${ORE})
endif()
option(CODICE_STATIC "Link a static executable" OFF)
add_compile_options(-fno-delete-null-pointer-checks -w)
# Old C sources: recent clang turns these warnings into errors.
add_compile_options($<$<COMPILE_LANGUAGE:C>:-Wno-error=implicit-function-declaration> $<$<COMPILE_LANGUAGE:C>:-Wno-error=int-conversion> $<$<COMPILE_LANGUAGE:C>:-Wno-error=incompatible-pointer-types> $<$<COMPILE_LANGUAGE:C>:-Wno-error=incompatible-function-pointer-types> $<$<COMPILE_LANGUAGE:C>:-Wno-error=implicit-int>)

set(PDF ${ORE}/erapdf)
set(MU ${PDF}/erapdf)

# orebridge (the same sources EraEPUB uses)
file(GLOB OREBRIDGE_SRCS ${ORE}/orebridge/*.cpp)
if(WIN32)
  list(REMOVE_ITEM OREBRIDGE_SRCS ${ORE}/orebridge/StSocket.cpp)
  list(APPEND OREBRIDGE_SRCS ${ENGINE}/compat/windows/StSocket_win.cpp)
endif()
add_library(pdf_orebridge STATIC ${OREBRIDGE_SRCS})
target_include_directories(pdf_orebridge PUBLIC ${ORE}/orebridge/include)

add_library(orecrop STATIC ${ORE}/orecrop/smartcrop.cpp)
target_include_directories(orecrop PUBLIC ${ORE}/orecrop/include)
target_link_libraries(orecrop PRIVATE pdf_orebridge)

# FreeType with MuPDF's module list
set(FT ${PDF}/freetype)
add_library(pdf_freetype STATIC
  ${FT}/src/base/ftsystem.c ${FT}/src/base/ftinit.c ${FT}/src/base/ftdebug.c ${FT}/src/base/ftbase.c
  ${FT}/src/base/ftbbox.c ${FT}/src/base/ftglyph.c ${FT}/src/base/ftbitmap.c ${FT}/src/base/ftcid.c
  ${FT}/src/base/ftfstype.c ${FT}/src/base/ftgasp.c ${FT}/src/base/ftgxval.c ${FT}/src/base/ftlcdfil.c
  ${FT}/src/base/ftmm.c ${FT}/src/base/ftotval.c ${FT}/src/base/ftpatent.c ${FT}/src/base/ftstroke.c
  ${FT}/src/base/ftsynth.c ${FT}/src/base/fttype1.c ${FT}/src/base/ftxf86.c ${FT}/src/cff/cff.c
  ${FT}/src/cid/type1cid.c ${FT}/src/sfnt/sfnt.c ${FT}/src/truetype/truetype.c ${FT}/src/type1/type1.c
  ${FT}/src/raster/raster.c ${FT}/src/smooth/smooth.c ${FT}/src/autofit/autofit.c ${FT}/src/cache/ftcache.c
  ${FT}/src/gzip/ftgzip.c ${FT}/src/gxvalid/gxvalid.c ${FT}/src/otvalid/otvalid.c ${FT}/src/psaux/psaux.c
  ${FT}/src/pshinter/pshinter.c ${FT}/src/psnames/psnames.c)
target_compile_definitions(pdf_freetype PRIVATE FT2_BUILD_LIBRARY DARWIN_NO_CARBON)
target_include_directories(pdf_freetype PUBLIC ${FT}/overlay/include ${FT}/include)

# jbig2dec
set(JB ${PDF}/jbig2dec/src)
add_library(jbig2dec STATIC ${JB}/jbig2.c ${JB}/jbig2_arith.c ${JB}/jbig2_arith_iaid.c ${JB}/jbig2_arith_int.c
  ${JB}/jbig2_generic.c ${JB}/jbig2_halftone.c ${JB}/jbig2_huffman.c ${JB}/jbig2_image.c ${JB}/jbig2_image_pbm.c
  ${JB}/jbig2_metadata.c ${JB}/jbig2_mmr.c ${JB}/jbig2_page.c ${JB}/jbig2_refinement.c ${JB}/jbig2_segment.c
  ${JB}/jbig2_symbol_dict.c ${JB}/jbig2_text.c ${JB}/jbig2dec.c ${JB}/sha1.c ${JB}/memento.c)
target_compile_definitions(jbig2dec PRIVATE HAVE_CONFIG_H)
target_include_directories(jbig2dec PUBLIC ${PDF}/jbig2dec/include)

# OpenJPEG, without SIMD
set(OJ ${PDF}/openjpeg/openjpeg/src)
file(GLOB OPJ_SRCS ${OJ}/*.c)
list(REMOVE_ITEM OPJ_SRCS ${OJ}/t1_generate_luts.c)
add_library(openjpeg STATIC ${OPJ_SRCS}
  ${PDF}/openjpeg/openjpeg-simd/src/opj_simd.c ${PDF}/openjpeg/openjpeg-simd/src/opj_simd_none.c)
target_include_directories(openjpeg PUBLIC ${PDF}/openjpeg/openjpeg/include
  PRIVATE ${PDF}/openjpeg/openjpeg-simd/include)
target_link_libraries(openjpeg PRIVATE pdf_orebridge)

# libjpeg-turbo, without SIMD
set(JT ${ORE}/jpeg-turbo)
add_library(jpeg_turbo STATIC
  ${JT}/jcapimin.c ${JT}/jcapistd.c ${JT}/jccoefct.c ${JT}/jccolor.c ${JT}/jcdctmgr.c ${JT}/jchuff.c
  ${JT}/jcinit.c ${JT}/jcmainct.c ${JT}/jcmarker.c ${JT}/jcmaster.c ${JT}/jcomapi.c ${JT}/jcparam.c
  ${JT}/jcphuff.c ${JT}/jcprepct.c ${JT}/jcsample.c ${JT}/jctrans.c ${JT}/jdapimin.c ${JT}/jdapistd.c
  ${JT}/jdatadst.c ${JT}/jdatasrc.c ${JT}/jdcoefct.c ${JT}/jdcolor.c ${JT}/jddctmgr.c ${JT}/jdhuff.c
  ${JT}/jdinput.c ${JT}/jdmainct.c ${JT}/jdmarker.c ${JT}/jdmaster.c ${JT}/jdmerge.c ${JT}/jdphuff.c
  ${JT}/jdpostct.c ${JT}/jdsample.c ${JT}/jdtrans.c ${JT}/jerror.c ${JT}/jfdctflt.c ${JT}/jfdctfst.c
  ${JT}/jfdctint.c ${JT}/jidctflt.c ${JT}/jidctfst.c ${JT}/jidctint.c ${JT}/jidctred.c ${JT}/jquant1.c
  ${JT}/jquant2.c ${JT}/jutils.c ${JT}/jmemmgr.c ${JT}/jmemnobs.c ${JT}/jaricom.c ${JT}/jcarith.c
  ${JT}/jdarith.c ${JT}/jsimd_none.c)
target_compile_definitions(jpeg_turbo PRIVATE C_ARITH_CODING_SUPPORTED=1 D_ARITH_CODING_SUPPORTED=1
  MEM_SRCDST_SUPPORTED=1 HAVE_STDLIB_H=1 HAVE_STDDEF_H=1 HAVE_UNSIGNED_CHAR=1 HAVE_UNSIGNED_SHORT=1
  SIZEOF_SIZE_T=${CMAKE_SIZEOF_VOID_P})
target_include_directories(jpeg_turbo PUBLIC ${JT} ${JT}/include)

# zlib, as shipped in minizip
set(ZDIR ${ORE}/minizip/zlib)
add_library(pdf_zlib STATIC ${ZDIR}/adler32.c ${ZDIR}/compress.c ${ZDIR}/crc32.c ${ZDIR}/deflate.c
  ${ZDIR}/gzclose.c ${ZDIR}/gzlib.c ${ZDIR}/gzread.c ${ZDIR}/gzwrite.c ${ZDIR}/infback.c ${ZDIR}/inffast.c
  ${ZDIR}/inflate.c ${ZDIR}/inftrees.c ${ZDIR}/trees.c ${ZDIR}/uncompr.c ${ZDIR}/zutil.c)
target_include_directories(pdf_zlib PUBLIC ${ZDIR})
target_compile_definitions(pdf_zlib PRIVATE Z_HAVE_UNISTD_H)

# MuPDF + the EraPDF bridge
file(GLOB MU_PDF ${MU}/pdf/*.c)
file(GLOB MU_XPS ${MU}/xps/*.c)
file(GLOB MU_FITZ ${MU}/fitz/*.c)
list(REMOVE_ITEM MU_FITZ ${MU}/fitz/test-device.c ${MU}/fitz/tree.c)
add_executable(erapdf ${MU}/EraPdfMain.cpp ${MU}/EraPdfBridge.cpp ${MU}/MuPdfLinks.cpp ${MU}/MuPdfOutline.cpp
  ${MU}/MuPdfText.cpp ${MU}/MuPdfConfig.cpp ${MU}/MuPdfSearch.cpp ${MU}/EraPdfReflow.cpp ${MU}/EraPdfReflowText.cpp
  ${MU_PDF} ${MU}/pdf/js/pdf-js-none.c ${MU_XPS} ${MU_FITZ})
target_compile_definitions(erapdf PRIVATE AA_BITS=8 NDEBUG)
target_include_directories(erapdf PRIVATE ${MU}/include ${MU}/generated ${ORE}/orebridge/include
  ${ORE}/orecrop/include ${JT}/include ${JT}
  # EraPdfBridge.h includes <../erapdf/include/...>: any folder next to erapdf/ works.
  ${PDF}/jbig2dec)
target_compile_options(erapdf PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-include ${ENGINE}/compat/ore_prelude.h>)
target_link_libraries(erapdf PRIVATE pdf_orebridge orecrop pdf_freetype jpeg_turbo jbig2dec openjpeg pdf_zlib)
if(ANDROID)
  target_link_libraries(erapdf PRIVATE log)
  set_target_properties(erapdf PROPERTIES OUTPUT_NAME "erapdf" SUFFIX ".so" PREFIX "lib")
elseif(WIN32)
  # MinGW-w64 (build-windows.ps1): named pipes through the C runtime.
  set(WINCOMPAT ${ENGINE}/compat/windows)
  foreach(t pdf_orebridge erapdf orecrop)
    target_compile_options(${t} PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-include${WINCOMPAT}/ore_win.h>)
    target_include_directories(${t} PRIVATE ${ENGINE}/compat ${WINCOMPAT})
  endforeach()
  target_include_directories(openjpeg PRIVATE ${ENGINE}/compat)
  target_sources(erapdf PRIVATE ${WINCOMPAT}/win_init.c)
  target_link_options(erapdf PRIVATE -static -s)
else()
  if(CODICE_STATIC)
    target_link_options(erapdf PRIVATE -static -s)
  endif()
  foreach(t pdf_orebridge erapdf orecrop openjpeg)
    target_include_directories(${t} PRIVATE ${ENGINE}/compat)
  endforeach()
  find_package(Threads REQUIRED)
  target_link_libraries(erapdf PRIVATE Threads::Threads m)
endif()
