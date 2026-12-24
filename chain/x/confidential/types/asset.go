package types

import (
	"crypto/sha256"
	"encoding/binary"
)

const MaxAssetID = (uint64(1) << 52) - 1

// DeriveAssetID computes the canonical 52-bit asset identifier shared identically
// by Rust (`zabra-stark`), Go (`x/confidential`), and TypeScript (`@zabra/sdk`):
//
//	uint64_le(SHA-256("zabra/confidential/asset/v1:" || denom)[0..8]) & ((1<<52)-1)
func DeriveAssetID(denom string) uint64 {
	h := sha256.New()
	h.Write([]byte("zabra/confidential/asset/v1:"))
	h.Write([]byte(denom))
	sum := h.Sum(nil)
	return binary.LittleEndian.Uint64(sum[:8]) & MaxAssetID
}
