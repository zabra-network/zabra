package app

import (
	"testing"

	"cosmossdk.io/log/v2"
	tmproto "github.com/cometbft/cometbft/proto/tendermint/types"
	"github.com/cosmos/cosmos-sdk/crypto/keys/ed25519"
	"github.com/cosmos/cosmos-sdk/crypto/keys/mldsa65"
	"github.com/cosmos/cosmos-sdk/crypto/keys/multisig"
	"github.com/cosmos/cosmos-sdk/crypto/keys/secp256k1"
	cryptotypes "github.com/cosmos/cosmos-sdk/crypto/types"
	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/cosmos/cosmos-sdk/types/tx/signing"
	authsigning "github.com/cosmos/cosmos-sdk/x/auth/signing"
	"github.com/stretchr/testify/require"
)

type pqMockSigTx struct {
	authsigning.SigVerifiableTx
	sigs    []signing.SignatureV2
	signers [][]byte
}

func (m pqMockSigTx) GetSignaturesV2() ([]signing.SignatureV2, error) { return m.sigs, nil }
func (m pqMockSigTx) GetSigners() ([][]byte, error)                   { return m.signers, nil }

func TestValidatePostQuantumPubKey(t *testing.T) {
	pqPriv, err := mldsa65.GenPrivKey()
	require.NoError(t, err)
	pqPub := pqPriv.PubKey()
	secpPub := secp256k1.GenPrivKey().PubKey()
	edPub := ed25519.GenPrivKey().PubKey()

	// Pure ML-DSA-65 passes.
	require.NoError(t, ValidatePostQuantumPubKey(pqPub))

	// Pure ML-DSA-65 multisig passes.
	pqPriv2, err := mldsa65.GenPrivKey()
	require.NoError(t, err)
	pqPub2 := pqPriv2.PubKey()
	pureMulti := multisig.NewLegacyAminoPubKey(2, []cryptotypes.PubKey{pqPub, pqPub2})
	require.NoError(t, ValidatePostQuantumPubKey(pureMulti))

	// Empty multisig rejected.
	emptyMulti := &multisig.LegacyAminoPubKey{Threshold: 1}
	require.Error(t, ValidatePostQuantumPubKey(emptyMulti))

	// Classical keys rejected.
	require.Error(t, ValidatePostQuantumPubKey(secpPub))
	require.Contains(t, ValidatePostQuantumPubKey(secpPub).Error(), "classical key")
	require.Error(t, ValidatePostQuantumPubKey(edPub))

	// Hybrid multisig containing a classical key rejected.
	hybridMulti := multisig.NewLegacyAminoPubKey(1, []cryptotypes.PubKey{pqPub, secpPub})
	require.Error(t, ValidatePostQuantumPubKey(hybridMulti))
	require.Contains(t, ValidatePostQuantumPubKey(hybridMulti).Error(), "classical key")
}

func TestPostQuantumOnlySigDecorator(t *testing.T) {
	ctx := sdk.NewContext(nil, tmproto.Header{Height: 1}, false, log.NewNopLogger())
	dec := NewPostQuantumOnlySigDecorator(nil)
	pass := func(c sdk.Context, _ sdk.Tx, _ bool) (sdk.Context, error) { return c, nil }

	pqPriv, err := mldsa65.GenPrivKey()
	require.NoError(t, err)
	pqPub := pqPriv.PubKey()
	_, err = dec.AnteHandle(ctx, pqMockSigTx{sigs: []signing.SignatureV2{{PubKey: pqPub}}}, false, pass)
	require.NoError(t, err)

	secpPub := secp256k1.GenPrivKey().PubKey()
	_, err = dec.AnteHandle(ctx, pqMockSigTx{sigs: []signing.SignatureV2{{PubKey: secpPub}}}, false, pass)
	require.Error(t, err)
	require.Contains(t, err.Error(), "ML-DSA-65")

	edPub := ed25519.GenPrivKey().PubKey()
	_, err = dec.AnteHandle(ctx, pqMockSigTx{sigs: []signing.SignatureV2{{PubKey: edPub}}}, false, pass)
	require.Error(t, err)
	require.Contains(t, err.Error(), "ML-DSA-65")
}
