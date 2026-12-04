#!/usr/bin/env bash
# Verify every Robinhood Chain mainnet (4663) contract on Sourcify (Blockscout reads Sourcify matches).
# Usage: RPC_URL=<rpc> contracts/script/verify-mainnet.sh [name...]   (read-only, sends no transactions)
set -uo pipefail
cd "$(dirname "$0")/.."
RPC="${RPC_URL:?RPC_URL required}"
OUT="${VERIFY_LOG:-/dev/stdout}"
LIBS=(
  --libraries src/shielded/TransactVerifier.sol:RelationsLib:0x95106E74a137C0B23c35f91748F726DEb209c38f
  --libraries src/shielded/TransactVerifier.sol:ZKTranscriptLib:0xCEaf90b703Cd5f4beD52884d6c4Ca1666Bfae3a4
)
honk_libs() {
  echo "--libraries $1:RelationsLib:0x95106E74a137C0B23c35f91748F726DEb209c38f --libraries $1:ZKTranscriptLib:0xCEaf90b703Cd5f4beD52884d6c4Ca1666Bfae3a4"
}
j() { jq -r ".$2" "deployments/$1-4663.json"; }
# name | address | contract path:name | extra flags
TARGETS=(
  "SettlementFactory|$(j chain SettlementFactory)|src/SettlementFactory.sol:SettlementFactory|"
  "SettlementRegistry|$(j chain SettlementRegistry)|src/SettlementRegistry.sol:SettlementRegistry|"
  "BilateralEscrow|$(j chain BilateralEscrow)|src/BilateralEscrow.sol:BilateralEscrow|"
  "AgreementEngine|$(j chain AgreementEngine)|src/AgreementEngine.sol:AgreementEngine|"
  "TimeCondition|$(j chain TimeCondition)|src/conditions/Conditions.sol:TimeCondition|"
  "SettlementCondition|$(j chain SettlementCondition)|src/conditions/Conditions.sol:SettlementCondition|"
  "AttestationCondition|$(j chain AttestationCondition)|src/conditions/Conditions.sol:AttestationCondition|"
  "DeadlineCondition|$(j chain DeadlineCondition)|src/conditions/Conditions.sol:DeadlineCondition|"
  "ObjectionCondition|$(j chain ObjectionCondition)|src/conditions/Conditions.sol:ObjectionCondition|"
  "CompositeCondition|$(j chain CompositeCondition)|src/conditions/CompositeCondition.sol:CompositeCondition|"
  "PriceTriggerCondition|$(j chain PriceTriggerCondition)|src/conditions/PriceTriggerCondition.sol:PriceTriggerCondition|"
  "ShieldedVault|$(j shielded-chain ShieldedVault)|src/shielded/ShieldedVault.sol:ShieldedVault|"
  "TransactHonk|$(j shielded-chain HonkVerifier)|src/shielded/TransactVerifier.sol:HonkVerifier|$(honk_libs src/shielded/TransactVerifier.sol)"
  "ProofRegistry|$(j shielded-chain ProofRegistry)|src/proofs/ProofRegistry.sol:ProofRegistry|"
  "ProofCondition|$(j shielded-chain ProofCondition)|src/proofs/ProofCondition.sol:ProofCondition|"
  "FundingHonk|0x20FBA535faa47Eef7d55247f19201E632510b4dC|src/proofs/verifiers/FundingHonk.sol:HonkVerifier|$(honk_libs src/proofs/verifiers/FundingHonk.sol)"
  "FundingVerifier|$(j shielded-chain FundingVerifier)|src/proofs/FundingVerifier.sol:FundingVerifier|"
  "AuthorizationHonk|$(j shielded-chain AuthorizationVerifier)|src/proofs/verifiers/AuthorizationHonk.sol:HonkVerifier|$(honk_libs src/proofs/verifiers/AuthorizationHonk.sol)"
  "EligibilityHonk|0x967BE34f91318c056eC93CA8d72BEe66f5BbD383|src/proofs/verifiers/EligibilityHonk.sol:HonkVerifier|$(honk_libs src/proofs/verifiers/EligibilityHonk.sol)"
  "EligibilityVerifier|$(j shielded-chain EligibilityVerifier)|src/proofs/EligibilityVerifier.sol:EligibilityVerifier|"
  "FundingCondition|$(j shielded-chain FundingCondition)|src/proofs/FundingCondition.sol:FundingCondition|"
  "PriceLimitHonk|$(j shielded-chain PriceLimitVerifier)|src/proofs/verifiers/PriceLimitHonk.sol:HonkVerifier|$(honk_libs src/proofs/verifiers/PriceLimitHonk.sol)"
  "PriceLimitCondition|$(j shielded-chain PriceLimitCondition)|src/proofs/PriceLimitCondition.sol:PriceLimitCondition|"
  "RelationsLib|0x95106E74a137C0B23c35f91748F726DEb209c38f|src/shielded/TransactVerifier.sol:RelationsLib|"
  "ZKTranscriptLib|0xCEaf90b703Cd5f4beD52884d6c4Ca1666Bfae3a4|src/shielded/TransactVerifier.sol:ZKTranscriptLib|"
  "TimelockController|$(j governance-chain TimelockController)|lib/openzeppelin-contracts/contracts/governance/TimelockController.sol:TimelockController|"
  "AdminGate|$(j governance-chain AdminGate)|src/governance/AdminGate.sol:AdminGate|"
  "AgentAccount|$(jq -r .agentAccount deployments/agent-proof-4663.json)|src/agents/AgentAccount.sol:AgentAccount|"
)
for t in "${TARGETS[@]}"; do
  IFS='|' read -r name addr path extra <<<"$t"
  if [ $# -gt 0 ] && ! printf '%s\n' "$@" | grep -qx "$name"; then continue; fi
  # shellcheck disable=SC2086
  res=$(timeout 240 forge verify-contract "$addr" "$path" --chain-id 4663 --verifier sourcify --rpc-url "$RPC" \
    --guess-constructor-args --watch $extra 2>&1 | grep -oiE "Status: \`[a-z_]+\`|already verified|partial|error[^\n]{0,140}" | head -1)
  echo "$name $addr ${res:-no result}" >>"$OUT"
done
