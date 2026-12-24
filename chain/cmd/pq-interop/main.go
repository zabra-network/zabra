// Command pq-interop is a tiny JSON-over-stdio helper used by
// scripts/test_pq_interop.sh to prove byte-for-byte wire compatibility between
// Go's chain/pkg/pqprivacy (stdlib crypto/mlkem) and TypeScript @zabra/sdk.
package main

import (
	"crypto/mlkem"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"

	"github.com/zabra-network/zabra/chain/pkg/pqprivacy"
)

func main() {
	if len(os.Args) != 2 {
		fatalf("usage: pq-interop <keygen|seal-for|open>")
	}
	switch os.Args[1] {
	case "keygen":
		pub, dk, err := pqprivacy.GenerateKEMKeyPair()
		if err != nil {
			fatalf("keygen: %v", err)
		}
		writeJSON(map[string]string{
			"pubkey_hex": hex.EncodeToString(pub),
			"seed_hex":   hex.EncodeToString(dk.Bytes()),
		})
	case "seal-for":
		var req struct {
			PlaintextHex       string `json:"plaintext_hex"`
			RecipientPubKeyHex string `json:"recipient_pubkey_hex"`
		}
		readJSON(&req)
		pt := mustHex("plaintext_hex", req.PlaintextHex)
		pub := mustHex("recipient_pubkey_hex", req.RecipientPubKeyHex)
		env, err := pqprivacy.SealEnvelope(pt, map[string][]byte{"ts": pub})
		if err != nil {
			fatalf("seal-for: %v", err)
		}
		writeJSON(map[string]string{
			"ciphertext_hex":   hex.EncodeToString(env.Ciphertext),
			"nonce_hex":        hex.EncodeToString(env.Nonce),
			"payload_hash_hex": hex.EncodeToString(env.PayloadHash[:]),
			"wrapped_key_hex":  hex.EncodeToString(pqprivacy.MarshalWrappedKey(env.Grants["ts"])),
		})
	case "open":
		var req struct {
			SeedHex       string `json:"seed_hex"`
			CiphertextHex string `json:"ciphertext_hex"`
			NonceHex      string `json:"nonce_hex"`
			WrappedKeyHex string `json:"wrapped_key_hex"`
		}
		readJSON(&req)
		seed := mustHex("seed_hex", req.SeedHex)
		ct := mustHex("ciphertext_hex", req.CiphertextHex)
		nonce := mustHex("nonce_hex", req.NonceHex)
		wkBytes := mustHex("wrapped_key_hex", req.WrappedKeyHex)

		dk, err := mlkem.NewDecapsulationKey768(seed)
		if err != nil {
			fatalf("new decapsulation key: %v", err)
		}
		wk, err := pqprivacy.UnmarshalWrappedKey(wkBytes)
		if err != nil {
			fatalf("unmarshal wrapped key: %v", err)
		}
		pt, err := pqprivacy.OpenEnvelope(ct, nonce, wk, dk)
		if err != nil {
			fatalf("open envelope: %v", err)
		}
		writeJSON(map[string]string{
			"plaintext_hex": hex.EncodeToString(pt),
		})
	default:
		fatalf("unknown command %q (want keygen|seal-for|open)", os.Args[1])
	}
}

func readJSON(v any) {
	if err := json.NewDecoder(os.Stdin).Decode(v); err != nil {
		fatalf("decode stdin json: %v", err)
	}
}

func writeJSON(v any) {
	if err := json.NewEncoder(os.Stdout).Encode(v); err != nil {
		fatalf("encode stdout json: %v", err)
	}
}

func mustHex(name, s string) []byte {
	bz, err := hex.DecodeString(s)
	if err != nil {
		fatalf("invalid hex for %s: %v", name, err)
	}
	return bz
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "pq-interop: "+format+"\n", args...)
	os.Exit(1)
}
