package keeper_test

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"testing"

	"cosmossdk.io/math"

	"github.com/cosmos/cosmos-sdk/codec"
	cdctypes "github.com/cosmos/cosmos-sdk/codec/types"
	"github.com/cosmos/cosmos-sdk/runtime"
	storetypes "github.com/cosmos/cosmos-sdk/store/v2/types"
	"github.com/cosmos/cosmos-sdk/testutil"
	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/pkg/starkverifier"
	"github.com/zabra-network/zabra/chain/x/confidential/keeper"
	"github.com/zabra-network/zabra/chain/x/confidential/types"
)

type mockBank struct {
	balances map[string]map[string]math.Int
	supply   map[string]math.Int
	modAddr  sdk.AccAddress
}

func newMockBank(uzbrSupply, uusdcSupply math.Int) *mockBank {
	return &mockBank{
		balances: make(map[string]map[string]math.Int),
		supply: map[string]math.Int{
			"uzbr":  uzbrSupply,
			"uusdc": uusdcSupply,
		},
		modAddr: sdk.AccAddress(bytes.Repeat([]byte{0x42}, 20)),
	}
}

func (m *mockBank) GetModuleAddress(_ string) sdk.AccAddress { return m.modAddr }
func (m *mockBank) GetSupply(_ context.Context, denom string) sdk.Coin {
	v, ok := m.supply[denom]
	if !ok {
		return sdk.NewCoin(denom, math.ZeroInt())
	}
	return sdk.NewCoin(denom, v)
}
func (m *mockBank) bal(addr, denom string) math.Int {
	if m.balances[addr] == nil {
		return math.ZeroInt()
	}
	v, ok := m.balances[addr][denom]
	if !ok {
		return math.ZeroInt()
	}
	return v
}
func (m *mockBank) setBal(addr, denom string, amt math.Int) {
	if m.balances[addr] == nil {
		m.balances[addr] = make(map[string]math.Int)
	}
	m.balances[addr][denom] = amt
}
func (m *mockBank) GetBalance(_ context.Context, addr sdk.AccAddress, denom string) sdk.Coin {
	return sdk.NewCoin(denom, m.bal(addr.String(), denom))
}
func (m *mockBank) SendCoinsFromAccountToModule(_ context.Context, sender sdk.AccAddress, _ string, amt sdk.Coins) error {
	for _, c := range amt {
		cur := m.bal(sender.String(), c.Denom)
		if cur.LT(c.Amount) {
			return types.ErrInvalidAmount
		}
		m.setBal(sender.String(), c.Denom, cur.Sub(c.Amount))
		m.setBal(m.modAddr.String(), c.Denom, m.bal(m.modAddr.String(), c.Denom).Add(c.Amount))
	}
	return nil
}
func (m *mockBank) SendCoinsFromModuleToAccount(_ context.Context, _ string, recip sdk.AccAddress, amt sdk.Coins) error {
	for _, c := range amt {
		cur := m.bal(m.modAddr.String(), c.Denom)
		if cur.LT(c.Amount) {
			return types.ErrTurnstileViolation
		}
		m.setBal(m.modAddr.String(), c.Denom, cur.Sub(c.Amount))
		m.setBal(recip.String(), c.Denom, m.bal(recip.String(), c.Denom).Add(c.Amount))
	}
	return nil
}

