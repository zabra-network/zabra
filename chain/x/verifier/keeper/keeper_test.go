package keeper_test

import (
	"testing"

	"github.com/cosmos/cosmos-sdk/codec"
	cdctypes "github.com/cosmos/cosmos-sdk/codec/types"
	"github.com/cosmos/cosmos-sdk/runtime"
	storetypes "github.com/cosmos/cosmos-sdk/store/v2/types"
	"github.com/cosmos/cosmos-sdk/testutil"
	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/stretchr/testify/require"

	"github.com/zabra-network/zabra/chain/x/verifier/keeper"
	"github.com/zabra-network/zabra/chain/x/verifier/types"
)

func TestInvariantSuiteQuorumAndAllowlist(t *testing.T) {
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_ver")).Ctx
	ctx = ctx.WithBlockHeight(99)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)

	v1 := sdk.AccAddress([]byte("verifier_auditor_001")).String()
	v2 := sdk.AccAddress([]byte("verifier_auditor_002")).String()
	stranger := sdk.AccAddress([]byte("stranger_account_003")).String()
	govAddr := sdk.AccAddress([]byte("gov_module_authority")).String()

	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), govAddr)
	params := types.DefaultParams()
	params.QuorumThreshold = 2
	params.AuthorizedVerifiers = []string{v1, v2}
	require.NoError(t, k.Params.Set(ctx, params))
	ms := keeper.NewMsgServerImpl(k)
	qs := keeper.NewQueryServerImpl(k)

	codeHash := "a1b2c3d4e5f60718a1b2c3d4e5f60718"
	proofHash := "deadbeefcafebabe0123456789abcdef"

	// Unauthorized verifier rejected
	_, err := ms.RegisterAttestation(ctx, &types.MsgRegisterAttestation{
		Verifier:      stranger,
		CodeHash:      codeHash,
		CodeId:        1,
		Tier:          types.VerificationTier_VERIFICATION_TIER_LEAN4,
		LeanProofHash: proofHash,
		Invariants:    types.RequiredInvariants(types.ProgramCategory_PROGRAM_CATEGORY_ESCROW),
		Category:      types.ProgramCategory_PROGRAM_CATEGORY_ESCROW,
	})
	require.ErrorIs(t, err, types.ErrVerifierNotAuthorized)

	// Incomplete escrow invariant suite rejected
	_, err = ms.RegisterAttestation(ctx, &types.MsgRegisterAttestation{
		Verifier:      v1,
		CodeHash:      codeHash,
		CodeId:        1,
		Tier:          types.VerificationTier_VERIFICATION_TIER_LEAN4,
		LeanProofHash: proofHash,
		Invariants:    []string{"fee_split_conserves_value"},
		Category:      types.ProgramCategory_PROGRAM_CATEGORY_ESCROW,
	})
	require.ErrorIs(t, err, types.ErrIncompleteInvariantSuite)

	// Full escrow suite succeeds with 1-of-2 (quorum NOT yet reached)
	regRes, err := ms.RegisterAttestation(ctx, &types.MsgRegisterAttestation{
		Verifier:             v1,
		CodeHash:             codeHash,
		CodeId:               1,
		Tier:                 types.VerificationTier_VERIFICATION_TIER_LEAN4,
		LeanProofHash:        proofHash,
		Invariants:           types.RequiredInvariants(types.ProgramCategory_PROGRAM_CATEGORY_ESCROW),
		ReproducibleBuildUri: "https://github.com/zabra-network/zabra/programs/zabra-escrow",
		Category:             types.ProgramCategory_PROGRAM_CATEGORY_ESCROW,
	})
	require.NoError(t, err)
	require.False(t, regRes.Attestation.QuorumReached)
	require.Len(t, regRes.Attestation.CoSigners, 1)

	// Duplicate co-sign rejected
	_, err = ms.CoSignAttestation(ctx, &types.MsgCoSignAttestation{
		Verifier:      v1,
		CodeHash:      codeHash,
		LeanProofHash: proofHash,
	})
	require.ErrorIs(t, err, types.ErrAlreadyCoSigned)

	// Mismatched proof hash rejected
	_, err = ms.CoSignAttestation(ctx, &types.MsgCoSignAttestation{
		Verifier:      v2,
		CodeHash:      codeHash,
		LeanProofHash: "ffffffffffffffffffffffffffffffff",
	})
	require.ErrorIs(t, err, types.ErrProofHashMismatch)

	// Valid second verifier co-sign completes 2-of-2 quorum
	coRes, err := ms.CoSignAttestation(ctx, &types.MsgCoSignAttestation{
		Verifier:      v2,
		CodeHash:      codeHash,
		LeanProofHash: proofHash,
	})
	require.NoError(t, err)
	require.True(t, coRes.Attestation.QuorumReached)
	require.Len(t, coRes.Attestation.CoSigners, 2)

	// Revocation clears quorum_reached
	_, err = ms.RevokeAttestation(ctx, &types.MsgRevokeAttestation{
		Verifier: govAddr,
		CodeHash: codeHash,
		Reason:   "superseded by v2",
	})
	require.NoError(t, err)
	got, err := qs.Attestation(ctx, &types.QueryAttestationRequest{CodeHash: codeHash})
	require.NoError(t, err)
	require.True(t, got.Attestation.Revoked)
	require.False(t, got.Attestation.QuorumReached)
}
