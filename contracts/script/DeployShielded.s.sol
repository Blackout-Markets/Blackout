// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {HonkVerifier} from "../src/shielded/TransactVerifier.sol";
import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {MockToken} from "../test/mocks/MockToken.sol";
import {Script, console2} from "forge-std/Script.sol";

/// @notice Deploys the T3 shielded vault + its UltraHonk verifier and writes deployments/shielded-chain-<id>.json.
///
/// Env:
///   OWNER                 final owner (only power: per-asset deposit caps). A Safe on mainnet.
///   ASSETS                comma-separated ERC-20 addresses to open for deposits (e.g. USDG,NVDA)
///   CAPS                  comma-separated per-transact deposit caps in token units, same order as ASSETS
///   LOCAL_TEST_TOKEN      "yes" on chain 31337 only: deploys a 6-decimal test token and opens it
///   I_UNDERSTAND_MAINNET  must be "yes" on chain 4663
///   AUDIT_REF             audit report reference, required on chain 4663
contract DeployShielded is Script {
    uint256 constant MAINNET = 4663;
    uint256 constant LOCAL = 31337;

    function run() external {
        address[] memory assets = vm.envOr("ASSETS", ",", new address[](0));
        uint256[] memory caps = vm.envOr("CAPS", ",", new uint256[](0));
        address owner = vm.envOr("OWNER", address(0));
        bool testToken = keccak256(bytes(vm.envOr("LOCAL_TEST_TOKEN", string("")))) == keccak256("yes");
        require(assets.length == caps.length, "ASSETS and CAPS length differ");

        if (block.chainid == MAINNET) {
            require(keccak256(bytes(vm.envOr("I_UNDERSTAND_MAINNET", string("")))) == keccak256("yes"), "mainnet guard");
            require(bytes(vm.envOr("AUDIT_REF", string(""))).length != 0, "AUDIT_REF required on mainnet");
            require(owner != address(0) && owner.code.length != 0, "OWNER must be a Safe on mainnet");
        }
        require(!testToken || block.chainid == LOCAL, "test token is local-only");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        HonkVerifier verifier = new HonkVerifier();
        ShieldedVault vault = new ShieldedVault(verifier, deployer);
        for (uint256 i; i < assets.length; ++i) {
            require(assets[i].code.length != 0, "asset has no code");
            vault.setDepositCap(assets[i], caps[i]);
        }
        address token;
        if (testToken) {
            token = address(new MockToken("BLACKOUT Test USD", "tUSD", 6));
            vault.setDepositCap(token, 1_000_000e6);
        }
        if (owner != address(0) && owner != deployer) vault.transferOwnership(owner);
        vm.stopBroadcast();

        string memory k = "t3";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "owner", owner == address(0) ? deployer : owner);
        vm.serializeAddress(k, "HonkVerifier", address(verifier));
        vm.serializeAddress(k, "ShieldedVault", address(vault));
        vm.serializeAddress(k, "testToken", token);
        string memory json = vm.serializeAddress(k, "assets", assets);
        string memory path = string.concat("./deployments/shielded-chain-", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);
        console2.log("wrote", path);
    }
}
