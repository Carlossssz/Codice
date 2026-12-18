/* Read-only mmap() for the few engine helpers that map a whole file
 * (indicUtils.cpp): the file is read into memory instead. */
#pragma once
#include <io.h>
#include <stdlib.h>
#include <sys/types.h>
#define PROT_READ 1
#define MAP_SHARED 1
#define MAP_PRIVATE 2
#define MAP_FAILED ((void*)-1)
static inline void* mmap(void* addr, size_t len, int prot, int flags, int fd, long off)
{
    (void)addr; (void)prot; (void)flags;
    char* buf = (char*)malloc(len + 1);
    if (!buf || _lseek(fd, off, SEEK_SET) < 0) { free(buf); return MAP_FAILED; }
    size_t got = 0;
    while (got < len) {
        int r = _read(fd, buf + got, (unsigned)(len - got));
        if (r <= 0) break;
        got += (size_t)r;
    }
    buf[got] = 0;
    return buf;
}
static inline int munmap(void* addr, size_t len) { (void)len; free(addr); return 0; }
