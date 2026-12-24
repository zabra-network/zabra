package app

import (
	"cosmossdk.io/errors"
	"github.com/cosmos/cosmos-sdk/crypto/keys/mldsa65"
	"github.com/cosmos/cosmos-sdk/crypto/keys/multisig"
	cryptotypes "github.com/cosmos/cosmos-sdk/crypto/types"
	sdk "github.com/cosmos/cosmos-sdk/types"
	sdkerrors "github.com/cosmos/cosmos-sdk/types/errors"
	"github.com/cosmos/cosmos-sdk/x/auth/ante"
	authsigning "github.com/cosmos/cosmos-sdk/x/auth/signing"
)

// ValidatePostQuantumPubKey enforces that an account public key is strictly
// NIST post-quantum (ML-DSA-65 / FIPS 204), including recursively inside
// LegacyAmino multisig keys. Classical keys (secp256k1, ed25519, secp256r1)
// are rejected unconditionally.
func ValidatePostQuantumPubKey(pk cryptotypes.PubKey) error {
	switch k := pk.(type) {
	case *mldsa65.PubKey:
		return nil
	case *multisig.LegacyAminoPubKey:
		nested := k.GetPubKeys()
		if len(nested) == 0 {
			return errors.Wrap(sdkerrors.ErrInvalidPubKey, "Zabra forbids empty multisig public keys")
		}
		for _, sub := range nested {
			if err := ValidatePostQuantumPubKey(sub); err != nil {
				return err
			}
		}
		return nil
	default:
		return errors.Wrapf(
			sdkerrors.ErrInvalidPubKey,
			"Zabra requires post-quantum account keys (ML-DSA-65); classical key %T is forbidden",
			pk,
		)
	}
}

// PostQuantumOnlySigDecorator rejects any transaction whose signer public key
// (either provided in the transaction signatures or already stored on-chain) is
// not post-quantum ML-DSA-65.
type PostQuantumOnlySigDecorator struct {
	ak ante.AccountKeeper
}

func NewPostQuantumOnlySigDecorator(ak ante.AccountKeeper) PostQuantumOnlySigDecorator {
	return PostQuantumOnlySigDecorator{ak: ak}
}

func (d PostQuantumOnlySigDecorator) AnteHandle(ctx sdk.Context, tx sdk.Tx, simulate bool, next sdk.AnteHandler) (sdk.Context, error) {
	sigTx, ok := tx.(authsigning.SigVerifiableTx)
	if !ok {
		return next(ctx, tx, simulate)
	}

	sigs, err := sigTx.GetSignaturesV2()
	if err != nil {
		return ctx, err
	}
	for _, sig := range sigs {
		if sig.PubKey != nil {
			if err := ValidatePostQuantumPubKey(sig.PubKey); err != nil {
				return ctx, err
			}
		}
	}

	if d.ak != nil {
		signers, err := sigTx.GetSigners()
		if err != nil {
			return ctx, err
		}
		for _, signer := range signers {
			acc := d.ak.GetAccount(ctx, signer)
			if acc != nil && acc.GetPubKey() != nil {
				if err := ValidatePostQuantumPubKey(acc.GetPubKey()); err != nil {
					return ctx, err
				}
			}
		}
	}

	return next(ctx, tx, simulate)
}
