package types

import "cosmossdk.io/collections"

const (
	ModuleName         = "settlement"
	StoreKey           = ModuleName
	TreasuryModuleName = "protocol_treasury"
	BuybackModuleName  = "zbr_buyback_pool"

	DefaultFeeBps          uint32 = 50   // 0.50%
	MaxFeeBps              uint32 = 500  // 5.00% hard governance cap
	DefaultStakerShareBps  uint32 = 5000 // 50% of fee -> validators & delegators
	DefaultTreasuryShareBps uint32 = 3000 // 30% of fee -> protocol_treasury
	DefaultBurnShareBps     uint32 = 2000 // 20% of fee -> burned permanently (uzbr) or buyback pool (stablecoins)
	DefaultBaseFeeBurnBps   uint32 = 5000 // 50% of base tx gas fees burned (EIP-1559 style)
	MaxBaseFeeBurnBps       uint32 = 8000 // 80% hard cap so validators keep >= 20% of gas fees
	DefaultBuilderShareBps  uint32 = 2000 // 20% of settlement fee (10 bps GMV) -> registered builder
	MaxBuilderShareBps      uint32 = 3000 // 30% hard governance cap on builder payment residuals
	DefaultFeeDenom                = "uzbr"
	MaxBuilderIDLen                = 64
	MaxBuilderMetadataLen          = 256
)

var (
	ParamsKey        = collections.NewPrefix(0)
	NextReceiptIDKey = collections.NewPrefix(1)
	NextEscrowIDKey  = collections.NewPrefix(2)
	ReceiptsKey      = collections.NewPrefix(3)
	EscrowsKey       = collections.NewPrefix(4)
	StatsKey         = collections.NewPrefix(5)
	DenomStatsKey    = collections.NewPrefix(6)
	BuilderStatsKey  = collections.NewPrefix(7)
	BuildersKey      = collections.NewPrefix(8)
)
