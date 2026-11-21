#!/bin/bash
# Usage: gambit mutate --filename src/shielded/ShieldedVault.sol --outdir $TMPDIR/gm/v, then bash this script.
# Run every Gambit mutant of ShieldedVault.sol against the vault test suites in a scratch copy of contracts/.
set -u
SRC=$(cd "$(dirname "$0")/.." && pwd)
W=$TMPDIR/mc
rm -rf "$W" && mkdir -p "$W"
for d in src test script foundry.toml remappings.txt; do [ -e "$SRC/$d" ] && cp -R "$SRC/$d" "$W/"; done
ln -s "$SRC/lib" "$W/lib"
cd "$W"
export FOUNDRY_INVARIANT_RUNS=32 FOUNDRY_INVARIANT_DEPTH=32 FOUNDRY_FUZZ_RUNS=64
forge build >/dev/null 2>&1 || { echo "baseline build failed"; exit 1; }
OUT=$TMPDIR/mut.tsv; : >"$OUT"
for m in $(ls $TMPDIR/gm/v/mutants | sort -n); do
  f=$(find $TMPDIR/gm/v/mutants/$m -name ShieldedVault.sol)
  cp "$f" src/shielded/ShieldedVault.sol
  rm -rf cache/invariant
  if ! forge build >/dev/null 2>&1; then r=uncompilable
  elif timeout 300 forge test --match-contract 'ShieldedVault|VaultInvariants|ProofRegistry|Funding|VaultGuards|MerkleAppend' >/dev/null 2>&1; then r=SURVIVED
  else r=killed; fi
  printf '%s\t%s\n' "$m" "$r" >>"$OUT"
  cp "$SRC/src/shielded/ShieldedVault.sol" src/shielded/ShieldedVault.sol
done
echo done >>"$OUT"
