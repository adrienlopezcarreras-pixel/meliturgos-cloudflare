#pragma once
#include <cstddef>
#include <cstdint>

// A mount error alone cannot distinguish a new partition from damaged data.
// Only a readable, entirely erased FAT partition may be initialized.
template<class Read>
bool mel_storage_erased(std::size_t size, Read read) {
    if (!size) return false;
    uint8_t bytes[512];
    for (std::size_t pos = 0; pos < size;) {
        const auto n = size - pos < sizeof(bytes) ? size - pos : sizeof(bytes);
        if (!read(pos, bytes, n)) return false;
        for (std::size_t i = 0; i < n; ++i) if (bytes[i] != 0xff) return false;
        pos += n;
    }
    return true;
}
