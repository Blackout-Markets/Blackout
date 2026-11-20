#!/usr/bin/env bash
# Mainnet deploy rehearsal on a LOCAL anvil fork of Robinhood Chain 4663. Never broadcasts to mainnet.
#   RH_MAINNET_RPC_URL=... ./script/rehearse-mainnet.sh
# Runs the exact mainnet path from docs/OPERATIONS.md against forked state:
#   1. 2-of-3 Safe v1.4.1 (canonical factory on 4663; anvil accounts 1-3 as signers)
#   2. DeployShielded + DeployT1 with I_UNDERSTAND_MAINNET/AUDIT_REF/OWNER=<safe> and the real Stock Tokens
#   3. DeployGovernance (GUARDIAN=<safe>, MIN_DELAY=172800): AdminGate + timelock take ownership
#   4. preflight.sh --mainnet must PASS
#   5. Safe 2-of-3 execTransaction: guardian tightens a cap instantly; a loosening reverts; deployer has no power
# Deployer = anvil key 0 (fork only). Outputs move to deployments/rehearsal-4663/ (gitignored) so they can never be
# mistaken for real mainnet deployments.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${RH_MAINNET_RPC_URL:?set RH_MAINNET_RPC_URL}"
PORT=${PORT:-8547}
R=http://127.0.0.1:$PORT
OUT=deployments/rehearsal-4663
for f in chain-4663.json shielded-chain-4663.json governance-chain-4663.json; do
  [ ! -f "deployments/$f" ] || { echo "deployments/$f exists (real mainnet?): refusing"; exit 1; }
done
! ls -d broadcast/*/4663 >/dev/null 2>&1 || { echo "broadcast/*/4663 exists (real mainnet broadcast?): refusing"; exit 1; }
mask() { sed -E 's#https?://[^ )"]*#<url>#g'; }
step() { printf '\n== %s\n' "$1"; }

