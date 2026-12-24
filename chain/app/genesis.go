package app

import "encoding/json"

// GenesisState maps module identifiers to raw JSON genesis payloads.
type GenesisState map[string]json.RawMessage
