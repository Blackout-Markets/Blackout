// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {EligibilityVerifier} from "../src/proofs/EligibilityVerifier.sol";
import {FundingCondition} from "../src/proofs/FundingCondition.sol";
import {FundingVerifier, IKnownRoots} from "../src/proofs/FundingVerifier.sol";
import {PriceLimitCondition} from "../src/proofs/PriceLimitCondition.sol";
import {ProofCondition} from "../src/proofs/ProofCondition.sol";
import {ProofRegistry} from "../src/proofs/ProofRegistry.sol";
import {HonkVerifier as AuthorizationHonk} from "../src/proofs/verifiers/AuthorizationHonk.sol";
import {HonkVerifier as EligibilityHonk} from "../src/proofs/verifiers/EligibilityHonk.sol";
import {HonkVerifier as FundingHonk} from "../src/proofs/verifiers/FundingHonk.sol";
import {HonkVerifier as PriceLimitHonk} from "../src/proofs/verifiers/PriceLimitHonk.sol";
import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {HonkVerifier, IVerifier} from "../src/shielded/TransactVerifier.sol";
import {MockPriceFeed} from "../test/mocks/MockPriceFeed.sol";
import {MockToken} from "../test/mocks/MockToken.sol";
import {Accounts} from "./lib/Accounts.sol";
import {Script, console2} from "forge-std/Script.sol";

/// @notice Deploys the T3 shielded vault + its UltraHonk verifier, the T4 ProofRegistry (transact type registered)
///         and its ProofCondition adapter, the M4b funding / agent-authorization / eligibility verifiers and
///         FundingCondition, the M4c price-limit verifier and PriceLimitCondition, and writes deployments/shielded-chain-<id>.json.
///
/// Env:
///   OWNER                 final owner (only power: per-asset deposit caps). A Safe on mainnet.
///   ASSETS                comma-separated ERC-20 addresses to open for deposits (e.g. USDG,NVDA)
///   CAPS                  comma-separated per-transact deposit caps in token units, same order as ASSETS
///   LOCAL_TEST_TOKEN      "yes" on chain 31337 only: deploys a 6-decimal test token (opened) and a mock 8-decimal price feed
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
            require(Accounts.isContract(owner), "OWNER must be a Safe on mainnet (EOA or EIP-7702 account)");
        }
        require(!testToken || block.chainid == LOCAL, "test token is local-only");

        uint256 deployBlock = _l2BlockNumber();
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        HonkVerifier verifier = new HonkVerifier();
        ShieldedVault vault = new ShieldedVault(verifier, deployer);
        for (uint256 i; i < assets.length; ++i) {
            require(assets[i].code.length != 0, "asset has no code");
            vault.setDepositCap(assets[i], caps[i]);
        }
        ProofRegistry proofs = new ProofRegistry(deployer);
        proofs.registerProofType(keccak256("blackout.proof.shielded-transact.v1"), verifier);
        ProofCondition proofCondition = new ProofCondition(proofs);
        _deployProofCircuits(proofs, IKnownRoots(address(vault)));
        address token;
        if (testToken) {
            token = address(new MockToken("BLACKOUT Test USD", "tUSD", 6));
            // local-only, push-anyone oracle for the M4c price-limit demo (same "t3" json object)
            vm.serializeAddress("t3", "testPriceFeed", address(new MockPriceFeed(8)));
            vault.setDepositCap(token, 1_000_000e6);
        }
        if (owner != address(0) && owner != deployer) {
            vault.transferOwnership(owner);
            proofs.transferOwnership(owner);
        }
        vm.stopBroadcast();

        string memory k = "t3";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "deployBlock", deployBlock);
        vm.serializeAddress(k, "owner", owner == address(0) ? deployer : owner);
        vm.serializeAddress(k, "HonkVerifier", address(verifier));
        vm.serializeAddress(k, "ShieldedVault", address(vault));
        vm.serializeAddress(k, "ProofRegistry", address(proofs));
        vm.serializeAddress(k, "ProofCondition", address(proofCondition));
        vm.serializeAddress(k, "testToken", token);
        string memory json = vm.serializeAddress(k, "assets", assets);
        string memory path = string.concat("./deployments/shielded-chain-", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);
        console2.log("wrote", path);
    }

    /// M4b/M4c circuits. The generated verifiers share contract names, hence the import aliases.
    /// Addresses go into the same "t3" json object as run().
    function _deployProofCircuits(ProofRegistry proofs, IKnownRoots vault) internal {
        FundingVerifier funding = new FundingVerifier(IVerifier(address(new FundingHonk())), vault);
        IVerifier auth = IVerifier(address(new AuthorizationHonk()));
        IVerifier elig = new EligibilityVerifier(IVerifier(address(new EligibilityHonk())));
        proofs.registerProofType(keccak256("blackout.proof.funding.v1"), funding);
        proofs.registerProofType(keccak256("blackout.proof.agent-authorization.v1"), auth);
        proofs.registerProofType(keccak256("blackout.proof.eligibility.v1"), elig);
        FundingCondition fundingCondition = new FundingCondition(proofs, vault);
        vm.serializeAddress("t3", "FundingVerifier", address(funding));
        vm.serializeAddress("t3", "AuthorizationVerifier", address(auth));
        vm.serializeAddress("t3", "EligibilityVerifier", address(elig));
        vm.serializeAddress("t3", "FundingCondition", address(fundingCondition));

        IVerifier priceLimit = IVerifier(address(new PriceLimitHonk()));
        proofs.registerProofType(keccak256("blackout.proof.price-limit.v1"), priceLimit);
        vm.serializeAddress("t3", "PriceLimitVerifier", address(priceLimit));
        vm.serializeAddress("t3", "PriceLimitCondition", address(new PriceLimitCondition(proofs)));
    }

    /// On Arbitrum Orbit chains (Robinhood Chain) `block.number` is the L1 block; RPC log queries use the
    /// L2 number from ArbSys. Read that when the precompile exists, else fall back (anvil, plain EVM).
    function _l2BlockNumber() internal view returns (uint256) {
        (bool ok, bytes memory r) = address(100).staticcall(abi.encodeWithSignature("arbBlockNumber()"));
        return ok && r.length == 32 ? abi.decode(r, (uint256)) : block.number;
    }
}
