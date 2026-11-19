#!/usr/bin/env bash
# Launch preflight: checks a deployed BLACKOUT stack ON CHAIN against contracts/deployments/*-<chainId>.json.
#   RPC_URL=... ./script/preflight.sh [--mainnet]
# Fails (exit 1) on: missing bytecode, chainId mismatch, factory module/condition wiring off, owner not as recorded,
# pending ownership transfer not accepted. With --mainnet also: every owner must be a contract (Safe), not an EOA,
# and no test token may be deployed. Read-only; needs only an RPC, never a key.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${RPC_URL:?set RPC_URL}"
MAINNET=${1:-}
CHAIN=$(cast chain-id --rpc-url "$RPC_URL")
T1=deployments/chain-$CHAIN.json
T3=deployments/shielded-chain-$CHAIN.json
fail=0
ok() { printf '  ok    %s\n' "$1"; }
bad() { printf '  FAIL  %s\n' "$1"; fail=1; }
get() { python3 -c "import json,sys;print(json.load(open('$1')).get('$2') or '')"; }
call() { cast call "$1" "$2" ${3:-} --rpc-url "$RPC_URL" 2>/dev/null || echo ERR; }
lc() { tr '[:upper:]' '[:lower:]'; }

echo "chain $CHAIN ($RPC_URL)"
[ -f "$T1" ] || { echo "no $T1"; exit 1; }

for f in "$T1" "$T3"; do
  [ -f "$f" ] || { bad "$f missing"; continue; }
  [ "$(get "$f" chainId)" = "$CHAIN" ] && ok "$f chainId" || bad "$f chainId != $CHAIN"
  for name in $(python3 -c "import json;d=json.load(open('$f'));print(' '.join(k for k,v in d.items() if isinstance(v,str) and v.startswith('0x') and k not in('owner','testToken')))"); do
    a=$(get "$f" "$name")
    [ "$(cast code "$a" --rpc-url "$RPC_URL")" != "0x" ] && ok "$name has code" || bad "$name $a has no code"
  done
done

F=$(get "$T1" SettlementFactory)
for m in BilateralEscrow AgreementEngine; do
  [ "$(call "$F" 'isModule(address)(bool)' "$(get "$T1" $m)")" = true ] && ok "factory module $m" || bad "factory module $m not allowed"
done
for c in TimeCondition SettlementCondition AttestationCondition DeadlineCondition CompositeCondition; do
  [ "$(call "$F" 'isCondition(address)(bool)' "$(get "$T1" $c)")" = true ] && ok "factory condition $c" || bad "factory condition $c not allowed"
done

check_owner() { # file contractName
  local a want own pend
  a=$(get "$1" "$2"); want=$(get "$1" owner | lc)
  [ -n "$a" ] || return 0
  own=$(call "$a" 'owner()(address)' | lc); pend=$(call "$a" 'pendingOwner()(address)' | lc)
  [ "$own" = "$want" ] && ok "$2 owner = recorded owner" || bad "$2 owner $own != recorded $want"
  [ "$pend" = 0x0000000000000000000000000000000000000000 ] && ok "$2 no pending transfer" || bad "$2 pendingOwner $pend has not accepted"
  if [ "$MAINNET" = --mainnet ]; then
    [ "$(cast code "$own" --rpc-url "$RPC_URL")" != "0x" ] && ok "$2 owner is a contract" || bad "$2 owner $own is an EOA"
  fi
}
check_owner "$T1" SettlementFactory
[ -f "$T3" ] && { check_owner "$T3" ShieldedVault; check_owner "$T3" ProofRegistry; }
if [ "$MAINNET" = --mainnet ] && [ -f "$T3" ]; then
  t=$(get "$T3" testToken)
  [ -z "$t" ] || [ "$t" = 0x0000000000000000000000000000000000000000 ] && ok "no test token" || bad "test token $t deployed"
fi

[ $fail = 0 ] && echo "preflight PASSED" || echo "preflight FAILED"
exit $fail
