/* Force-included before every engine C++ source. Bionic's headers pull these
 * in transitively; glibc, MinGW and MSVC do not. */
#pragma once
#ifdef __cplusplus
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <sys/types.h>
/* Bionic and glibc declare this BSD alias; musl and MSVC may not. Repeating
 * an identical typedef is valid C++. */
typedef unsigned int uint;
#endif
