#!/usr/bin/env python3
"""Build the Safe batch for: register 3 proof types + allow-list ZkPassProofCondition (one 48 h timelock op).
Writes Safe Transaction Builder JSONs (schedule / execute) and the EIP-712 SafeTx for nonce = Safe.nonce().
Usage: RPC=http://... python3 script/build-proof-types-safe-batch.py  (read-only; signs nothing)."""
import json, os, subprocess, time

RPC = os.environ["RPC"]
D = "deployments"
SAFE = "0x249a6042c62CA1eaB6eceb894606Ad8E67F1Db8A"
TL = "0x0d7CC42E14713b54a9B88F7B2C3D3a78304fA335"
GATE = "0x59E7D4B0cCBE0FFB0D71626735A538a1314310B9"
DELAY = 172800


def cast(*a):
    return subprocess.check_output(["cast", *a], text=True).strip()


pt = json.load(open(f"{D}/proof-types-4663.json"))
zk = json.load(open(f"{D}/zkpass-chain-4663.json"))
factory = json.load(open(f"{D}/chain-4663.json"))["SettlementFactory"]
PR = pt["ProofRegistry"]
inner = [
    (PR, cast("calldata", "registerProofType(bytes32,address)", cast("keccak", "blackout.proof.ownership.v1"), pt["OwnershipVerifier"])),
    (PR, cast("calldata", "registerProofType(bytes32,address)", cast("keccak", "blackout.proof.credential.v1"), pt["CredentialVerifier"])),
    (PR, cast("calldata", "registerProofType(bytes32,address)", cast("keccak", "blackout.proof.settlement-dependency.v1"), pt["SettlementDependencyVerifier"])),
    (factory, cast("calldata", "setCondition(address,bool)", zk["ZkPassProofCondition"], "true")),
]
datas = [cast("calldata", "execute(address,bytes)", t, d) for t, d in inner]
targets = "[" + ",".join([GATE] * 4) + "]"
values = "[0,0,0,0]"
payloads = "[" + ",".join(datas) + "]"
salt = cast("keccak", "blackout.proof-types+zkpass-condition.v1")
pred = "0x" + "00" * 32
op = cast("call", TL, "hashOperationBatch(address[],uint256[],bytes[],bytes32,bytes32)(bytes32)", targets, values, payloads, pred, salt, "--rpc-url", RPC)
schedule = cast("calldata", "scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)", targets, values, payloads, pred, salt, str(DELAY))
execute = cast("calldata", "executeBatch(address[],uint256[],bytes[],bytes32,bytes32)", targets, values, payloads, pred, salt)
nonce = int(cast("call", SAFE, "nonce()(uint256)", "--rpc-url", RPC).split()[0])
desc = (
    f"Via AdminGate {GATE}: register ownership.v1 / credential.v1 / settlement-dependency.v1 on ProofRegistry {PR} "
    f"and allow-list ZkPassProofCondition {zk['ZkPassProofCondition']} on SettlementFactory {factory}. Timelock op {op}."
)


def builder(name, data, extra):
    return {
        "version": "1.0",
        "chainId": "4663",
        "createdAt": int(time.time() * 1000),
        "meta": {"name": name, "description": desc + extra, "txBuilderVersion": "1.17.0"},
        "transactions": [{"to": TL, "value": "0", "data": data}],
    }


json.dump(builder("BLACKOUT proof types + zkPass condition: schedule (48h)", schedule, f" Wait {DELAY}s, then run the execute batch."), open(f"{D}/proof-types-4663-safe-schedule.json", "w"), indent=2)
json.dump(builder("BLACKOUT proof types + zkPass condition: execute", execute, " Only after the 48 h delay."), open(f"{D}/proof-types-4663-safe-execute.json", "w"), indent=2)
zero = "0x" + "00" * 20
safetx = {
    "types": {
        "EIP712Domain": [{"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}],
        "SafeTx": [
            {"name": "to", "type": "address"}, {"name": "value", "type": "uint256"}, {"name": "data", "type": "bytes"},
            {"name": "operation", "type": "uint8"}, {"name": "safeTxGas", "type": "uint256"}, {"name": "baseGas", "type": "uint256"},
            {"name": "gasPrice", "type": "uint256"}, {"name": "gasToken", "type": "address"}, {"name": "refundReceiver", "type": "address"},
            {"name": "nonce", "type": "uint256"},
        ],
    },
    "primaryType": "SafeTx",
    "domain": {"chainId": 4663, "verifyingContract": SAFE},
    "message": {"to": TL, "value": "0", "data": schedule, "operation": 0, "safeTxGas": "0", "baseGas": "0", "gasPrice": "0", "gasToken": zero, "refundReceiver": zero, "nonce": str(nonce)},
}
json.dump(safetx, open(f"{D}/proof-types-4663-safetx.json", "w"), indent=2)
h = cast("call", SAFE, "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)", TL, "0", schedule, "0", "0", "0", "0", zero, zero, str(nonce), "--rpc-url", RPC)
print(json.dumps({"timelockOp": op, "safeNonce": nonce, "safeTxHash": h, "schedule": schedule[:10], "execute": execute[:10]}, indent=1))
