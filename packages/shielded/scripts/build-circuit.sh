#!/usr/bin/env bash
# Compile the transact circuit and regenerate the committed artifacts:
#   packages/shielded/artifacts/transact.json      (ACIR bytecode + ABI for noir_js)
#   contracts/src/shielded/TransactVerifier.sol    (UltraHonk ZK verifier, keccak transcript)
# Needs nargo 1.0.0 and bb 6.0.0 (noirup / bbup).
set -euo pipefail
export PATH="$HOME/.bb:$HOME/.nargo/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
C="$ROOT/circuits/transact"
cd "$C"
nargo test
nargo compile
bb write_vk -b target/transact.json -o target -t evm
bb write_solidity_verifier -k target/vk -o "$ROOT/contracts/src/shielded/TransactVerifier.sol" -t evm
cp target/transact.json "$ROOT/packages/shielded/artifacts/transact.json"
echo "nargo $(nargo --version | head -1 | awk '{print $4}') / bb $(bb --version)"
