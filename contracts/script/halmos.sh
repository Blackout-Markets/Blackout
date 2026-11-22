#!/usr/bin/env bash
# Run every Halmos symbolic check (functions named check_*).
# Usage: bash script/halmos.sh            (from contracts/)
# Needs halmos >= 0.3 on PATH (uv tool install halmos).
set -euo pipefail
cd "$(dirname "$0")/.."
# forge's dynamic test linking rewrites `new X` into the deployCode cheat, which Halmos does not support.
export FOUNDRY_DYNAMIC_TEST_LINKING=false
forge build --force --ast -q
halmos --contract MerkleAppendTest
halmos --contract CompositeSymbolicTest --loop 4
halmos --contract RegistrySymbolicTest
halmos --contract EscrowSymbolicTest --loop 3
halmos --contract VaultSymbolicTest
