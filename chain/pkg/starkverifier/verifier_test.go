package starkverifier_test

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/zabra-network/zabra/chain/pkg/starkverifier"
)

func TestCGOHashAndRejectInvalidProof(t *testing.T) {
	root, err := starkverifier.EmptyMerkleRoot()
	if err != nil {
		t.Fatalf("EmptyMerkleRoot: %v", err)
	}
	if len(root) != 32 {
		t.Fatalf("expected 32-byte root, got %d", len(root))
	}

	uzbrID := starkverifier.AssetID("uzbr")
	uusdcID := starkverifier.AssetID("uusdc")
	if uzbrID == uusdcID {
		t.Fatal("asset IDs for uzbr and uusdc must differ")
	}

	pk := make([]byte, 32)
	blinding := make([]byte, 16)
	cm, err := starkverifier.NoteCommitment(uzbrID, 5_000_000, blinding, pk)
	if err != nil {
		t.Fatalf("NoteCommitment: %v", err)
	}
	cmUSDC, err := starkverifier.NoteCommitment(uusdcID, 5_000_000, blinding, pk)
	if err != nil {
		t.Fatalf("NoteCommitment(uusdc): %v", err)
	}
	if bytes.Equal(cm, cmUSDC) {
		t.Fatal("commitments must differ across asset IDs")
	}
	parent, err := starkverifier.MerkleHash(cm, root)
	if err != nil {
		t.Fatalf("MerkleHash: %v", err)
	}
	if bytes.Equal(parent, root) {
		t.Fatal("merkle hash must differ from input root")
	}

	// Reject malformed/forged proof bytes.
	if err := starkverifier.VerifyTransferProof(root, cm, cm, cm, 0, uzbrID, []byte("not-a-valid-stark-proof")); err == nil {
		t.Fatal("expected bogus STARK proof to be rejected")
	}
}

func TestCGOVerifiesRealCLIProof(t *testing.T) {
	cli := filepath.Join("..", "..", "..", "build", "zabra-stark-cli")
	skHex := hex.EncodeToString(bytes.Repeat([]byte{1}, 16))
	pkOut, err := exec.Command(cli, "derive-pk", skHex).Output()
	if err != nil {
		t.Fatalf("derive-pk: %v", err)
	}
	var pkResp struct {
		OwnerPKHashHex string `json:"owner_pk_hash_hex"`
	}
	if err := json.Unmarshal(pkOut, &pkResp); err != nil {
		t.Fatalf("unmarshal pk: %v", err)
	}

	zeros := make([]string, starkverifier.MerkleDepth)
	h := make([]byte, 32)
	for i := 0; i < starkverifier.MerkleDepth; i++ {
		zeros[i] = hex.EncodeToString(h)
		next, err := starkverifier.MerkleHash(h, h)
		if err != nil {
			t.Fatalf("MerkleHash level %d: %v", i, err)
		}
		h = next
	}

	inp := map[string]any{
		"sk_hex":                 skHex,
		"amount_in":              5_000_000,
		"blinding_in_hex":        hex.EncodeToString(bytes.Repeat([]byte{2}, 16)),
		"merkle_path":            zeros,
		"leaf_index":             0,
		"amount_out1":            3_000_000,
		"blinding_out1_hex":      hex.EncodeToString(bytes.Repeat([]byte{3}, 16)),
		"recipient1_pk_hash_hex": pkResp.OwnerPKHashHex,
		"amount_out2":            2_000_000,
		"blinding_out2_hex":      hex.EncodeToString(bytes.Repeat([]byte{4}, 16)),
		"recipient2_pk_hash_hex": pkResp.OwnerPKHashHex,
		"public_unshield":        0,
		"denom":                  "uusdc",
	}
	inpBz, _ := json.Marshal(inp)
	cmd := exec.Command(cli, "prove")
	cmd.Stdin = bytes.NewReader(inpBz)
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("cli prove: %v", err)
	}
	var resp struct {
		MerkleRootHex string `json:"merkle_root_hex"`
		NullifierHex  string `json:"nullifier_hex"`
		CmOut1Hex     string `json:"cm_out1_hex"`
		CmOut2Hex     string `json:"cm_out2_hex"`
		AssetID       uint64 `json:"asset_id"`
		ProofHex      string `json:"proof_hex"`
	}
	if err := json.Unmarshal(out, &resp); err != nil {
		t.Fatalf("unmarshal prove: %v", err)
	}

	uusdcID := starkverifier.AssetID("uusdc")
	uzbrID := starkverifier.AssetID("uzbr")
	if resp.AssetID != uusdcID {
		t.Fatalf("expected CLI asset_id %d, got %d", uusdcID, resp.AssetID)
	}

	root, _ := hex.DecodeString(resp.MerkleRootHex)
	nf, _ := hex.DecodeString(resp.NullifierHex)
	out1, _ := hex.DecodeString(resp.CmOut1Hex)
	out2, _ := hex.DecodeString(resp.CmOut2Hex)
	proof, _ := hex.DecodeString(resp.ProofHex)

	if err := starkverifier.VerifyTransferProof(root, nf, out1, out2, 0, uusdcID, proof); err != nil {
		t.Fatalf("expected valid CLI STARK proof to pass CGO verifier: %v", err)
	}
	// Cross-asset replay MUST fail.
	if err := starkverifier.VerifyTransferProof(root, nf, out1, out2, 0, uzbrID, proof); err == nil {
		t.Fatal("expected uusdc proof verified under uzbr asset_id to fail")
	}
	// Flip 1 byte and verify rejection.
	proof[len(proof)/2] ^= 0x01
	if err := starkverifier.VerifyTransferProof(root, nf, out1, out2, 0, uusdcID, proof); err == nil {
		t.Fatal("expected tampered proof to fail CGO verifier")
	}
}
