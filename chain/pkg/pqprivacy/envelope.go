// Package pqprivacy implements post-quantum confidential envelopes and
// voluntary selective disclosure using exclusively Go standard library NIST
// primitives:
//   - ML-KEM-768 (NIST FIPS 203) for key encapsulation
//   - AES-256-GCM for authenticated payload encryption
//   - SHA-256 (NIST FIPS 180-4) for on-chain commitment hashes
package pqprivacy

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
)

const (
	// DEKSize is the AES-256 data encryption key length in bytes.
	DEKSize = 32
	// NonceSize is the AES-GCM standard 96-bit nonce length in bytes.
	NonceSize = 12
	// MLKEM768PubKeySize is the NIST FIPS 203 ML-KEM-768 encapsulation key size.
	MLKEM768PubKeySize = mlkem.EncapsulationKeySize768
	// MLKEM768CiphertextSize is the NIST FIPS 203 ML-KEM-768 ciphertext size.
	MLKEM768CiphertextSize = mlkem.CiphertextSize768
)

var (
	ErrInvalidPubKey     = errors.New("invalid ML-KEM-768 encapsulation key")
	ErrInvalidWrappedKey = errors.New("invalid wrapped DEK envelope")
	ErrDecryptFailed     = errors.New("failed to decrypt envelope")
)

// WrappedKey binds an ML-KEM-768 ciphertext to an AES-256-GCM wrapped DEK.
// Sharing this compact struct lets an owner grant voluntary disclosure to an
// auditor or regulator without re-encrypting historical payload data.
type WrappedKey struct {
	KEMCiphertext []byte `json:"kem_ciphertext"`
	KeyNonce      []byte `json:"key_nonce"`
	EncryptedDEK  []byte `json:"encrypted_dek"`
}

// Envelope holds a single encrypted payload alongside per-recipient wrapped DEKs.
type Envelope struct {
	Ciphertext  []byte                `json:"ciphertext"`
	Nonce       []byte                `json:"nonce"`
	PayloadHash [sha256.Size]byte     `json:"payload_hash"`
	Grants      map[string]WrappedKey `json:"grants"`
	// DEK is returned in memory to the caller so future voluntary disclosure
	// grants can be issued without re-encrypting Ciphertext. Callers MUST NOT
	// persist or publish DEK in plaintext.
	DEK []byte `json:"-"`
}

// GenerateKEMKeyPair generates a fresh NIST FIPS 203 ML-KEM-768 key pair.
func GenerateKEMKeyPair() ([]byte, *mlkem.DecapsulationKey768, error) {
	dk, err := mlkem.GenerateKey768()
	if err != nil {
		return nil, nil, fmt.Errorf("mlkem generate key: %w", err)
	}
	return dk.EncapsulationKey().Bytes(), dk, nil
}

// SealEnvelope encrypts plaintext once with a random AES-256-GCM DEK and
// encapsulates that DEK for every recipient's ML-KEM-768 public key.
func SealEnvelope(plaintext []byte, recipients map[string][]byte) (*Envelope, error) {
	if len(recipients) == 0 {
		return nil, errors.New("at least one recipient ML-KEM-768 public key is required")
	}

	dek := make([]byte, DEKSize)
	if _, err := io.ReadFull(rand.Reader, dek); err != nil {
		return nil, fmt.Errorf("generate DEK: %w", err)
	}

	ciphertext, nonce, err := sealAESGCM(dek, plaintext)
	if err != nil {
		return nil, err
	}

	grants := make(map[string]WrappedKey, len(recipients))
	for id, pubKeyBytes := range recipients {
		wk, err := GrantDisclosure(dek, pubKeyBytes)
		if err != nil {
			return nil, fmt.Errorf("wrap key for recipient %q: %w", id, err)
		}
		grants[id] = wk
	}

	return &Envelope{
		Ciphertext:  ciphertext,
		Nonce:       nonce,
		PayloadHash: sha256.Sum256(ciphertext),
		Grants:      grants,
		DEK:         dek,
	}, nil
}

