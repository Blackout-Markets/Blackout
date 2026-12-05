#!/usr/bin/env bash
# Add one owner confirmation to a pending Safe transaction on Robinhood Chain (4663).
# Usage: ./script/confirm-safe-tx.sh <safeTxHash> <signature>
# Sign the EIP-712 typed data first, e.g.:
#   cast wallet sign --data --from-file deployments/proof-types-4663-safetx.json --ledger
set -euo pipefail
HASH=${1:?usage: $0 <safeTxHash> <signature>}
SIG=${2:?usage: $0 <safeTxHash> <signature>}
BASE=${SAFE_TX_SERVICE:-https://api.safe.global/tx-service/robinhood/api/v1}

curl -sS -X POST "$BASE/multisig-transactions/$HASH/confirmations/" \
  -H 'content-type: application/json' \
  --data "$(jq -n --arg s "$SIG" '{signature:$s}')" \
  -w '\nHTTP %{http_code}\n'

curl -sS "$BASE/multisig-transactions/$HASH/" |
  jq '{nonce, confirmationsRequired, confirmations: (.confirmations | length), trusted, isExecuted}'
