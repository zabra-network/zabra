#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export ZABRA_ROOT="${ROOT_DIR}"
mkdir -p "${ROOT_DIR}/build"
cd "${ROOT_DIR}/chain"
go build -o "${ROOT_DIR}/build/pq-interop" ./cmd/pq-interop
cd "${ROOT_DIR}"

node --experimental-strip-types - <<'TS'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  bytesToHex,
  generateKemKeyPair,
  grantDisclosure,
  hexToBytes,
  marshalWrappedKey,
  openEnvelope,
  sealEnvelope,
  unmarshalWrappedKey,
} from "./sdk/src/index.ts";

const root = process.env.ZABRA_ROOT!;
const binPath = path.join(root, "build", "pq-interop");

function callGo(cmd: string, payload?: unknown): Record<string, string> {
  const out = execFileSync(binPath, [cmd], {
    input: payload ? JSON.stringify(payload) : undefined,
    encoding: "utf8",
  });
  return JSON.parse(out);
}

// 1. TS -> Go: Go generates ML-KEM-768 keypair; TS seals + grants voluntary disclosure; Go opens.
const goAuditor = callGo("keygen");
const tsAlice = generateKemKeyPair();
const tsPlaintext = new TextEncoder().encode('{"from":"ts-sdk","to":"go-pqprivacy","amount_uzbr":"4000000"}');
const tsEnv = await sealEnvelope(tsPlaintext, { alice: tsAlice.publicKey });
const goGrant = await grantDisclosure(tsEnv.dek, hexToBytes(goAuditor.pubkey_hex));
const goGrantFlat = marshalWrappedKey(goGrant);
assert.equal(goGrantFlat.length, 1148, "TS wrapped key must be 1,148 bytes");

const goOpened = callGo("open", {
  seed_hex: goAuditor.seed_hex,
  ciphertext_hex: bytesToHex(tsEnv.ciphertext),
  nonce_hex: bytesToHex(tsEnv.nonce),
  wrapped_key_hex: bytesToHex(goGrantFlat),
});
assert.equal(goOpened.plaintext_hex, bytesToHex(tsPlaintext));
console.log(`PASS [TS -> Go]: ML-KEM-768 + AES-256-GCM voluntary disclosure decrypted in Go (payload_hash=${tsEnv.payloadHashHex.slice(0, 16)}...)`);

// 2. Go -> TS: TS generates ML-KEM-768 keypair; Go seals envelope; TS unmarshals + opens.
const tsAuditor = generateKemKeyPair();
const goPlaintext = new TextEncoder().encode('{"from":"go-pqprivacy","to":"ts-sdk","invoice":"inv-go-2026"}');
const goSealed = callGo("seal-for", {
  plaintext_hex: bytesToHex(goPlaintext),
  recipient_pubkey_hex: bytesToHex(tsAuditor.publicKey),
});
const goWrappedBytes = hexToBytes(goSealed.wrapped_key_hex);
assert.equal(goWrappedBytes.length, 1148, "Go wrapped key must be 1,148 bytes");

const tsCiphertext = hexToBytes(goSealed.ciphertext_hex);
const tsPayloadHash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", tsCiphertext));
assert.equal(bytesToHex(tsPayloadHash), goSealed.payload_hash_hex);

const tsOpened = await openEnvelope(
  tsCiphertext,
  hexToBytes(goSealed.nonce_hex),
  unmarshalWrappedKey(goWrappedBytes),
  tsAuditor.secretKey
);
assert.deepEqual(tsOpened, goPlaintext);
console.log(`PASS [Go -> TS]: ML-KEM-768 + AES-256-GCM envelope decrypted in TS (payload_hash=${goSealed.payload_hash_hex.slice(0, 16)}...)`);
console.log("PASS: Go <-> TypeScript PQ wire-format interoperability verified.");
TS