// GrantDisclosure wraps an existing payload DEK for a new grantee's
// ML-KEM-768 public key. This enables voluntary selective disclosure to an
// auditor, counterparty, or regulator without touching the original ciphertext.
func GrantDisclosure(dek []byte, recipientPubKey []byte) (WrappedKey, error) {
	if len(dek) != DEKSize {
		return WrappedKey{}, fmt.Errorf("invalid DEK length: got %d, want %d", len(dek), DEKSize)
	}
	if len(recipientPubKey) != MLKEM768PubKeySize {
		return WrappedKey{}, fmt.Errorf("%w: got %d bytes, want %d", ErrInvalidPubKey, len(recipientPubKey), MLKEM768PubKeySize)
	}

	ek, err := mlkem.NewEncapsulationKey768(recipientPubKey)
	if err != nil {
		return WrappedKey{}, fmt.Errorf("%w: %v", ErrInvalidPubKey, err)
	}

	sharedSecret, kemCT := ek.Encapsulate()
	kek := deriveKEK(sharedSecret)
	encDEK, keyNonce, err := sealAESGCM(kek, dek)
	if err != nil {
		return WrappedKey{}, err
	}

	return WrappedKey{
		KEMCiphertext: kemCT,
		KeyNonce:      keyNonce,
		EncryptedDEK:  encDEK,
	}, nil
}

// OpenEnvelope decapsulates the DEK using the grantee's ML-KEM-768 private key
// and decrypts and authenticates the envelope payload.
func OpenEnvelope(ciphertext, nonce []byte, grant WrappedKey, dk *mlkem.DecapsulationKey768) ([]byte, error) {
	if dk == nil {
		return nil, errors.New("decapsulation key is nil")
	}
	if len(grant.KEMCiphertext) != MLKEM768CiphertextSize || len(grant.KeyNonce) != NonceSize || len(grant.EncryptedDEK) == 0 {
		return nil, ErrInvalidWrappedKey
	}

	sharedSecret, err := dk.Decapsulate(grant.KEMCiphertext)
	if err != nil {
		return nil, fmt.Errorf("%w: decapsulate failed", ErrDecryptFailed)
	}

	kek := deriveKEK(sharedSecret)
	dek, err := openAESGCM(kek, grant.KeyNonce, grant.EncryptedDEK)
	if err != nil {
		return nil, fmt.Errorf("%w: unwrap DEK failed", ErrDecryptFailed)
	}

	plaintext, err := openAESGCM(dek, nonce, ciphertext)
	if err != nil {
		return nil, fmt.Errorf("%w: payload auth failed", ErrDecryptFailed)
	}

	return plaintext, nil
}

// MarshalWrappedKey serializes a WrappedKey into a flat binary blob suitable
// for compact on-chain storage in x/disclosure.
func MarshalWrappedKey(wk WrappedKey) []byte {
	out := make([]byte, 0, len(wk.KEMCiphertext)+len(wk.KeyNonce)+len(wk.EncryptedDEK))
	out = append(out, wk.KEMCiphertext...)
	out = append(out, wk.KeyNonce...)
	out = append(out, wk.EncryptedDEK...)
	return out
}

// UnmarshalWrappedKey reverses MarshalWrappedKey.
func UnmarshalWrappedKey(bz []byte) (WrappedKey, error) {
	minLen := MLKEM768CiphertextSize + NonceSize + 16
	if len(bz) < minLen {
		return WrappedKey{}, ErrInvalidWrappedKey
	}
	return WrappedKey{
		KEMCiphertext: append([]byte(nil), bz[:MLKEM768CiphertextSize]...),
		KeyNonce:      append([]byte(nil), bz[MLKEM768CiphertextSize:MLKEM768CiphertextSize+NonceSize]...),
		EncryptedDEK:  append([]byte(nil), bz[MLKEM768CiphertextSize+NonceSize:]...),
	}, nil
}

func deriveKEK(sharedSecret []byte) []byte {
	h := sha256.New()
	h.Write([]byte("zabra/pqprivacy/mlkem768/v1"))
	h.Write(sharedSecret)
	return h.Sum(nil)
}

func sealAESGCM(key, plaintext []byte) (ciphertext, nonce []byte, err error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, err
	}
	nonce = make([]byte, NonceSize)
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, nil, err
	}
	ciphertext = gcm.Seal(nil, nonce, plaintext, nil)
	return ciphertext, nonce, nil
}

func openAESGCM(key, nonce, ciphertext []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, nonce, ciphertext, nil)
}
