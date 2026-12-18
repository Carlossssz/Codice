# Cross toolchain for the Windows engines: Zig's clang with MinGW-w64
# (x86_64-windows-gnu). build-windows.ps1 passes ZIG and LLVM_AR.
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR x86_64)
set(CMAKE_C_COMPILER "${ZIG}")
set(CMAKE_C_COMPILER_ARG1 "cc -target x86_64-windows-gnu")
set(CMAKE_CXX_COMPILER "${ZIG}")
set(CMAKE_CXX_COMPILER_ARG1 "c++ -target x86_64-windows-gnu")
set(CMAKE_AR "${LLVM_AR}" CACHE FILEPATH "" FORCE)
set(CMAKE_RANLIB "${LLVM_RANLIB}" CACHE FILEPATH "" FORCE)
set(CMAKE_RC_COMPILER "" CACHE FILEPATH "" FORCE)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
