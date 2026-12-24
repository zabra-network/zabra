package types

import "strings"

// RequiredInvariants returns the mandatory Lean 4 theorem names required for a
// Tier 2 attestation in the given program category.
func RequiredInvariants(category ProgramCategory) []string {
	switch category {
	case ProgramCategory_PROGRAM_CATEGORY_ESCROW:
		return []string{
			"fee_split_conserves_value",
			"release_requires_authorization",
			"refund_requires_authorization",
			"terminal_states_immutable",
		}
	case ProgramCategory_PROGRAM_CATEGORY_VAULT:
		return []string{
			"paused_blocks_all_withdrawals",
			"only_owner_can_withdraw",
			"withdraw_respects_rate_limit",
			"withdraw_preserves_solvency",
		}
	case ProgramCategory_PROGRAM_CATEGORY_TOKEN:
		return []string{
			"supply_conservation",
			"transfer_requires_authorization",
		}
	default:
		return nil
	}
}

// ValidateInvariantSuite verifies that every mandatory theorem for category is
// present in provided.
func ValidateInvariantSuite(category ProgramCategory, provided []string) error {
	required := RequiredInvariants(category)
	if len(required) == 0 {
		return nil
	}
	present := make(map[string]bool, len(provided))
	for _, inv := range provided {
		present[strings.TrimSpace(inv)] = true
	}
	var missing []string
	for _, req := range required {
		if !present[req] {
			missing = append(missing, req)
		}
	}
	if len(missing) > 0 {
		return ErrIncompleteInvariantSuite.Wrapf(
			"category %s missing required invariants: %s",
			category.String(),
			strings.Join(missing, ", "),
		)
	}
	return nil
}
