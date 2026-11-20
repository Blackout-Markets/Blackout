// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "../src/SettlementFactory.sol";
import {AdminGate} from "../src/governance/AdminGate.sol";
import {ProofRegistry} from "../src/proofs/ProofRegistry.sol";
import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {Accounts} from "./lib/Accounts.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Script, console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";

/// Puts TimelockController + AdminGate in front of the T1/T3 owner. Run after DeployT1 + DeployShielded.
///   GUARDIAN=<safe> [MIN_DELAY=172800] forge script script/DeployGovernance.s.sol --broadcast ...
/// If the broadcaster is still the owner, ownership is handed to the gate in the same run. If the owner is
/// already a Safe, the script only deploys; the Safe then calls transferOwnership(gate) on the three contracts
/// and anyone calls gate.accept(...) (see docs/OPERATIONS.md).
contract DeployGovernance is Script {
    using stdJson for string;

    uint256 constant LOCAL = 31337;

    function run() external {
        string memory id = vm.toString(block.chainid);
        string memory t1 = vm.readFile(string.concat("./deployments/chain-", id, ".json"));
        string memory t3 = vm.readFile(string.concat("./deployments/shielded-chain-", id, ".json"));
        SettlementFactory factory = SettlementFactory(t1.readAddress(".SettlementFactory"));
        ShieldedVault vault = ShieldedVault(t3.readAddress(".ShieldedVault"));
        ProofRegistry proofs = ProofRegistry(t3.readAddress(".ProofRegistry"));

        address guardian = vm.envOr("GUARDIAN", address(0));
        uint256 delay = vm.envOr("MIN_DELAY", uint256(2 days));
        require(guardian != address(0), "GUARDIAN required");
        require(
            block.chainid == LOCAL || Accounts.isContract(guardian),
            "GUARDIAN must be a Safe off-local (EOA or EIP-7702 account)"
        );
        require(block.chainid == LOCAL || delay >= 1 days, "MIN_DELAY < 1 day off-local");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        address[] memory s = new address[](1);
        s[0] = guardian;
        // no admin: changing the delay or roles itself goes through the timelock
        TimelockController tl = new TimelockController(delay, s, s, address(0));
        AdminGate gate = new AdminGate(address(tl), guardian, factory, vault, proofs);
        bool handed;
        if (factory.owner() == deployer && vault.owner() == deployer && proofs.owner() == deployer) {
            factory.transferOwnership(address(gate));
            vault.transferOwnership(address(gate));
            proofs.transferOwnership(address(gate));
            gate.accept(factory);
            gate.accept(vault);
            gate.accept(proofs);
            handed = true;
        }
        vm.stopBroadcast();

        string memory k = "gov";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "minDelay", delay);
        vm.serializeAddress(k, "guardian", guardian);
        vm.serializeAddress(k, "TimelockController", address(tl));
        string memory json = vm.serializeAddress(k, "AdminGate", address(gate));
        string memory path = string.concat("./deployments/governance-chain-", id, ".json");
        vm.writeJson(json, path);
        console2.log("wrote", path, handed ? "(ownership handed to gate)" : "(owner must hand over)");
    }
}
