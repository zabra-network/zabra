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

	"github.com/zabra-network/zabra/chain/pkg/pqprivacy"
	"github.com/zabra-network/zabra/chain/x/disclosure/keeper"
	"github.com/zabra-network/zabra/chain/x/disclosure/types"
)

func setupDisclosureKeeper(t *testing.T) (sdk.Context, keeper.Keeper) {
	t.Helper()
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_disc")).Ctx
	ctx = ctx.WithBlockHeight(42)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)
	return ctx, keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey))
}

func TestVoluntaryDisclosureGrantAndRevoke(t *testing.T) {
	ctx, k := setupDisclosureKeeper(t)
	ms := keeper.NewMsgServerImpl(k)
	qs := keeper.NewQueryServerImpl(k)

	owner := sdk.AccAddress([]byte("owner_disclosure_001")).String()
	merchant := sdk.AccAddress([]byte("merch_disclosure_002")).String()
	auditor := sdk.AccAddress([]byte("audit_disclosure_003")).String()

	ownerPub, _, err := pqprivacy.GenerateKEMKeyPair()
	require.NoError(t, err)
	auditorPub, auditorPriv, err := pqprivacy.GenerateKEMKeyPair()
	require.NoError(t, err)

	env, err := pqprivacy.SealEnvelope([]byte(`{"receipt":"confidential-invoice"}`), map[string][]byte{"owner": ownerPub})
	require.NoError(t, err)

	commitRes, err := ms.CommitEnvelope(ctx, &types.MsgCommitEnvelope{
		Owner:         owner,
		Counterparty:  merchant,
		PayloadHash:   "deadbeef01234567deadbeef01234567",
		CiphertextUri: "s3://zabra-envelopes/1.bin",
	})
	require.NoError(t, err)
	require.Equal(t, uint64(1), commitRes.RecordId)

	has, err := k.HasRecord(ctx, commitRes.RecordId)
	require.NoError(t, err)
	require.True(t, has)

	// Non-owner cannot grant disclosure
	wk, err := pqprivacy.GrantDisclosure(env.DEK, auditorPub)
	require.NoError(t, err)
	wrappedBytes := pqprivacy.MarshalWrappedKey(wk)

	_, err = ms.GrantDisclosure(ctx, &types.MsgGrantDisclosure{
		Owner:      merchant,
		RecordId:   commitRes.RecordId,
		Grantee:    auditor,
		WrappedKey: wrappedBytes,
		Scope:      "tax-2026",
	})
	require.ErrorIs(t, err, types.ErrUnauthorized)

	// Owner voluntarily grants disclosure to auditor
	_, err = ms.GrantDisclosure(ctx, &types.MsgGrantDisclosure{
		Owner:      owner,
		RecordId:   commitRes.RecordId,
		Grantee:    auditor,
		WrappedKey: wrappedBytes,
		Scope:      "tax-2026",
	})
	require.NoError(t, err)

	// Auditor queries grants by grantee and decrypts the envelope
	listRes, err := qs.GrantsByGrantee(ctx, &types.QueryGrantsByGranteeRequest{Grantee: auditor})
	require.NoError(t, err)
	require.Len(t, listRes.Grants, 1)
	require.False(t, listRes.Grants[0].Revoked)

	decodedWK, err := pqprivacy.UnmarshalWrappedKey(listRes.Grants[0].WrappedKey)
	require.NoError(t, err)
	pt, err := pqprivacy.OpenEnvelope(env.Ciphertext, env.Nonce, decodedWK, auditorPriv)
	require.NoError(t, err)
	require.Equal(t, `{"receipt":"confidential-invoice"}`, string(pt))

	// Owner revokes grant
	_, err = ms.RevokeDisclosure(ctx, &types.MsgRevokeDisclosure{
		Owner:    owner,
		RecordId: commitRes.RecordId,
		Grantee:  auditor,
	})
	require.NoError(t, err)

	grantRes, err := qs.Grant(ctx, &types.QueryGrantRequest{RecordId: commitRes.RecordId, Grantee: auditor})
	require.NoError(t, err)
	require.True(t, grantRes.Grant.Revoked)
}
