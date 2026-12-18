/* Force-included before every engine source in Windows builds (MinGW-w64,
 * made with Zig). The bridge talks over two Windows named pipes that the app
 * creates (\\.\pipe\...); the engine opens them with the C runtime's open(),
 * which in binary mode (win_init.c) behaves like a FIFO for read() and
 * write(). These are the POSIX calls MinGW lacks. */
#pragma once
#ifdef _WIN32
/* CoolReader includes <windows.h> on Windows (its Win32 drawing code uses
 * GDI). Include it first, once, and drop the macros that clash with engine
 * names (CRLog::ERROR, std::min).  */
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#undef ERROR
#include <io.h>
#include <fcntl.h>
#include <sys/types.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Writes to a pipe go straight to the reader: nothing to flush. */
static inline int fdatasync(int fd) { (void)fd; return 0; }
/* The engine only lowers its own priority when asked by ST_NICE_LEVEL. */
static inline int nice(int inc) { (void)inc; return 0; }
#ifdef __cplusplus
}
#endif
#endif
