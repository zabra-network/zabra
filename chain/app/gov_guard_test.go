package app

import (
	"testing"
	"time"

	"cosmossdk.io/log/v2"
	"cosmossdk.io/math"
	tmproto "github.com/cometbft/cometbft/proto/tendermint/types"
	"github.com/cosmos/cosmos-sdk/codec"
	codectypes "github.com/cosmos/cosmos-sdk/codec/types"
	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/cosmos/cosmos-sdk/x/authz"
	govv1 "github.com/cosmos/cosmos-sdk/x/gov/types/v1"
	minttypes "github.com/cosmos/cosmos-sdk/x/mint/types"
	upgradetypes "github.com/cosmos/cosmos-sdk/x/upgrade/types"
	"github.com/stretchr/testify/require"

	issuertypes "github.com/zabra-network/zabra/chain/x/issuer/types"
)

type stubTx struct {
	msgs []sdk.Msg
}

func (s stubTx) GetMsgs() []sdk.Msg                    { return s.msgs }
func (s stubTx) GetMsgsV2() ([]interface{}, error)     { return nil, nil }
func (s stubTx) ValidateBasic() error                  { return nil }

func makeGovGuardTestCtx(height int64) (sdk.Context, *codec.ProtoCodec) {
	ir := codectypes.NewInterfaceRegistry()
	govv1.RegisterInterfaces(ir)
	minttypes.RegisterInterfaces(ir)
	upgradetypes.RegisterInterfaces(ir)
	authz.RegisterInterfaces(ir)
	issuertypes.RegisterInterfaces(ir)
	cdc := codec.NewProtoCodec(ir)

	ctx := sdk.NewContext(nil, tmproto.Header{Height: height}, false, log.NewNopLogger())
	return ctx, cdc
}

func validGovParams() govv1.Params {
	vp := 7 * 24 * time.Hour
	return govv1.Params{
		MinDeposit:         sdk.NewCoins(sdk.NewCoin(DefaultBondDenom, math.NewInt(10_000_000_000))),
		VotingPeriod:       &vp,
		Quorum:             "0.334",
		Threshold:          "0.667",
		VetoThreshold:      "0.334",
		ExpeditedThreshold: "0.667",
	}
}

func submitProposal(t *testing.T, inner []sdk.Msg) *govv1.MsgSubmitProposal {
	t.Helper()
	prop, err := govv1.NewMsgSubmitProposal(
		inner,
		sdk.NewCoins(sdk.NewCoin(DefaultBondDenom, math.NewInt(1_000_000))),
		"zabra1proposer",
		"",
		"Test Proposal",
		"Constitutional guard test",
		false,
	)
	require.NoError(t, err)
	return prop
}

func runGovGuard(ctx sdk.Context, cdc *codec.ProtoCodec, msgs ...sdk.Msg) error {
	// Ensure Any fields carry cached values just like after tx decoding in BaseApp.
	for _, m := range msgs {
		if u, ok := m.(codectypes.UnpackInterfacesMessage); ok {
			_ = u.UnpackInterfaces(cdc)
		}
	}
	dec := NewGovernanceGuardDecorator(DefaultGovGuardConfig())
	tx := mockSDKTx{msgs: msgs}
	_, err := dec.AnteHandle(ctx, tx, false, func(c sdk.Context, _ sdk.Tx, _ bool) (sdk.Context, error) {
		return c, nil
	})
	return err
}

// mockSDKTx implements sdk.Tx without requiring proto.Message v2 helpers.
type mockSDKTx struct {
	sdk.Tx
	msgs []sdk.Msg
}

func (m mockSDKTx) GetMsgs() []sdk.Msg { return m.msgs }

func TestGovernanceGuardDecorator_ValidProposalPasses(t *testing.T) {
	ctx, cdc := makeGovGuardTestCtx(100)
	prop := submitProposal(t, []sdk.Msg{
		&govv1.MsgUpdateParams{
			Authority: "gov",
			Params:    validGovParams(),
		},
		&upgradetypes.MsgSoftwareUpgrade{
			Authority: "gov",
			Plan:      upgradetypes.Plan{Name: "v2", Height: 120},
		},
	})
	require.NoError(t, runGovGuard(ctx, cdc, prop))
}

