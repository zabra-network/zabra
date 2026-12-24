// Package starkverifier wraps the Rust Winterfell 0.13.1 post-quantum
// Poseidon2-Goldilocks (t=8, R_F=8, R_P=22) + 128-row ZK-blinded BLAKE3 FRI
// STARK prover/verifier library via CGO.
package starkverifier

/*
#cgo CFLAGS: -I${SRCDIR}/../../../crypto/zabra-stark/include
#cgo darwin LDFLAGS: ${SRCDIR}/../../../crypto/zabra-stark/target/release/libzabra_stark.a -lm -framework Security -framework CoreFoundation
#cgo linux LDFLAGS: ${SRCDIR}/../../../crypto/zabra-stark/target/release/libzabra_stark.a -lm -ldl -lpthread
#include "zabra_stark.h"
*/
import "C"

import (
	"encoding/binary"
	"errors"
	"fmt"
	"unsafe"
)

const (
	DigestSize      = 32
	BlindingSize    = 16
	PublicInputSize = 4*DigestSize + 8 + 8 // 144 bytes
	MerkleDepth     = 16
	MaxAmount       = (uint64(1) << 56) - 1
	MaxAssetID      = (uint64(1) << 52) - 1
)

var (
	ErrInvalidInput = errors.New("invalid starkverifier input")
	ErrInvalidProof = errors.New("STARK proof verification failed")
)

// AssetID derives the canonical 52-bit asset identifier for a denom string.
func AssetID(denom string) uint64 {
	bz := []byte(denom)
	if len(bz) == 0 {
		return uint64(C.zabra_stark_asset_id(nil, 0))
	}
	return uint64(C.zabra_stark_asset_id((*C.uint8_t)(unsafe.Pointer(&bz[0])), C.size_t(len(bz))))
}

// NoteCommitment computes the canonical 32-byte Poseidon2 commitment for a note.
func NoteCommitment(assetID, amount uint64, blinding, ownerPKHash []byte) ([]byte, error) {
	if assetID > MaxAssetID || amount > MaxAmount || len(blinding) != BlindingSize || len(ownerPKHash) != DigestSize {
		return nil, fmt.Errorf("%w: assetID<=2^52-1, amount<=2^56-1, blinding=16B, ownerPKHash=32B required", ErrInvalidInput)
	}
	out := make([]byte, DigestSize)
	rc := C.zabra_stark_note_commitment(
		C.uint64_t(assetID),
		C.uint64_t(amount),
		(*C.uint8_t)(unsafe.Pointer(&blinding[0])),
		(*C.uint8_t)(unsafe.Pointer(&ownerPKHash[0])),
		(*C.uint8_t)(unsafe.Pointer(&out[0])),
	)
	if rc != 0 {
		return nil, fmt.Errorf("%w: note commitment rejected (code=%d)", ErrInvalidInput, int(rc))
	}
	return out, nil
}

// MerkleHash computes the domain-separated parent hash over two 32-byte digests.
func MerkleHash(left, right []byte) ([]byte, error) {
	if len(left) != DigestSize || len(right) != DigestSize {
		return nil, fmt.Errorf("%w: left and right must be 32 bytes", ErrInvalidInput)
	}
	out := make([]byte, DigestSize)
	rc := C.zabra_stark_merkle_hash(
		(*C.uint8_t)(unsafe.Pointer(&left[0])),
		(*C.uint8_t)(unsafe.Pointer(&right[0])),
		(*C.uint8_t)(unsafe.Pointer(&out[0])),
	)
	if rc != 0 {
		return nil, fmt.Errorf("%w: merkle hash rejected (code=%d)", ErrInvalidInput, int(rc))
	}
	return out, nil
}

// EmptyMerkleRoot returns the canonical depth-16 empty Merkle tree root.
func EmptyMerkleRoot() ([]byte, error) {
	out := make([]byte, DigestSize)
	rc := C.zabra_stark_zero_root((*C.uint8_t)(unsafe.Pointer(&out[0])))
	if rc != 0 {
		return nil, fmt.Errorf("zero root failed (code=%d)", int(rc))
	}
	return out, nil
}

// VerifyTransferProof verifies a Winterfell BLAKE3 FRI STARK proof for a
// confidential transfer (`publicUnshield == 0`) or unshield (`publicUnshield > 0`)
// strictly bound to `assetID`.
func VerifyTransferProof(merkleRoot, nullifier, cmOut1, cmOut2 []byte, publicUnshield, assetID uint64, proof []byte) error {
	if len(merkleRoot) != DigestSize || len(nullifier) != DigestSize ||
		len(cmOut1) != DigestSize || len(cmOut2) != DigestSize ||
		publicUnshield > MaxAmount || assetID > MaxAssetID || len(proof) == 0 {
		return fmt.Errorf("%w: malformed public inputs or empty proof", ErrInvalidInput)
	}
	var pub [PublicInputSize]byte
	copy(pub[0:32], merkleRoot)
	copy(pub[32:64], nullifier)
	copy(pub[64:96], cmOut1)
	copy(pub[96:128], cmOut2)
	binary.LittleEndian.PutUint64(pub[128:136], publicUnshield)
	binary.LittleEndian.PutUint64(pub[136:144], assetID)

	rc := C.zabra_stark_verify_transfer(
		(*C.uint8_t)(unsafe.Pointer(&pub[0])),
		C.size_t(len(pub)),
		(*C.uint8_t)(unsafe.Pointer(&proof[0])),
		C.size_t(len(proof)),
	)
	if rc != 0 {
		return fmt.Errorf("%w (code=%d)", ErrInvalidProof, int(rc))
	}
	return nil
}