func setupKeeper(t *testing.T) (sdk.Context, keeper.Keeper, *mockBank, string, string) {
	t.Helper()
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_conf")).Ctx
	ctx = ctx.WithBlockHeight(1)
	ir := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(ir)
	cdc := codec.NewProtoCodec(ir)

	authority := sdk.AccAddress(bytes.Repeat([]byte{0x01}, 20)).String()
	guardian := sdk.AccAddress(bytes.Repeat([]byte{0x02}, 20)).String()
	bank := newMockBank(math.NewInt(100_000_000_000), math.NewInt(500_000_000_000))

	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), authority, bank, bank)
	gs := types.DefaultGenesis()
	gs.Params.Guardians = []string{guardian}
	gs.Params.SupportedAssets = []types.AssetConfig{
		{
			Denom:               "uzbr",
			AssetId:             types.DeriveAssetID("uzbr"),
			MaxOutflowPerWindow: math.NewInt(3_000_000),
			OutflowWindowBlocks: 10,
			MaxPerBlockMint:     math.NewInt(1_000_000),
			TrackMintCap:        true,
		},
		{
			Denom:               "uusdc",
			AssetId:             types.DeriveAssetID("uusdc"),
			MaxOutflowPerWindow: math.NewInt(20_000_000),
			OutflowWindowBlocks: 10,
			MaxPerBlockMint:     math.ZeroInt(),
			TrackMintCap:        false,
		},
	}
	if err := keeper.InitGenesis(ctx, k, *gs); err != nil {
		t.Fatalf("InitGenesis: %v", err)
	}
	return ctx, k, bank, authority, guardian
}

func runCLIProve(t *testing.T, inp map[string]any) (root, nf, out1, out2, proof []byte) {
	t.Helper()
	cli := filepath.Join("..", "..", "..", "..", "build", "zabra-stark-cli")
	bz, _ := json.Marshal(inp)
	cmd := exec.Command(cli, "prove")
	cmd.Stdin = bytes.NewReader(bz)
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("zabra-stark-cli prove failed: %v", err)
	}
	var resp struct {
		MerkleRootHex string `json:"merkle_root_hex"`
		NullifierHex  string `json:"nullifier_hex"`
		CmOut1Hex     string `json:"cm_out1_hex"`
		CmOut2Hex     string `json:"cm_out2_hex"`
		ProofHex      string `json:"proof_hex"`
	}
	if err := json.Unmarshal(out, &resp); err != nil {
		t.Fatalf("unmarshal prove output: %v", err)
	}
	root, _ = hex.DecodeString(resp.MerkleRootHex)
	nf, _ = hex.DecodeString(resp.NullifierHex)
	out1, _ = hex.DecodeString(resp.CmOut1Hex)
	out2, _ = hex.DecodeString(resp.CmOut2Hex)
	proof, _ = hex.DecodeString(resp.ProofHex)
	return
}

func derivePKHex(t *testing.T, sk []byte) string {
	t.Helper()
	cli := filepath.Join("..", "..", "..", "..", "build", "zabra-stark-cli")
	out, err := exec.Command(cli, "derive-pk", hex.EncodeToString(sk)).Output()
	if err != nil {
		t.Fatalf("derive-pk: %v", err)
	}
	var resp struct {
		OwnerPKHashHex string `json:"owner_pk_hash_hex"`
	}
	_ = json.Unmarshal(out, &resp)
	return resp.OwnerPKHashHex
}

func TestAssetIDParityAcrossGoAndRust(t *testing.T) {
	for _, denom := range []string{"uzbr", "uusdc", "ueurc"} {
		goID := types.DeriveAssetID(denom)
		rustID := starkverifier.AssetID(denom)
		if goID != rustID {
			t.Fatalf("asset_id mismatch for %q: go=%d rust=%d", denom, goID, rustID)
		}
	}
}

