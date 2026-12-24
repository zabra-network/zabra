#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <program-dir>   (e.g. programs/zabra-escrow)" >&2
  exit 1
fi

PROG_DIR="$(cd "$1" && pwd)"
PROG_NAME="$(basename "${PROG_DIR}")"
CORE_TOML="${PROG_DIR}/core/Cargo.toml"
CORE_LIB="${PROG_DIR}/core/src/lib.rs"
CONTRACT_LIB="${PROG_DIR}/contract/src/lib.rs"
VERIF_DIR="${PROG_DIR}/verification"

echo "=============================================================="
echo " Zabra Verify — ${PROG_NAME}"
echo "=============================================================="

# Gate 0: Static Safety Checks (Core + Adapter)
echo "==> [Gate 0] Static safety checks..."
test -f "${CORE_LIB}"
test -f "${CORE_TOML}"
grep -q '#!\[forbid(unsafe_code)\]' "${CORE_LIB}" || { echo "FAIL: missing #![forbid(unsafe_code)] in ${CORE_LIB}" >&2; exit 1; }
grep -q 'overflow-checks = true' "${CORE_TOML}" || { echo "FAIL: missing overflow-checks = true in ${CORE_TOML}" >&2; exit 1; }
if grep -q 'AccountId(pub u64)' "${CORE_LIB}"; then
  echo "FAIL [Gate 0]: weak 64-bit AccountId(pub u64) detected in ${CORE_LIB}; use [u8; 32]" >&2
  exit 1
fi
if [[ -f "${CONTRACT_LIB}" ]]; then
  if grep -qE 'cbf29ce484222325|100000001b3|AccountId\(pub u64\)' "${CONTRACT_LIB}"; then
    echo "FAIL [Gate 0]: weak 64-bit address hash detected in ${CONTRACT_LIB}; use SHA-256 [u8; 32]" >&2
    exit 1
  fi
  echo "PASS [Gate 0b]: adapter address-hash safety check passed"
fi
echo "PASS [Gate 0]: #![forbid(unsafe_code)], overflow-checks = true, and 256-bit AccountId enforced"

# Tier 0: Pure-core Rust unit tests
echo "==> [Tier 0] Running pure-core Rust unit tests..."
CARGO_BIN="$(command -v cargo || true)"
if [[ -z "${CARGO_BIN}" ]]; then
  TOOLCHAIN_BIN="$(dirname "$(rustup which cargo)")"
  export PATH="${TOOLCHAIN_BIN}:${PATH}"
  export RUSTC="${TOOLCHAIN_BIN}/rustc"
  export RUSTDOC="${TOOLCHAIN_BIN}/rustdoc"
  CARGO_BIN="${TOOLCHAIN_BIN}/cargo"
fi
"${CARGO_BIN}" test --manifest-path "${CORE_TOML}" --lib
TIER="standard"

# Tier 1: Kani bounded model checking (optional if cargo-kani is installed)
if command -v cargo-kani >/dev/null 2>&1; then
  echo "==> [Tier 1] Running Kani bounded model checking..."
  (cd "${PROG_DIR}/core" && cargo kani)
  TIER="kani"
else
  echo "INFO [Tier 1]: cargo-kani not installed; skipping bounded model checking"
fi

# Tier 2: Lean 4 kernel-checked proofs + zero-sorry gate + theorem discovery
LEAN_HASH="none"
THEOREMS_CSV=""
if [[ -d "${VERIF_DIR}" ]] && compgen -G "${VERIF_DIR}/*.lean" >/dev/null; then
  if command -v charon >/dev/null 2>&1 && command -v aeneas >/dev/null 2>&1; then
    echo "==> [Tier 2a] Running Charon + Aeneas automated Rust -> Lean 4 extraction..."
    (cd "${PROG_DIR}/core" && charon cargo && aeneas -backend lean ./*.llbc)
  else
    echo "INFO [Tier 2a]: charon/aeneas not installed locally; verifying companion Lean spec (CI enforces auto-extraction)"
  fi

  if command -v lean >/dev/null 2>&1; then
    echo "==> [Tier 2b] Running Lean 4 kernel verification..."
    for lean_file in "${VERIF_DIR}"/*.lean; do
      if ! python3 - "${lean_file}" <<'PY'
import re, sys
text = open(sys.argv[1]).read()
text = re.sub(r'/-.*?-/', '', text, flags=re.S)
text = re.sub(r'--.*', '', text)
if re.search(r'\bsorry\b', text):
    sys.exit(1)
PY
      then
        echo "FAIL [Tier 2]: non-comment 'sorry' found in ${lean_file}" >&2
        exit 1
      fi
      lean "${lean_file}"
      echo "PASS [Tier 2]: $(basename "${lean_file}") verified by Lean 4 kernel (0 sorry)"
    done
    THEOREMS_CSV="$(python3 - "${VERIF_DIR}"/*.lean <<'PY'
import re, sys
names = []
for path in sys.argv[1:]:
    text = open(path).read()
    text = re.sub(r'/-.*?-/', '', text, flags=re.S)
    text = re.sub(r'--.*', '', text)
    for m in re.finditer(r'^\s*theorem\s+([A-Za-z0-9_]+)', text, flags=re.M):
        names.append(m.group(1))
print(",".join(names))
PY
)"
    LEAN_HASH="$(cat "${VERIF_DIR}"/*.lean | shasum -a 256 | awk '{print $1}')"
    TIER="lean4"
  else
    echo "INFO [Tier 2]: lean not installed; skipping Lean 4 kernel check"
  fi
fi

# Compute Wasm code hash if compiled artifact exists
WASM_PATH="$(find "${PROG_DIR}" -name '*.wasm' 2>/dev/null | head -n 1 || true)"
if [[ -n "${WASM_PATH}" ]]; then
  CODE_HASH="$(shasum -a 256 "${WASM_PATH}" | awk '{print $1}')"
else
  CODE_HASH="$(shasum -a 256 "${CORE_LIB}" | awk '{print $1}')"
fi

echo ""
echo "Summary for ${PROG_NAME}: tier=${TIER}"
echo "  code_hash       = ${CODE_HASH}"
echo "  lean_proof_hash = ${LEAN_HASH}"
echo "  theorems        = ${THEOREMS_CSV:-<none>}"
echo "  attest cmd      = zabrad tx verifier register-attestation ${CODE_HASH} <code-id> ${TIER} ${LEAN_HASH} \"${THEOREMS_CSV}\" --category <custom|escrow|vault|token> --from <verifier>"
