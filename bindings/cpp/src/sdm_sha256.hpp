#ifndef SDM_SHA256_INTERNAL_HPP
#define SDM_SHA256_INTERNAL_HPP

#include <cstddef>
#include <cstdint>

namespace sdm::detail {

void sha256_compute(const uint8_t* data, size_t len, uint8_t out_digest[32]) noexcept;
void sha256_to_hex(const uint8_t digest[32], char out_hex[65]) noexcept;

}  // namespace sdm::detail

#endif /* SDM_SHA256_INTERNAL_HPP */
