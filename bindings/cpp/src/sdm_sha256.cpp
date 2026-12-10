#include "sdm_sha256.hpp"

#include <array>
#include <cstring>

namespace sdm::detail {
namespace {

constexpr uint32_t kRoundConstants[64] = {
    0x428a2f98U, 0x71374491U, 0xb5c0fbcfU, 0xe9b5dba5U, 0x3956c25bU, 0x59f111f1U, 0x923f82a4U, 0xab1c5ed5U,
    0xd807aa98U, 0x12835b01U, 0x243185beU, 0x550c7dc3U, 0x72be5d74U, 0x80deb1feU, 0x9bdc06a7U, 0xc19bf174U,
    0xe49b69c1U, 0xefbe4786U, 0x0fc19dc6U, 0x240ca1ccU, 0x2de92c6fU, 0x4a7484aaU, 0x5cb0a9dcU, 0x76f988daU,
    0x983e5152U, 0xa831c66dU, 0xb00327c8U, 0xbf597fc7U, 0xc6e00bf3U, 0xd5a79147U, 0x06ca6351U, 0x14292967U,
    0x27b70a85U, 0x2e1b2138U, 0x4d2c6dfcU, 0x53380d13U, 0x650a7354U, 0x766a0abbU, 0x81c2c92eU, 0x92722c85U,
    0xa2bfe8a1U, 0xa81a664bU, 0xc24b8b70U, 0xc76c51a3U, 0xd192e819U, 0xd6990624U, 0xf40e3585U, 0x106aa070U,
    0x19a4c116U, 0x1e376c08U, 0x2748774cU, 0x34b0bcb5U, 0x391c0cb3U, 0x4ed8aa4aU, 0x5b9cca4fU, 0x682e6ff3U,
    0x748f82eeU, 0x78a5636fU, 0x84c87814U, 0x8cc70208U, 0x90befffaU, 0xa4506cebU, 0xbef9a3f7U, 0xc67178f2U,
};

inline uint32_t rotr(uint32_t x, uint32_t n) noexcept {
  return (x >> n) | (x << (32U - n));
}

inline uint32_t read_be32(const uint8_t* p) noexcept {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

void compress_block(uint32_t state[8], const uint8_t block[64]) noexcept {
  uint32_t w[64];
  for (size_t i = 0; i < 16; ++i) {
    w[i] = read_be32(block + i * 4);
  }
  for (size_t i = 16; i < 64; ++i) {
    const uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
    const uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }

  uint32_t a = state[0];
  uint32_t b = state[1];
  uint32_t c = state[2];
  uint32_t d = state[3];
  uint32_t e = state[4];
  uint32_t f = state[5];
  uint32_t g = state[6];
  uint32_t h = state[7];

  for (size_t i = 0; i < 64; ++i) {
    const uint32_t s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const uint32_t ch = (e & f) ^ ((~e) & g);
    const uint32_t temp1 = h + s1 + ch + kRoundConstants[i] + w[i];
    const uint32_t s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    const uint32_t temp2 = s0 + maj;

    h = g;
    g = f;
    f = e;
    e = d + temp1;
    d = c;
    c = b;
    b = a;
    a = temp1 + temp2;
  }

  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
  state[4] += e;
  state[5] += f;
  state[6] += g;
  state[7] += h;
}

}  // namespace

void sha256_compute(const uint8_t* data, size_t len, uint8_t out_digest[32]) noexcept {
  uint32_t state[8] = {
      0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U, 0xa54ff53aU,
      0x510e527fU, 0x9b05688cU, 0x1f83d9abU, 0x5be0cd19U,
  };

  size_t offset = 0;
  while (len - offset >= 64) {
    compress_block(state, data + offset);
    offset += 64;
  }

  uint8_t tail[128];
  std::memset(tail, 0, sizeof(tail));
  const size_t rem = len - offset;
  if (rem > 0 && data != nullptr) {
    std::memcpy(tail, data + offset, rem);
  }
  tail[rem] = 0x80U;

  const size_t pad_len = (rem < 56) ? 64 : 128;
  const uint64_t bit_len = static_cast<uint64_t>(len) * 8ULL;
  for (size_t i = 0; i < 8; ++i) {
    tail[pad_len - 1 - i] = static_cast<uint8_t>((bit_len >> (i * 8)) & 0xFFU);
  }

  compress_block(state, tail);
  if (pad_len == 128) {
    compress_block(state, tail + 64);
  }

  for (size_t i = 0; i < 8; ++i) {
    out_digest[i * 4 + 0] = static_cast<uint8_t>((state[i] >> 24) & 0xFFU);
    out_digest[i * 4 + 1] = static_cast<uint8_t>((state[i] >> 16) & 0xFFU);
    out_digest[i * 4 + 2] = static_cast<uint8_t>((state[i] >> 8) & 0xFFU);
    out_digest[i * 4 + 3] = static_cast<uint8_t>(state[i] & 0xFFU);
  }
}

void sha256_to_hex(const uint8_t digest[32], char out_hex[65]) noexcept {
  static constexpr char kHex[] = "0123456789abcdef";
  for (size_t i = 0; i < 32; ++i) {
    out_hex[i * 2] = kHex[(digest[i] >> 4) & 0x0FU];
    out_hex[i * 2 + 1] = kHex[digest[i] & 0x0FU];
  }
  out_hex[64] = '\0';
}

}  // namespace sdm::detail
