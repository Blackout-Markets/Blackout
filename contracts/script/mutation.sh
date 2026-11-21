#!/bin/bash
# Gambit mutation runner. Usage: mutation.sh <src-relative .sol> <forge --match-contract regex> [outdir]
# Example: script/mutation.sh src/shielded/ShieldedVault.sol 'ShieldedVault|VaultInvariants|ProofRegistry|Funding|VaultGuards|MerkleAppend'
# Generates mutants with Gambit, runs each against the matching suites in a scratch copy of contracts/,
# and writes <outdir>/results.tsv (killed | SURVIVED | uncompilable). A hung mutant (timeout) counts as killed.
set -u
SRC=$(cd "$(dirname "$0")/.." && pwd)
FILE=$1
MATCH=$2
OUT=${3:-${TMPDIR:-/tmp}/gambit-$(basename "$FILE" .sol)}
W=$OUT/work
rm -rf "$OUT" && mkdir -p "$W"
for d in src test script foundry.toml remappings.txt; do [ -e "$SRC/$d" ] && cp -R "$SRC/$d" "$W/"; done
ln -s "$SRC/lib" "$W/lib"
(cd "$SRC" && gambit mutate --filename "$FILE" \
  --solc_remappings @openzeppelin/contracts/=lib/openzeppelin-contracts/contracts/ \
  --outdir "$OUT/gm" >/dev/null) || { echo "gambit failed"; exit 1; }
cd "$W"
export FOUNDRY_INVARIANT_RUNS=32 FOUNDRY_INVARIANT_DEPTH=32 FOUNDRY_FUZZ_RUNS=64
forge build >/dev/null 2>&1 || { echo "baseline build failed"; exit 1; }
forge test --match-contract "$MATCH" >/dev/null 2>&1 || { echo "baseline tests fail"; exit 1; }
R=$OUT/results.tsv; : >"$R"
for m in $(ls "$OUT/gm/mutants" | sort -n); do
  f=$(find "$OUT/gm/mutants/$m" -name "$(basename "$FILE")")
  cp "$f" "$FILE"
  rm -rf cache/invariant
  if ! forge build >/dev/null 2>&1; then r=uncompilable
  elif timeout 300 forge test --match-contract "$MATCH" >/dev/null 2>&1; then r=SURVIVED
  else r=killed; fi
  printf '%s\t%s\n' "$m" "$r" >>"$R"
  cp "$SRC/$FILE" "$FILE"
done
cut -f2 "$R" | sort | uniq -c