func TestGovernanceGuardDecorator_RejectsWeakenedGovParams(t *testing.T) {
	ctx, cdc := makeGovGuardTestCtx(100)

	cases := []struct {
		name   string
		mutate func(*govv1.Params)
	}{
		{"low quorum", func(p *govv1.Params) { p.Quorum = "0.05" }},
		{"low threshold", func(p *govv1.Params) { p.Threshold = "0.20" }},
		{"low expedited threshold", func(p *govv1.Params) { p.ExpeditedThreshold = "0.50" }},
		{"high veto threshold", func(p *govv1.Params) { p.VetoThreshold = "0.80" }},
		{"short voting period", func(p *govv1.Params) {
			short := 5 * time.Second
			p.VotingPeriod = &short
		}},
		{"zero deposit", func(p *govv1.Params) { p.MinDeposit = nil }},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			params := validGovParams()
			tc.mutate(&params)
			prop := submitProposal(t, []sdk.Msg{&govv1.MsgUpdateParams{Authority: "gov", Params: params}})
			err := runGovGuard(ctx, cdc, prop)
			require.Error(t, err)
			require.Contains(t, err.Error(), "governance guard rejected gov.MsgUpdateParams")
		})
	}
}

func TestGovernanceGuardDecorator_RejectsHyperinflationMintParams(t *testing.T) {
	ctx, cdc := makeGovGuardTestCtx(100)

	badCap := minttypes.Params{
		MintDenom:           DefaultBondDenom,
		InflationMax:        math.LegacyMustNewDecFromStr("0.50"),
		InflationRateChange: math.LegacyMustNewDecFromStr("0.05"),
	}
	err := runGovGuard(ctx, cdc, submitProposal(t, []sdk.Msg{
		&minttypes.MsgUpdateParams{Authority: "gov", Params: badCap},
	}))
	require.Error(t, err)
	require.Contains(t, err.Error(), "inflation_max")

	badDenom := minttypes.Params{
		MintDenom:           "uusdc",
		InflationMax:        math.LegacyMustNewDecFromStr("0.05"),
		InflationRateChange: math.LegacyMustNewDecFromStr("0.05"),
	}
	err = runGovGuard(ctx, cdc, submitProposal(t, []sdk.Msg{
		&minttypes.MsgUpdateParams{Authority: "gov", Params: badDenom},
	}))
	require.Error(t, err)
	require.Contains(t, err.Error(), "mint_denom")
}

func TestGovernanceGuardDecorator_UpgradeDelay(t *testing.T) {
	ctx, cdc := makeGovGuardTestCtx(100)

	tooSoon := submitProposal(t, []sdk.Msg{
		&upgradetypes.MsgSoftwareUpgrade{Authority: "gov", Plan: upgradetypes.Plan{Name: "rush", Height: 102}},
	})
	err := runGovGuard(ctx, cdc, tooSoon)
	require.Error(t, err)
	require.Contains(t, err.Error(), "minimum delay")

	delayed := submitProposal(t, []sdk.Msg{
		&upgradetypes.MsgSoftwareUpgrade{Authority: "gov", Plan: upgradetypes.Plan{Name: "safe", Height: 120}},
	})
	require.NoError(t, runGovGuard(ctx, cdc, delayed))
}

func TestGovernanceGuardDecorator_ProtectsNativeUzbrFromIssuer(t *testing.T) {
	ctx, cdc := makeGovGuardTestCtx(100)

	prop := submitProposal(t, []sdk.Msg{
		&issuertypes.MsgRegisterAsset{
			Authority: "gov",
			Denom:     issuertypes.ProtectedNativeDenom,
			Issuer:    "zabra1attacker",
			SupplyCap: math.NewInt(1_000_000),
		},
	})
	err := runGovGuard(ctx, cdc, prop)
	require.Error(t, err)
	require.Contains(t, err.Error(), "protected native denom")
}

func TestGovernanceGuardDecorator_BlocksAuthzWrappedProposal(t *testing.T) {
	ctx, cdc := makeGovGuardTestCtx(100)

	badParams := validGovParams()
	badParams.Quorum = "0.01"
	prop := submitProposal(t, []sdk.Msg{&govv1.MsgUpdateParams{Authority: "gov", Params: badParams}})
	exec := authz.NewMsgExec(sdk.AccAddress("grantee_addr_0000000"), []sdk.Msg{prop})

	err := runGovGuard(ctx, cdc, &exec)
	require.Error(t, err)
	require.Contains(t, err.Error(), "governance guard rejected gov.MsgUpdateParams")
}
