#!/usr/bin/env bash
# Build the audit hand-off bundle from a CLEAN tree at HEAD:
#   ./contracts/script/audit-bundle.sh [outdir]      (default: ./audit-bundle, gitignored)
# Produces blackout-audit-<commit>.tar.gz (git archive of the scope) + MANIFEST.txt with:
#   commit, toolchain versions, sha256 of every in-scope file, forge test summary, and whether the generated UltraHonk
#   verifiers + circuit artifacts are byte-identical to a fresh rebuild from the Noir sources (nargo 1.0.0 / bb 6.0.0).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
OUT="${1:-$ROOT/audit-bundle}"
[ -z "$(git status --porcelain)" ] || { echo "tree not clean: commit first (the bundle must match a commit)"; exit 1; }
export PATH="$HOME/.bb:$HOME/.nargo/bin:$PATH"
C=$(git rev-parse --short=12 HEAD)
SCOPE=(contracts/src contracts/script contracts/test contracts/foundry.toml contracts/deployments circuits
  packages/circuits/artifacts packages/circuits/scripts packages/shielded/scripts docs SECURITY.md README.md)
mkdir -p "$OUT"
M="$OUT/MANIFEST.txt"

{
  echo "BLACKOUT audit bundle"
  echo "commit $(git rev-parse HEAD)"
  echo "date   $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo
  echo "## toolchain"
  echo "forge  $(forge --version | head -1)"
  echo "solc   0.8.30 (foundry.toml), evm cancun, optimizer 10000 runs"
  echo "nargo  $(nargo --version 2>/dev/null | head -1 || echo missing)"
  echo "bb     $(bb --version 2>/dev/null || echo missing)"
  git submodule status | sed 's/^/lib    /'
} > "$M"

echo "running forge test"
T=$( (cd contracts && forge test 2>&1) | grep -E "^Ran [0-9]+ test suites|^Encountered [0-9]+ failing" | tail -1 || true)
echo "tests  ${T:-forge test produced no summary}" >> "$M"

echo "rebuilding circuits + verifiers to check reproducibility"
REPRO="skipped (nargo/bb not installed)"
if command -v nargo >/dev/null && command -v bb >/dev/null; then
  GEN=(contracts/src/proofs/verifiers contracts/src/shielded/TransactVerifier.sol packages/circuits/artifacts packages/shielded/artifacts)
  if bash packages/circuits/scripts/build-circuits.sh >/dev/null 2>&1 && bash packages/shielded/scripts/build-circuit.sh >/dev/null 2>&1; then
    # bb output is compared ignoring whitespace (committed verifiers were line-wrapped once), artifacts ignoring
    # file_map (absolute source paths of the build machine); bytecode, ABI and every VK constant must match exactly.
    BAD=$(python3 - <<'PY'
import json, re, subprocess
bad = []
for f in subprocess.check_output(["git", "diff", "--name-only"], text=True).split():
    old = subprocess.check_output(["git", "show", "HEAD:" + f], text=True)
    new = open(f).read()
    if f.endswith(".json"):
        a, b = json.loads(old), json.loads(new)
        a.pop("file_map", None); b.pop("file_map", None)
        same = a == b
    else:
        same = re.sub(r"\s+", "", old) == re.sub(r"\s+", "", new)
    if not same:
        bad.append(f)
print(" ".join(bad))
PY
)
    if [ -z "$BAD" ]; then REPRO="identical to a fresh rebuild (whitespace and file_map paths ignored)"; else REPRO="DIFFERS from a fresh rebuild: $BAD"; fi
  else
    REPRO="rebuild FAILED"
  fi
  git checkout -q -- "${GEN[@]}" contracts/src packages 2>/dev/null || true
  git clean -fdq -- circuits/*/target 2>/dev/null || true
fi
echo "verif  $REPRO" >> "$M"

{
  echo
  echo "## sha256 (git ls-files of the scope)"
  git ls-files -- "${SCOPE[@]}" | while read -r f; do shasum -a 256 "$f"; done
} >> "$M"

git archive --format=tar.gz --prefix="blackout-$C/" -o "$OUT/blackout-audit-$C.tar.gz" HEAD -- "${SCOPE[@]}"
(cd "$OUT" && shasum -a 256 "blackout-audit-$C.tar.gz" > "blackout-audit-$C.tar.gz.sha256")
[ -z "$(git status --porcelain)" ] || { echo "warning: rebuild left changes in the tree"; git status --short; }
echo "wrote $OUT/blackout-audit-$C.tar.gz"
sed -n '1,/^## sha256/p' "$M"
