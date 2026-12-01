/* A narrow raw-DEFLATE length wrapper around the pinned Node zlib sources. */
#include <limits.h>
#include <stddef.h>
#include <string.h>
#include "zlib.h"

int slop_node_deflate_length(const unsigned char *input, size_t size, size_t *length) {
    z_stream stream;
    unsigned char output[16384];
    size_t total = 0;
    int result;
    if (size > UINT_MAX || length == NULL) return -1;
    memset(&stream, 0, sizeof(stream));
    result = deflateInit2(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, -15, 8, Z_DEFAULT_STRATEGY);
    if (result != Z_OK) return -1;
    stream.next_in = (Bytef *)input;
    stream.avail_in = (uInt)size;
    do {
        stream.next_out = output;
        stream.avail_out = sizeof(output);
        result = deflate(&stream, Z_FINISH);
        if (result != Z_OK && result != Z_STREAM_END) {
            deflateEnd(&stream);
            return -1;
        }
        if (total > (size_t)-1 - (sizeof(output) - stream.avail_out)) {
            deflateEnd(&stream);
            return -1;
        }
        total += sizeof(output) - stream.avail_out;
    } while (result != Z_STREAM_END);
    if (deflateEnd(&stream) != Z_OK) return -1;
    *length = total;
    return 0;
}
