#ifndef ZABRA_STARK_H
#define ZABRA_STARK_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Derives the canonical 52-bit asset identifier for a denom string.
 * Returns UINT64_MAX on invalid UTF-8 input.
 */
uint64_t zabra_stark_asset_id(const uint8_t *denom, size_t denom_len);

/**
 * Computes a canonical 32-byte note commitment from (asset_id, amount, blinding16, owner_pk_hash32).
 * Returns 0 on success, non-zero on invalid input.
 */
int32_t zabra_stark_note_commitment(
    uint64_t asset_id,
    uint64_t amount,
    const uint8_t *blinding16,
    const uint8_t *owner_pk_hash32,
    uint8_t *out32
);

/**
 * Computes a domain-separated Merkle parent hash over two 32-byte canonical digests.
 * Returns 0 on success, non-zero on invalid input.
 */
int32_t zabra_stark_merkle_hash(
    const uint8_t *left32,
    const uint8_t *right32,
    uint8_t *out32
);

/**
 * Writes the canonical depth-16 empty Merkle tree root into out32.
 * Returns 0 on success.
 */
int32_t zabra_stark_zero_root(uint8_t *out32);

/**
 * Verifies a Winterfell BLAKE3 FRI STARK proof for a confidential transfer/unshield.
 * pub144 must be 144 bytes:
 *   merkle_root(32) || nullifier(32) || cm_out1(32) || cm_out2(32) ||
 *   public_unshield_u64_le(8) || asset_id_u64_le(8)
 * Returns 0 if and only if the proof is cryptographically valid.
 */
int32_t zabra_stark_verify_transfer(
    const uint8_t *pub144,
    size_t pub_len,
    const uint8_t *proof,
    size_t proof_len
);

#ifdef __cplusplus
}
#endif

#endif /* ZABRA_STARK_H */
