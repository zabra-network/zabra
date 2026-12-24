# Multi-stage Linux build for Zabra L1 (zabrad + Rust Winterfell STARK verifier + libwasmvm)

# Stage 1: Build Rust post-quantum Poseidon2 ZK-STARK staticlib & CLI
FROM rust:1.86-bookworm AS rust-builder

WORKDIR /src/crypto/zabra-stark
COPY crypto/zabra-stark/Cargo.toml crypto/zabra-stark/Cargo.lock ./
COPY crypto/zabra-stark/include ./include
COPY crypto/zabra-stark/src ./src
RUN cargo build --release

# Stage 2: Build Go zabrad linking libzabra_stark.a and libwasmvm
FROM golang:1.27-bookworm AS go-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates git curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=rust-builder /src/crypto/zabra-stark/include/zabra_stark.h /src/crypto/zabra-stark/include/zabra_stark.h
COPY --from=rust-builder /src/crypto/zabra-stark/target/release/libzabra_stark.a /src/crypto/zabra-stark/target/release/libzabra_stark.a

WORKDIR /src/chain
COPY chain/go.mod chain/go.sum ./
RUN go mod download

COPY chain/ ./
RUN CGO_ENABLED=1 go build -trimpath -o /out/zabrad ./cmd/zabrad

# Bundle the exact libwasmvm shared library required by wasmvm/v3
RUN WASMVM_LIB="$(find /go/pkg/mod/github.com/!cosm!wasm/wasmvm -name 'libwasmvm.*.so' | head -n 1)" && \
    cp "$WASMVM_LIB" /out/

# Stage 3: Minimal hardened runtime image
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates jq curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=go-builder /out/zabrad /usr/local/bin/zabrad
COPY --from=rust-builder /src/crypto/zabra-stark/target/release/zabra-stark-cli /usr/local/bin/zabra-stark-cli
COPY --from=go-builder /out/libwasmvm.*.so /usr/lib/
RUN ldconfig && useradd -m -s /bin/bash zabra

USER zabra
WORKDIR /home/zabra
EXPOSE 26656 26657 1317 9090

ENTRYPOINT ["zabrad"]
CMD ["start"]
