#!/usr/bin/env bash
# Compile the M4b/M4c proof circuits and regenerate the committed artifacts:
#   packages/circuits/artifacts/<name>.json               (ACIR bytecode + ABI for noir_js)
#   contracts/src/proofs/verifiers/<Name>Honk.sol         (UltraHonk ZK verifier, keccak transcript)
# Needs nargo 1.0.0 and bb 6.0.0 (noirup / bbup).
set -euo pipefail
export PATH="$HOME/.bb:$HOME/.nargo/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
(cd "$ROOT/circuits/lib" && nargo test)
for pair in funding:Funding authorization:Authorization eligibility:Eligibility price_limit:PriceLimit; do
  name="${pair%%:*}"; sol="${pair##*:}"
  cd "$ROOT/circuits/$name"
  nargo test
  nargo compile
  bb write_vk -b "target/$name.json" -o target -t evm
  bb write_solidity_verifier -k target/vk -o "$ROOT/contracts/src/proofs/verifiers/${sol}Honk.sol" -t evm
  cp "target/$name.json" "$ROOT/packages/circuits/artifacts/$name.json"
  echo "$name: $(bb gates -b "target/$name.json" 2>/dev/null | grep -o '"circuit_size": *[0-9]*' | head -1)"
done
echo "nargo $(nargo --version | head -1 | awk '{print $4}') / bb $(bb --version)"