func TestShieldTransferUnshieldAndAudit(t *testing.T) {
	ctx, k, bank, authority, guardian := setupKeeper(t)
	ms := keeper.NewMsgServerImpl(k)

	alice := sdk.AccAddress(bytes.Repeat([]byte{0x11}, 20))
	bob := sdk.AccAddress(bytes.Repeat([]byte{0x12}, 20))
	bank.setBal(alice.String(), "uzbr", math.NewInt(10_000_000))
	bank.setBal(alice.String(), "uusdc", math.NewInt(50_000_000))

	skAlice := bytes.Repeat([]byte{0xaa}, 16)
	skBob := bytes.Repeat([]byte{0xbb}, 16)
	pkAliceHex := derivePKHex(t, skAlice)
	pkBobHex := derivePKHex(t, skBob)
	pkAlice, _ := hex.DecodeString(pkAliceHex)
	bIn := bytes.Repeat([]byte{0x05}, 16)

	// 1. Shield 5 ZBR for Alice
	sRes, err := ms.Shield(ctx, &types.MsgShield{
		Sender: alice.String(), AmountUzbr: 5_000_000, Blinding: bIn, OwnerPkHash: pkAlice, Denom: "uzbr",
	})
	if err != nil {
		t.Fatalf("Shield uzbr: %v", err)
	}
	if sRes.LeafIndex != 0 {
		t.Fatalf("expected leaf_index 0, got %d", sRes.LeafIndex)
	}

	// 2. Shield 25 USDC for Alice in the isolated uusdc pool (also leaf_index 0!)
	bUSDC := bytes.Repeat([]byte{0x55}, 16)
	uShield, err := ms.Shield(ctx, &types.MsgShield{
		Sender: alice.String(), AmountUzbr: 25_000_000, Blinding: bUSDC, OwnerPkHash: pkAlice, Denom: "uusdc",
	})
	if err != nil {
		t.Fatalf("Shield uusdc: %v", err)
	}
	if uShield.LeafIndex != 0 {
		t.Fatalf("expected isolated uusdc pool leaf_index 0, got %d", uShield.LeafIndex)
	}

	// Unsupported denom MUST fail.
	if _, err := ms.Shield(ctx, &types.MsgShield{
		Sender: alice.String(), AmountUzbr: 1_000_000, Blinding: bUSDC, OwnerPkHash: pkAlice, Denom: "ufoo",
	}); err == nil {
		t.Fatal("expected unsupported asset denom to fail")
	}

	// 3. Build real STARK proof for uzbr transfer (3 ZBR to Bob, 2 ZBR change to Alice)
	_, siblings, _, err := k.GetMerklePathForDenom(ctx, "uzbr", 0)
	if err != nil {
		t.Fatalf("GetMerklePath(uzbr, 0): %v", err)
	}
	sibHex := make([]string, len(siblings))
	for i, s := range siblings {
		sibHex[i] = hex.EncodeToString(s)
	}
	bOut1 := bytes.Repeat([]byte{0x06}, 16)
	bOut2 := bytes.Repeat([]byte{0x07}, 16)
	root, nf, out1, out2, proof := runCLIProve(t, map[string]any{
		"sk_hex": hex.EncodeToString(skAlice), "amount_in": 5_000_000, "blinding_in_hex": hex.EncodeToString(bIn),
		"merkle_path": sibHex, "leaf_index": 0, "amount_out1": 3_000_000, "blinding_out1_hex": hex.EncodeToString(bOut1),
		"recipient1_pk_hash_hex": pkBobHex, "amount_out2": 2_000_000, "blinding_out2_hex": hex.EncodeToString(bOut2),
		"recipient2_pk_hash_hex": pkAliceHex, "public_unshield": 0, "denom": "uzbr",
	})

	// Tampered proof MUST fail
	badProof := append([]byte(nil), proof...)
	badProof[len(badProof)/2] ^= 0x01
	if _, err := ms.ConfidentialTransfer(ctx, &types.MsgConfidentialTransfer{
		Sender: alice.String(), MerkleRoot: root, Nullifier: nf, CmOut1: out1, CmOut2: out2, StarkProof: badProof, Denom: "uzbr",
	}); err == nil {
		t.Fatal("expected tampered STARK proof to fail")
	}

	// Cross-asset replay: uzbr proof into uusdc pool MUST fail!
	if _, err := ms.ConfidentialTransfer(ctx, &types.MsgConfidentialTransfer{
		Sender: alice.String(), MerkleRoot: root, Nullifier: nf, CmOut1: out1, CmOut2: out2, StarkProof: proof, Denom: "uusdc",
	}); err == nil {
		t.Fatal("expected cross-asset replay (uzbr proof in uusdc pool) to fail")
	}

	// Valid uzbr transfer succeeds
	tRes, err := ms.ConfidentialTransfer(ctx, &types.MsgConfidentialTransfer{
		Sender: alice.String(), MerkleRoot: root, Nullifier: nf, CmOut1: out1, CmOut2: out2, StarkProof: proof, Denom: "uzbr",
	})
	if err != nil {
		t.Fatalf("ConfidentialTransfer(uzbr): %v", err)
	}
	if tRes.LeafIndex_1 != 1 || tRes.LeafIndex_2 != 2 {
		t.Fatalf("unexpected output indices: %d, %d", tRes.LeafIndex_1, tRes.LeafIndex_2)
	}

	// Double-spend nullifier MUST fail
	if _, err := ms.ConfidentialTransfer(ctx, &types.MsgConfidentialTransfer{
		Sender: alice.String(), MerkleRoot: root, Nullifier: nf, CmOut1: out1, CmOut2: out2, StarkProof: proof, Denom: "uzbr",
	}); err == nil {
		t.Fatal("expected double-spend nullifier to fail")
	}

	// 4. Private uusdc transfer (15 USDC to Bob, 10 USDC change to Alice)
	_, usdcSibs, _, err := k.GetMerklePathForDenom(ctx, "uusdc", 0)
	if err != nil {
		t.Fatalf("GetMerklePath(uusdc, 0): %v", err)
	}
	usdcSibHex := make([]string, len(usdcSibs))
	for i, s := range usdcSibs {
		usdcSibHex[i] = hex.EncodeToString(s)
	}
	uOutB1 := bytes.Repeat([]byte{0x61}, 16)
	uOutB2 := bytes.Repeat([]byte{0x62}, 16)
	uRoot, uNf, uOut1, uOut2, uProof := runCLIProve(t, map[string]any{
		"sk_hex": hex.EncodeToString(skAlice), "amount_in": 25_000_000, "blinding_in_hex": hex.EncodeToString(bUSDC),
		"merkle_path": usdcSibHex, "leaf_index": 0, "amount_out1": 15_000_000, "blinding_out1_hex": hex.EncodeToString(uOutB1),
		"recipient1_pk_hash_hex": pkBobHex, "amount_out2": 10_000_000, "blinding_out2_hex": hex.EncodeToString(uOutB2),
		"recipient2_pk_hash_hex": pkAliceHex, "public_unshield": 0, "denom": "uusdc",
	})
	if _, err := ms.ConfidentialTransfer(ctx, &types.MsgConfidentialTransfer{
		Sender: alice.String(), MerkleRoot: uRoot, Nullifier: uNf, CmOut1: uOut1, CmOut2: uOut2, StarkProof: uProof, Denom: "uusdc",
	}); err != nil {
		t.Fatalf("ConfidentialTransfer(uusdc): %v", err)
	}

	// 5. Bob unshields 2 ZBR from his confidential 3 ZBR note (leaf_index 1)
	_, bobSibs, _, err := k.GetMerklePathForDenom(ctx, "uzbr", 1)
	if err != nil {
		t.Fatalf("GetMerklePath(uzbr, 1): %v", err)
	}
	bobSibHex := make([]string, len(bobSibs))
	for i, s := range bobSibs {
		bobSibHex[i] = hex.EncodeToString(s)
	}
	ubRoot, ubNf, ubOut1, ubOut2, ubProof := runCLIProve(t, map[string]any{
		"sk_hex": hex.EncodeToString(skBob), "amount_in": 3_000_000, "blinding_in_hex": hex.EncodeToString(bOut1),
		"merkle_path": bobSibHex, "leaf_index": 1, "amount_out1": 1_000_000, "blinding_out1_hex": hex.EncodeToString(bytes.Repeat([]byte{0x08}, 16)),
		"recipient1_pk_hash_hex": pkBobHex, "amount_out2": 0, "blinding_out2_hex": hex.EncodeToString(bytes.Repeat([]byte{0x09}, 16)),
		"recipient2_pk_hash_hex": pkBobHex, "public_unshield": 2_000_000, "denom": "uzbr",
	})
	if _, err := ms.Unshield(ctx, &types.MsgUnshield{
		Sender: bob.String(), Recipient: bob.String(), AmountUzbr: 2_000_000,
		MerkleRoot: ubRoot, Nullifier: ubNf, CmOut1: ubOut1, CmOut2: ubOut2, StarkProof: ubProof, Denom: "uzbr",
	}); err != nil {
		t.Fatalf("Unshield(uzbr): %v", err)
	}
	if !bank.bal(bob.String(), "uzbr").Equal(math.NewInt(2_000_000)) {
		t.Fatalf("expected bob uzbr balance 2_000_000, got %s", bank.bal(bob.String(), "uzbr"))
	}

	// Hard Turnstile & outflow breaker on uzbr
	if _, err := ms.Unshield(ctx, &types.MsgUnshield{
		Sender: bob.String(), Recipient: bob.String(), AmountUzbr: 4_000_000,
		MerkleRoot: ubRoot, Nullifier: ubNf, CmOut1: ubOut1, CmOut2: ubOut2, StarkProof: ubProof, Denom: "uzbr",
	}); err == nil {
		t.Fatal("expected turnstile violation on unshield > shielded")
	}
	if _, err := ms.Unshield(ctx, &types.MsgUnshield{
		Sender: bob.String(), Recipient: bob.String(), AmountUzbr: 1_500_000,
		MerkleRoot: ubRoot, Nullifier: ubNf, CmOut1: ubOut1, CmOut2: ubOut2, StarkProof: ubProof, Denom: "uzbr",
	}); err == nil {
		t.Fatal("expected outflow circuit breaker rejection")
	}

	// Pausing ONLY uusdc leaves uzbr unpaused (asset pool isolation!)
	if _, err := ms.PausePool(ctx, &types.MsgPausePool{Sender: guardian, Reason: "usdc-drill", Denom: "uusdc"}); err != nil {
		t.Fatalf("PausePool(uusdc): %v", err)
	}
	psUSDC, _ := k.GetPoolStateForDenom(ctx, "uusdc")
	psZBR, _ := k.GetPoolStateForDenom(ctx, "uzbr")
	if !psUSDC.Paused || psZBR.Paused {
		t.Fatalf("expected only uusdc paused: usdc=%v uzbr=%v", psUSDC.Paused, psZBR.Paused)
	}
	if _, err := ms.UnpausePool(ctx, &types.MsgUnpausePool{Authority: guardian, Denom: "uusdc"}); err == nil {
		t.Fatal("guardian must not unpause pool")
	}
	if _, err := ms.UnpausePool(ctx, &types.MsgUnpausePool{Authority: authority, Denom: "uusdc"}); err != nil {
		t.Fatalf("authority UnpausePool(uusdc): %v", err)
	}

	// EndBlocker audits BOTH pools healthy
	if err := k.EndBlocker(ctx); err != nil {
		t.Fatalf("EndBlocker: %v", err)
	}
	for _, d := range []string{"uzbr", "uusdc"} {
		sa, _ := k.GetSupplyAuditForDenom(ctx, d)
		if !sa.ConservationOk || !sa.TurnstileOk {
			t.Fatalf("expected healthy audit for %s, got %+v", d, sa)
		}
	}

	// EndBlocker mint-cap circuit breaker trips ONLY uzbr when uzbr supply jumps > cap
	ctx2 := ctx.WithBlockHeight(2)
	bank.supply["uzbr"] = bank.supply["uzbr"].Add(math.NewInt(2_000_000))
	if err := k.EndBlocker(ctx2); err != nil {
		t.Fatalf("EndBlocker h=2: %v", err)
	}
	saZBR, _ := k.GetSupplyAuditForDenom(ctx2, "uzbr")
	psZBR2, _ := k.GetPoolStateForDenom(ctx2, "uzbr")
	psUSDC2, _ := k.GetPoolStateForDenom(ctx2, "uusdc")
	if saZBR.ConservationOk || !psZBR2.Paused {
		t.Fatalf("expected uzbr mint-cap alert to pause uzbr: audit=%+v pool=%+v", saZBR, psZBR2)
	}
	if psUSDC2.Paused {
		t.Fatal("uzbr mint-cap alert must NOT pause isolated uusdc pool")
	}
}
