package types

import "fmt"

func DefaultGenesis() *GenesisState {
	return &GenesisState{
		NextRecordId: 1,
		Records:      []DisclosureRecord{},
		Grants:       []DisclosureGrant{},
	}
}

func (gs GenesisState) Validate() error {
	if gs.NextRecordId == 0 {
		return fmt.Errorf("next_record_id must be >= 1")
	}
	seen := make(map[uint64]bool, len(gs.Records))
	for _, r := range gs.Records {
		if seen[r.Id] {
			return fmt.Errorf("duplicate disclosure record id %d", r.Id)
		}
		seen[r.Id] = true
	}
	return nil
}
