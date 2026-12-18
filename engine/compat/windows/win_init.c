/* Windows builds: open every file in binary mode. The bridge reads and
 * writes raw bytes over pipes, and the engine reads books with open() and
 * fopen(); text mode would turn CR LF into LF and stop at Ctrl+Z. */
#include <fcntl.h>
#include <stdlib.h>

__attribute__((constructor)) static void codice_binary_mode(void)
{
    _set_fmode(_O_BINARY);
}
