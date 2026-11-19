// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICondition} from "../interfaces/ICondition.sol";
import {IKnownRoots} from "./FundingVerifier.sol";
import {ProofRegistry} from "./ProofRegistry.sol";

/// @title FundingCondition
/// @notice Condition met when a valid funding proof exists for (asset, threshold, context) over a vault root that
///         is still recent. params = abi.encode(bytes32 asset, bytes32 threshold, bytes32 context)
/// @dev ProofCondition commits to the exact public signals, which does not work for funding: the root is chosen by
///      the prover when it proves, after the agreement exists. So anyone may `bind` a recorded funding proof to its
///      (asset, threshold, context) key; only proofs the registry holds as valid can be bound, and `isMet` re-checks
///      both the record and that its root is still in the vault's root history (funding proofs go stale as the
///      tree moves on). The circuit's statement is point-in-time; nothing is locked.
contract FundingCondition is ICondition {
    bytes32 public constant FUNDING = keccak256("blackout.proof.funding.v1");

    ProofRegistry public immutable registry;
    IKnownRoots public immutable vault;

    struct Binding {
        bytes32 proofId;
        bytes32 root;
    }

    mapping(bytes32 key => Binding) public bindings;

    event FundingBound(bytes32 indexed key, bytes32 indexed proofId, bytes32 root);

    error NotAValidFundingProof();
    error AlreadyBound();

    constructor(ProofRegistry registry_, IKnownRoots vault_) {
        registry = registry_;
        vault = vault_;
    }

    function keyOf(bytes32 asset, bytes32 threshold, bytes32 context) public pure returns (bytes32) {
        return keccak256(abi.encode(asset, threshold, context));
    }

    /// @param publicInputs the funding proof's public inputs [root, asset, threshold, context], as submitted.
    function bind(bytes32[] calldata publicInputs) external returns (bytes32 key) {
        if (publicInputs.length != 4) revert NotAValidFundingProof();
        bytes32 proofId = registry.proofIdOf(FUNDING, registry.publicSignalsHashOf(publicInputs));
        if (!registry.isValid(proofId)) revert NotAValidFundingProof();
        key = keyOf(publicInputs[1], publicInputs[2], publicInputs[3]);
        // A live binding cannot be swapped out (e.g. for an older root that goes stale sooner); a stale one can.
        if (_live(bindings[key])) revert AlreadyBound();
        bindings[key] = Binding(proofId, publicInputs[0]);
        emit FundingBound(key, proofId, publicInputs[0]);
    }

    function isMet(bytes32, bytes calldata params) external view returns (bool) {
        (bytes32 asset, bytes32 threshold, bytes32 context) = abi.decode(params, (bytes32, bytes32, bytes32));
        Binding memory b = bindings[keyOf(asset, threshold, context)];
        return _live(b);
    }

    function _live(Binding memory b) internal view returns (bool) {
        return b.proofId != 0 && registry.isValid(b.proofId) && vault.isKnownRoot(b.root);
    }
}
