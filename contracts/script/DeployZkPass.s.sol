// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "../src/SettlementFactory.sol";
import {ExternalProofRegistry} from "../src/proofs/zkpass/ExternalProofRegistry.sol";
import {ZkPassProofCondition} from "../src/proofs/zkpass/ZkPassProofCondition.sol";
import {ZkPassVerifier} from "../src/proofs/zkpass/ZkPassVerifier.sol";
import {Script, console2} from "forge-std/Script.sol";

/// BLACKOUT × zkPass (docs/ZKPASS_INTEGRATION.md): ZkPassVerifier (official zkPass EVM allocator), ExternalProofRegistry
/// and ZkPassProofCondition. AgentProofGate is deployed per principal (it is the owner of one AgentAccount).
///
/// The condition must be allow-listed in the SettlementFactory before agreements can use it. If the deployer owns the
/// factory (local) that happens here; on mainnet the factory is owned by AdminGate, so the script prints the
/// `setCondition` calldata for the Safe to schedule through the 48 h timelock.
contract DeployZkPass is Script {
    address constant ZKPASS_EVM_ALLOCATOR = 0x19a567b3b212a5b35bA0E3B600FbEd5c2eE9083d;

    function run() external {
        string memory id = vm.toString(block.chainid);
        SettlementFactory factory = SettlementFactory(
            vm.parseJsonAddress(vm.readFile(string.concat("./deployments/chain-", id, ".json")), ".SettlementFactory")
        );
        address allocator = vm.envOr("ZKPASS_ALLOCATOR", ZKPASS_EVM_ALLOCATOR);
        if (block.chainid == 4663) {
            require(keccak256(bytes(vm.envOr("I_UNDERSTAND_MAINNET", string("")))) == keccak256("yes"), "mainnet guard");
            require(allocator == ZKPASS_EVM_ALLOCATOR, "mainnet must use the zkPass allocator");
        }

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        ZkPassVerifier verifier = new ZkPassVerifier(allocator);
        ExternalProofRegistry registry = new ExternalProofRegistry(verifier);
        ZkPassProofCondition condition = new ZkPassProofCondition(registry);
        bool listed = factory.owner() == deployer;
        if (listed) factory.setCondition(address(condition), true);
        vm.stopBroadcast();

        string memory k = "zk";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "zkPassAllocator", allocator);
        vm.serializeAddress(k, "ZkPassVerifier", address(verifier));
        vm.serializeAddress(k, "ExternalProofRegistry", address(registry));
        vm.serializeBool(k, "conditionListed", listed);
        string memory json = vm.serializeAddress(k, "ZkPassProofCondition", address(condition));
        string memory path = string.concat("./deployments/zkpass-chain-", id, ".json");
        vm.writeJson(json, path);
        console2.log("wrote", path);
        if (!listed) {
            console2.log("factory owner", factory.owner(), "- schedule via timelock (target = factory):");
            console2.logBytes(abi.encodeCall(SettlementFactory.setCondition, (address(condition), true)));
        }
    }
}