anvil --fork-url "$RH_MAINNET_RPC_URL" --port "$PORT" --silent --code-size-limit 200000 --gas-limit 300000000 &
ANVIL=$!
cleanup() {
  kill "$ANVIL" 2>/dev/null || true
  mkdir -p "$OUT"
  for f in chain-4663.json shielded-chain-4663.json governance-chain-4663.json; do
    [ -f "deployments/$f" ] && mv "deployments/$f" "$OUT/$f"
  done
  rm -rf broadcast/*/4663 # fork txs, never real mainnet broadcasts
  return 0
}
trap cleanup EXIT
for _ in $(seq 60); do cast chain-id --rpc-url "$R" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$R")" = 4663 ] || { echo "fork is not chain 4663"; exit 1; }

MN="test test test test test test test test test test test junk"
K0=$(cast wallet private-key "$MN" 0)
DEPLOYER=$(cast wallet address "$K0")
S1K=$(cast wallet private-key "$MN" 1); S2K=$(cast wallet private-key "$MN" 2); S3K=$(cast wallet private-key "$MN" 3)
S1=$(cast wallet address "$S1K"); S2=$(cast wallet address "$S2K"); S3=$(cast wallet address "$S3K")
Z=0x0000000000000000000000000000000000000000
# Real Robinhood Stock Tokens on 4663 (packages/market-data snapshot)
TSLA=0x322F0929c4625eD5bAd873c95208D54E1c003b2d
AMZN=0x12f190a9F9d7D37a250758b26824B97CE941bF54
NVDA=0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC
ASSETS="$TSLA,$AMZN,$NVDA"
CAPS="10000000000000000000,10000000000000000000,10000000000000000000" # 10 each: start low

step "Safe 2-of-3 (v1.4.1)"
FACTORY=0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67
SINGLETON=0x29fcB43b46531BcA003ddC8FCB67FFE91900C762
FALLBACK=0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99
INIT=$(cast calldata 'setup(address[],uint256,address,bytes,address,address,uint256,address)' "[$S1,$S2,$S3]" 2 $Z 0x $FALLBACK $Z 0 $Z)
NONCE=$(date +%s)
SAFE=$(cast call $FACTORY 'createProxyWithNonce(address,bytes,uint256)(address)' $SINGLETON "$INIT" "$NONCE" --from "$DEPLOYER" --rpc-url "$R")
cast send $FACTORY 'createProxyWithNonce(address,bytes,uint256)' $SINGLETON "$INIT" "$NONCE" --private-key "$K0" --rpc-url "$R" >/dev/null
echo "safe $SAFE threshold $(cast call "$SAFE" 'getThreshold()(uint256)' --rpc-url "$R") owners $(cast call "$SAFE" 'getOwners()(address[])' --rpc-url "$R")"

step "Mainnet guards refuse a bad deploy"
if I_UNDERSTAND_MAINNET=yes AUDIT_REF=rehearsal OWNER=$S1 ASSETS=$ASSETS forge script script/DeployT1.s.sol \
  --rpc-url "$R" --private-key "$K0" --broadcast >/dev/null 2>&1; then echo "FAIL: EOA owner accepted"; exit 1; fi
echo "ok  EOA owner refused"
if OWNER=$SAFE ASSETS=$ASSETS forge script script/DeployT1.s.sol --rpc-url "$R" --private-key "$K0" --broadcast >/dev/null 2>&1; then
  echo "FAIL: missing I_UNDERSTAND_MAINNET accepted"; exit 1; fi
echo "ok  missing I_UNDERSTAND_MAINNET/AUDIT_REF refused"

export I_UNDERSTAND_MAINNET=yes AUDIT_REF=rehearsal OWNER=$SAFE ASSETS=$ASSETS
step "DeployShielded"
CAPS=$CAPS forge script script/DeployShielded.s.sol --rpc-url "$R" --private-key "$K0" --broadcast --disable-code-size-limit 2>&1 | grep -E "wrote|Error|error" | mask
step "DeployT1"
forge script script/DeployT1.s.sol --rpc-url "$R" --private-key "$K0" --broadcast 2>&1 | grep -E "wrote|Error|error" | mask
step "DeployGovernance"
GUARDIAN=$SAFE MIN_DELAY=172800 forge script script/DeployGovernance.s.sol --rpc-url "$R" --private-key "$K0" --broadcast 2>&1 | grep -E "wrote|Error|error" | mask

step "preflight --mainnet"
RPC_URL=$R ./script/preflight.sh --mainnet | mask

get() { python3 -c "import json;print(json.load(open('$1'))['$2'])"; }
VAULT=$(get deployments/shielded-chain-4663.json ShieldedVault)
F=$(get deployments/chain-4663.json SettlementFactory)
GATE=$(get deployments/governance-chain-4663.json AdminGate)
TL=$(get deployments/governance-chain-4663.json TimelockController)

# Safe execTransaction with pre-approved hashes (approveHash by 2 owners, v=1 signatures sorted by owner).
safe_exec() { # to data -> exit status of execTransaction
  local to=$1 data=$2 n h sigs a
  n=$(cast call "$SAFE" 'nonce()(uint256)' --rpc-url "$R" | awk '{print $1}')
  h=$(cast call "$SAFE" 'getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)' \
    "$to" 0 "$data" 0 0 0 0 $Z $Z "$n" --rpc-url "$R")
  cast send "$SAFE" 'approveHash(bytes32)' "$h" --private-key "$S1K" --rpc-url "$R" >/dev/null
  cast send "$SAFE" 'approveHash(bytes32)' "$h" --private-key "$S2K" --rpc-url "$R" >/dev/null
  sigs=0x
  for a in $(printf '%s\n%s\n' "$S1" "$S2" | tr '[:upper:]' '[:lower:]' | sort); do
    sigs="$sigs$(printf '%064s' "${a#0x}" | tr ' ' 0)$(printf '%064d' 0)01"
  done
  cast send "$SAFE" 'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)' \
    "$to" 0 "$data" 0 0 0 0 $Z $Z "$sigs" --private-key "$S3K" --rpc-url "$R" --json 2>/dev/null |
    python3 -c "import json,sys;d=json.load(sys.stdin);d=d.get('data',d);print(d.get('status'))" 2>/dev/null || echo revert
}
cap() { cast call "$VAULT" 'depositCap(address)(uint256)' "$TSLA" --rpc-url "$R" | awk '{print $1}'; }

step "Governance behaviour"
pass=1
cast send "$VAULT" 'setDepositCap(address,uint256)' "$TSLA" 0 --private-key "$K0" --rpc-url "$R" >/dev/null 2>&1 &&
  { echo "FAIL deployer still controls the vault"; pass=0; } || echo "ok  deployer has no power over the vault"
before=$(cap)
safe_exec "$GATE" "$(cast calldata 'lowerDepositCap(address,uint256)' "$TSLA" 1000000000000000000)" >/dev/null
[ "$(cap)" = 1000000000000000000 ] && echo "ok  Safe 2-of-3 tightened TSLA cap instantly ($before -> $(cap))" || { echo "FAIL tighten: cap $(cap)"; pass=0; }
# safeTxGas=0: a reverting inner call reverts the whole execTransaction (GS013), so "not 0x1" = refused.
st=$(safe_exec "$GATE" "$(cast calldata 'lowerDepositCap(address,uint256)' "$TSLA" 5000000000000000000)")
[ "$st" != 0x1 ] && [ "$(cap)" = 1000000000000000000 ] && echo "ok  raising via the guardian path reverts (NotTightening)" || { echo "FAIL loosen was not refused"; pass=0; }
RAISE=$(cast calldata 'execute(address,bytes)' "$VAULT" "$(cast calldata 'setDepositCap(address,uint256)' "$TSLA" 5000000000000000000)")
[ "$(safe_exec "$TL" "$(cast calldata 'schedule(address,uint256,bytes,bytes32,bytes32,uint256)' "$GATE" 0 "$RAISE" 0x$(printf '%064d' 0) 0x$(printf '%064d' 0) 172800)")" = 0x1 ] && echo "ok  Safe scheduled the raise on the timelock (48 h)" || { echo "FAIL schedule"; pass=0; }
st=$(safe_exec "$TL" "$(cast calldata 'execute(address,uint256,bytes,bytes32,bytes32)' "$GATE" 0 "$RAISE" 0x$(printf '%064d' 0) 0x$(printf '%064d' 0))")
[ "$st" != 0x1 ] && [ "$(cap)" = 1000000000000000000 ] && echo "ok  timelocked raise refused before 48 h" || { echo "FAIL early execute"; pass=0; }
cast rpc evm_increaseTime 172801 --rpc-url "$R" >/dev/null; cast rpc evm_mine --rpc-url "$R" >/dev/null
safe_exec "$TL" "$(cast calldata 'execute(address,uint256,bytes,bytes32,bytes32)' "$GATE" 0 "$RAISE" 0x$(printf '%064d' 0) 0x$(printf '%064d' 0))" >/dev/null
[ "$(cap)" = 5000000000000000000 ] && echo "ok  timelocked raise executed after 48 h (cap $(cap))" || { echo "FAIL timelock execute: cap $(cap)"; pass=0; }

[ $pass = 1 ] && echo "rehearsal PASSED" || { echo "rehearsal FAILED"; exit 1; }
