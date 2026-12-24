package pqprivacy_test

import (
	"bytes"
	"testing"

	"github.com/zabra-network/zabra/chain/pkg/pqprivacy"
)

func TestSealOpenAndVoluntaryDisclosure(t *testing.T) {
	ownerPub, ownerPriv, err := pqprivacy.GenerateKEMKeyPair()
	if err != nil {
		t.Fatalf("owner keygen: %v", err)
	}
	merchantPub, merchantPriv, err := pqprivacy.GenerateKEMKeyPair()
	if err != nil {
		t.Fatalf("merchant keygen: %v", err)
	}
	auditorPub, auditorPriv, err := pqprivacy.GenerateKEMKeyPair()
	if err != nil {
		t.Fatalf("auditor keygen: %v", err)
	}
	_, evePriv, err := pqprivacy.GenerateKEMKeyPair()
	if err != nil {
		t.Fatalf("eve keygen: %v", err)
	}

	plaintext := []byte(`{"invoice":"inv-2026-0042","agent":"realm1agent...","service":"gpu-inference","amount_usd":"4.00"}`)

	env, err := pqprivacy.SealEnvelope(plaintext, map[string][]byte{
		"owner":    ownerPub,
		"merchant": merchantPub,
	})
	if err != nil {
		t.Fatalf("seal envelope: %v", err)
	}
	if bytes.Contains(env.Ciphertext, []byte("gpu-inference")) {
		t.Fatal("ciphertext leaked plaintext data")
	}

	// Owner can decrypt.
	gotOwner, err := pqprivacy.OpenEnvelope(env.Ciphertext, env.Nonce, env.Grants["owner"], ownerPriv)
	if err != nil || !bytes.Equal(gotOwner, plaintext) {
		t.Fatalf("owner decrypt mismatch: err=%v got=%q", err, gotOwner)
	}

	// Merchant can decrypt.
	gotMerchant, err := pqprivacy.OpenEnvelope(env.Ciphertext, env.Nonce, env.Grants["merchant"], merchantPriv)
	if err != nil || !bytes.Equal(gotMerchant, plaintext) {
		t.Fatalf("merchant decrypt mismatch: err=%v got=%q", err, gotMerchant)
	}

	// Unauthorized third party fails to decrypt using merchant's wrapped key.
	if _, err := pqprivacy.OpenEnvelope(env.Ciphertext, env.Nonce, env.Grants["merchant"], evePriv); err == nil {
		t.Fatal("expected unauthorized decrypt to fail")
	}

	// Voluntary disclosure to auditor without re-encrypting ciphertext.
	auditorGrant, err := pqprivacy.GrantDisclosure(env.DEK, auditorPub)
	if err != nil {
		t.Fatalf("grant disclosure: %v", err)
	}
	// Round-trip binary serialization used for on-chain storage.
	raw := pqprivacy.MarshalWrappedKey(auditorGrant)
	decoded, err := pqprivacy.UnmarshalWrappedKey(raw)
	if err != nil {
		t.Fatalf("unmarshal wrapped key: %v", err)
	}
	gotAuditor, err := pqprivacy.OpenEnvelope(env.Ciphertext, env.Nonce, decoded, auditorPriv)
	if err != nil || !bytes.Equal(gotAuditor, plaintext) {
		t.Fatalf("auditor decrypt mismatch: err=%v got=%q", err, gotAuditor)
	}
}
