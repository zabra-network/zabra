.PHONY: build build-stark build-stark-wasm test program-test build-programs verify-programs sdk-check interop-test watchtower devnet-init faucet playground rpc-gateway bench localnet-start localnet-stop localnet-test docker-build proto-gen

BINARY := build/zabrad
CARGO_FLAGS ?=

build-stark:
	@mkdir -p build
	cd crypto/zabra-stark && RUSTC="$(shell rustup which rustc)" RUSTDOC="$(shell rustup which rustdoc)" cargo build --release $(CARGO_FLAGS)
	cp crypto/zabra-stark/target/release/zabra-stark-cli build/zabra-stark-cli
	@echo "Built libzabra_stark.a and build/zabra-stark-cli"

build-stark-wasm:
	@mkdir -p sdk/wasm
	cd crypto/zabra-stark-wasm && RUSTC="$(shell rustup which rustc)" RUSTDOC="$(shell rustup which rustdoc)" cargo build --release --target wasm32-unknown-unknown $(CARGO_FLAGS)
	wasm-opt -Os --strip-debug crypto/zabra-stark-wasm/target/wasm32-unknown-unknown/release/zabra_stark_wasm.wasm -o sdk/wasm/zabra_stark_wasm.wasm
	@echo "Built sdk/wasm/zabra_stark_wasm.wasm"

watchtower:
	node --experimental-strip-types scripts/zabra_watchtower.ts --rest http://127.0.0.1:1317 --once

devnet-init: build
	./deploy/devnet/init_devnet.sh --chain-id zabra-devnet-1

faucet:
	node --experimental-strip-types scripts/zabra_faucet.ts --rest http://127.0.0.1:1317 --rpc http://127.0.0.1:26657 --chain-id zabra-local-1 --port 4500

playground:
	node --experimental-strip-types scripts/zabra_playground_server.ts --rest http://127.0.0.1:1317 --faucet http://127.0.0.1:4500 --port 4600

rpc-gateway:
	node --experimental-strip-types scripts/zabra_rpc_gateway.ts --rpc http://127.0.0.1:26657 --rest http://127.0.0.1:1317 --port 4700

bench:
	node --experimental-strip-types scripts/zabra_bench.ts --rest http://127.0.0.1:1317 --rpc http://127.0.0.1:26657 --chain-id zabra-local-1 --faucet-url http://127.0.0.1:4500 --suite all --workers 8 --txs-per-worker 5 --stark-txs 4

build: build-stark
	@mkdir -p build
	cd chain && CGO_ENABLED=1 go build -o ../$(BINARY) ./cmd/zabrad
	@echo "Built $(BINARY)"

test:
	cd chain && go test -v ./...

program-test:
	rustup run stable cargo test --manifest-path programs/zabra-escrow/core/Cargo.toml --lib
	rustup run stable cargo test --manifest-path programs/zabra-vault/core/Cargo.toml --lib
	rustup run stable cargo test --manifest-path programs/zabra-token/core/Cargo.toml --lib
	rustup run stable cargo test --manifest-path programs/zabra-nft/core/Cargo.toml --lib
	rustup run stable cargo test --manifest-path programs/zabra-amm/core/Cargo.toml --lib

build-programs:
	for p in zabra-escrow zabra-vault zabra-token zabra-nft zabra-amm; do \
		(cd programs/$$p/contract && RUSTC="$(shell rustup which rustc)" RUSTDOC="$(shell rustup which rustdoc)" cargo build --release --target wasm32-unknown-unknown $(CARGO_FLAGS)); \
		crate=$$(echo $$p | tr '-' '_')_contract.wasm; \
		wasm-opt -Os --strip-debug --enable-bulk-memory --enable-sign-ext --llvm-memory-copy-fill-lowering --signext-lowering \
			programs/$$p/contract/target/wasm32-unknown-unknown/release/$$crate \
			-o programs/$$p/contract/target/wasm32-unknown-unknown/release/$$crate.opt; \
		mv programs/$$p/contract/target/wasm32-unknown-unknown/release/$$crate.opt \
			programs/$$p/contract/target/wasm32-unknown-unknown/release/$$crate; \
	done

verify-programs:
	./scripts/zabra_verify.sh programs/zabra-escrow
	./scripts/zabra_verify.sh programs/zabra-vault
	./scripts/zabra_verify.sh programs/zabra-token
	lean programs/zabra-nft/verification/NftSpec.lean
	lean programs/zabra-amm/verification/AmmSpec.lean
	lean programs/zabra-confidential/verification/ConfidentialPoolSpec.lean

sdk-check:
	cd sdk && npm run typecheck && npm test

interop-test:
	./scripts/test_pq_interop.sh

proto-gen:
	cd chain/proto && buf generate --template buf.gen.yaml
	mv chain/github.com/zabra-network/zabra/chain/x/kya/types/kya.pb.go chain/x/kya/types/
	mv chain/github.com/zabra-network/zabra/chain/x/disclosure/types/disclosure.pb.go chain/x/disclosure/types/
	mv chain/github.com/zabra-network/zabra/chain/x/settlement/types/settlement.pb.go chain/x/settlement/types/
	mv chain/github.com/zabra-network/zabra/chain/x/verifier/types/verifier.pb.go chain/x/verifier/types/
	mv chain/github.com/zabra-network/zabra/chain/x/confidential/types/confidential.pb.go chain/x/confidential/types/
	mv chain/github.com/zabra-network/zabra/chain/x/issuer/types/issuer.pb.go chain/x/issuer/types/
	mv chain/github.com/zabra-network/zabra/chain/x/tokenfactory/types/tokenfactory.pb.go chain/x/tokenfactory/types/
	rm -rf chain/github.com

localnet-start: build
	./scripts/localnet.sh

localnet-stop:
	./scripts/stop_localnet.sh

localnet-test: build
	./scripts/test_localnet.sh

docker-build:
	docker build -t zabra-network/zabrad:latest .
