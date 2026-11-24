// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {BilateralEscrow} from "../src/BilateralEscrow.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {CompositeCondition} from "../src/conditions/CompositeCondition.sol";
import {
    AttestationCondition,
    DeadlineCondition,
    ObjectionCondition,
    SettlementCondition,
    TimeCondition
} from "../src/conditions/Conditions.sol";
import {PriceTriggerCondition} from "../src/conditions/PriceTriggerCondition.sol";
import {Accounts} from "./lib/Accounts.sol";
import {Script, console2} from "forge-std/Script.sol";

/// @notice Deploys the T1 settlement core and writes deployments/chain-<id>.json.
///
/// Env:
///   OWNER                 final owner of the factory (a Safe on mainnet). Required on mainnet.
///   ASSETS                comma-separated ERC-20 addresses to allowlist (e.g. USDG,NVDA,...)
///   I_UNDERSTAND_MAINNET  must be "yes" on chain 4663
///   AUDIT_REF             audit report reference, required on chain 4663
///
/// The deployer curates in the same run, then hands ownership to OWNER via Ownable2Step (OWNER must
/// call acceptOwnership). The deployer keeps no role once OWNER accepts.
contract DeployT1 is Script {
    uint256 constant MAINNET = 4663;

    function run() external {
        address[] memory assets = vm.envOr("ASSETS", ",", new address[](0));
        address owner = vm.envOr("OWNER", address(0));

        if (block.chainid == MAINNET) {
            require(keccak256(bytes(vm.envOr("I_UNDERSTAND_MAINNET", string("")))) == keccak256("yes"), "mainnet guard");
            require(bytes(vm.envOr("AUDIT_REF", string(""))).length != 0, "AUDIT_REF required on mainnet");
            require(Accounts.isContract(owner), "OWNER must be a Safe on mainnet (EOA or EIP-7702 account)");
        }

        uint256 deployBlock = _l2BlockNumber();
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        SettlementFactory factory = new SettlementFactory(deployer);
        BilateralEscrow escrow = new BilateralEscrow(factory);
        AgreementEngine engine = new AgreementEngine(factory);
        factory.setModule(address(escrow), true);
        factory.setModule(address(engine), true);
        string memory k = "t1";
        _conditions(factory, k);
        for (uint256 i; i < assets.length; ++i) {
            require(assets[i].code.length != 0, "asset has no code");
            factory.setAsset(assets[i], true);
        }
        if (owner != address(0) && owner != deployer) factory.transferOwnership(owner);
        vm.stopBroadcast();

        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "deployBlock", deployBlock);
        vm.serializeAddress(k, "owner", owner == address(0) ? deployer : owner);
        vm.serializeAddress(k, "SettlementFactory", address(factory));
        vm.serializeAddress(k, "SettlementRegistry", address(factory.registry()));
        vm.serializeAddress(k, "BilateralEscrow", address(escrow));
        vm.serializeAddress(k, "AgreementEngine", address(engine));
        string memory json = vm.serializeAddress(k, "assets", assets);
        string memory path = string.concat("./deployments/chain-", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);
        console2.log("wrote", path);
    }

    /// @dev Split out of run() to stay under the stack limit (no via-ir). Must run inside the broadcast.
    function _conditions(SettlementFactory factory, string memory k) internal {
        address[7] memory c = [
            address(new TimeCondition()),
            address(new SettlementCondition(factory.registry())),
            address(new AttestationCondition()),
            address(new DeadlineCondition()),
            address(new CompositeCondition(factory)),
            address(new ObjectionCondition()),
            address(new PriceTriggerCondition())
        ];
        string[7] memory names = [
            "TimeCondition",
            "SettlementCondition",
            "AttestationCondition",
            "DeadlineCondition",
            "CompositeCondition",
            "ObjectionCondition",
            "PriceTriggerCondition"
        ];
        for (uint256 i; i < 7; ++i) {
            factory.setCondition(c[i], true);
            vm.serializeAddress(k, names[i], c[i]);
        }
    }

    /// On Arbitrum Orbit chains (Robinhood Chain) `block.number` is the L1 block; RPC log queries use the
    /// L2 number from ArbSys. Read that when the precompile exists, else fall back (anvil, plain EVM).
    function _l2BlockNumber() internal view returns (uint256) {
        (bool ok, bytes memory r) = address(100).staticcall(abi.encodeWithSignature("arbBlockNumber()"));
        return ok && r.length == 32 ? abi.decode(r, (uint256)) : block.number;
    }
}
