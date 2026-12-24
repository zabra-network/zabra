package keeper

import (
	"context"
	"fmt"
	"sync"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/pkg/starkverifier"
	"github.com/zabra-network/zabra/chain/x/confidential/types"
)

const maxLeaves = uint64(1) << starkverifier.MerkleDepth

var (
	zeroOnce   sync.Once
	zeroHashes [starkverifier.MerkleDepth + 1][]byte
	zeroErr    error
)

func getZeroHashes() ([starkverifier.MerkleDepth + 1][]byte, error) {
	zeroOnce.Do(func() {
		zeroHashes[0] = make([]byte, starkverifier.DigestSize)
		for lvl := 0; lvl < starkverifier.MerkleDepth; lvl++ {
			h, err := starkverifier.MerkleHash(zeroHashes[lvl], zeroHashes[lvl])
			if err != nil {
				zeroErr = err
				return
			}
			zeroHashes[lvl+1] = h
		}
	})
	return zeroHashes, zeroErr
}

func (k Keeper) getMerkleNode(ctx context.Context, denom string, level int, index uint64) ([]byte, error) {
	val, err := k.MerkleNodes.Get(ctx, collections.Join(denom, collections.Join(uint64(level), index)))
	if err == nil {
		return val, nil
	}
	zeros, zerr := getZeroHashes()
	if zerr != nil {
		return nil, zerr
	}
	return zeros[level], nil
}

func (k Keeper) recordValidRoot(ctx context.Context, denom string, root []byte) error {
	seq, err := k.RootSeq.Get(ctx, denom)
	if err != nil {
		seq = 0
	}
	if err := k.RootSeq.Set(ctx, denom, seq+1); err != nil {
		return err
	}
	slot := seq % types.MaxValidRootHistory
	ringKey := collections.Join(denom, slot)
	if old, err := k.RootRing.Get(ctx, ringKey); err == nil && len(old) > 0 {
		_ = k.ValidRoots.Remove(ctx, collections.Join(denom, old))
	}
	if err := k.RootRing.Set(ctx, ringKey, root); err != nil {
		return err
	}
	return k.ValidRoots.Set(ctx, collections.Join(denom, root))
}

// AppendCommitment inserts a 32-byte note commitment at `ps.NextLeafIndex`
// inside the isolated Merkle tree for `denom`.
func (k Keeper) AppendCommitment(ctx context.Context, denom string, ps *types.PoolState, cm []byte) (uint64, []byte, error) {
	d := resolveDenom(denom)
	if len(cm) != starkverifier.DigestSize {
		return 0, nil, fmt.Errorf("commitment must be 32 bytes, got %d", len(cm))
	}
	leafIndex := ps.NextLeafIndex
	if leafIndex >= maxLeaves {
		return 0, nil, types.ErrMerkleTreeFull
	}

	curHash := append([]byte(nil), cm...)
	idx := leafIndex
	if err := k.MerkleNodes.Set(ctx, collections.Join(d, collections.Join(uint64(0), idx)), curHash); err != nil {
		return 0, nil, err
	}

	for lvl := 0; lvl < starkverifier.MerkleDepth; lvl++ {
		sibIdx := idx ^ 1
		sib, err := k.getMerkleNode(ctx, d, lvl, sibIdx)
		if err != nil {
			return 0, nil, err
		}
		var left, right []byte
		if idx&1 == 0 {
			left, right = curHash, sib
		} else {
			left, right = sib, curHash
		}
		parent, err := starkverifier.MerkleHash(left, right)
		if err != nil {
			return 0, nil, err
		}
		idx >>= 1
		curHash = parent
		if err := k.MerkleNodes.Set(ctx, collections.Join(d, collections.Join(uint64(lvl+1), idx)), curHash); err != nil {
			return 0, nil, err
		}
	}

	ps.NextLeafIndex = leafIndex + 1
	ps.CurrentRoot = curHash
	if err := k.recordValidRoot(ctx, d, curHash); err != nil {
		return 0, nil, err
	}
	return leafIndex, curHash, nil
}

// GetMerklePathForDenom returns the 16 sibling digests proving `leafIndex` under `denom`'s root.
func (k Keeper) GetMerklePathForDenom(ctx context.Context, denom string, leafIndex uint64) ([]byte, [][]byte, []byte, error) {
	d := resolveDenom(denom)
	ps, err := k.GetPoolStateForDenom(ctx, d)
	if err != nil {
		return nil, nil, nil, err
	}
	if leafIndex >= ps.NextLeafIndex {
		return nil, nil, nil, types.ErrNoteNotFound
	}
	cm, err := k.getMerkleNode(ctx, d, 0, leafIndex)
	if err != nil {
		return nil, nil, nil, err
	}
	siblings := make([][]byte, starkverifier.MerkleDepth)
	idx := leafIndex
	for lvl := 0; lvl < starkverifier.MerkleDepth; lvl++ {
		sib, err := k.getMerkleNode(ctx, d, lvl, idx^1)
		if err != nil {
			return nil, nil, nil, err
		}
		siblings[lvl] = sib
		idx >>= 1
	}
	return cm, siblings, ps.CurrentRoot, nil
}

func (k Keeper) GetMerklePath(ctx context.Context, leafIndex uint64) ([]byte, [][]byte, []byte, error) {
	return k.GetMerklePathForDenom(ctx, types.Denom, leafIndex)
}
