// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "../SettlementFactory.sol";
import {ProofRegistry} from "../proofs/ProofRegistry.sol";
import {ShieldedVault} from "../shielded/ShieldedVault.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title AdminGate
/// @notice Single owner of SettlementFactory, ShieldedVault and ProofRegistry. Splits owner power by direction:
///   - tightening (delist a module/asset/condition, lower or close a deposit cap, disable a proof type) is
///     INSTANT for the guardian (the Safe), because incident response cannot wait out a delay;
///   - everything else (listing, raising caps, re-enabling, ownership moves) only via `execute`, callable by
///     the timelock alone (OpenZeppelin TimelockController, proposer/executor = the Safe).
/// The gate holds no funds and has no other power than what the owned contracts grant their owner.
contract AdminGate {
    address public immutable timelock;
    address public immutable guardian;
    SettlementFactory public immutable factory;
    ShieldedVault public immutable vault;
    ProofRegistry public immutable proofs;

    error NotTimelock();
    error NotGuardian();
    error NotTightening();
    error ZeroAddress();
    error CallFailed(bytes reason);

    event Tightened(address indexed target, bytes4 indexed selector, bytes32 key, uint256 value);
    event Executed(address indexed target, bytes data);

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    constructor(address timelock_, address guardian_, SettlementFactory f, ShieldedVault v, ProofRegistry p) {
        if (timelock_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        (timelock, guardian, factory, vault, proofs) = (timelock_, guardian_, f, v, p);
    }

    // ---------------- instant, tighten-only (guardian) ----------------

    function delistModule(address module) external onlyGuardian {
        factory.setModule(module, false);
        emit Tightened(address(factory), SettlementFactory.setModule.selector, bytes32(uint256(uint160(module))), 0);
    }

    function delistAsset(address asset) external onlyGuardian {
        factory.setAsset(asset, false);
        emit Tightened(address(factory), SettlementFactory.setAsset.selector, bytes32(uint256(uint160(asset))), 0);
    }

    function delistCondition(address condition) external onlyGuardian {
        factory.setCondition(condition, false);
        emit Tightened(
            address(factory), SettlementFactory.setCondition.selector, bytes32(uint256(uint160(condition))), 0
        );
    }

    /// @dev Only lowers (0 closes deposits). Raising goes through the timelock.
    function lowerDepositCap(address token, uint256 cap) external onlyGuardian {
        if (cap >= vault.depositCap(token)) revert NotTightening();
        vault.setDepositCap(token, cap);
        emit Tightened(address(vault), ShieldedVault.setDepositCap.selector, bytes32(uint256(uint160(token))), cap);
    }

    function disableProofType(bytes32 proofType) external onlyGuardian {
        proofs.setProofTypeActive(proofType, false);
        emit Tightened(address(proofs), ProofRegistry.setProofTypeActive.selector, proofType, 0);
    }

    // ---------------- delayed, anything (timelock) ----------------

    /// @notice Arbitrary owner call on a managed contract, after the timelock delay.
    function execute(address target, bytes calldata data) external returns (bytes memory ret) {
        if (msg.sender != timelock) revert NotTimelock();
        bool ok;
        (ok, ret) = target.call(data);
        if (!ok) revert CallFailed(ret);
        emit Executed(target, data);
    }

    /// @notice Completes an Ownable2Step handover TO this gate. Harmless to leave public: it can only accept
    /// ownership already offered to the gate.
    function accept(Ownable2Step target) external {
        target.acceptOwnership();
    }
}
