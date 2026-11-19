// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICondition} from "../interfaces/ICondition.sol";
import {ProofRegistry} from "./ProofRegistry.sol";

/// @notice Proof-condition adapter (brief §10). Met when the registry holds a valid proof of the exact statement
///         the agreement committed to. params = abi.encode(bytes32 proofType, bytes32 publicSignalsHash)
/// @dev Committing to (type, publicSignalsHash) rather than a free proofId keeps the statement in the agreement
///      terms: a proof of a different statement, or of the same signals under another type, never satisfies it.
///      Settlement-bound proofs should carry the agreement id (or its terms hash) among their public inputs.
contract ProofCondition is ICondition {
    ProofRegistry public immutable registry;

    constructor(ProofRegistry registry_) {
        registry = registry_;
    }

    function isMet(bytes32, bytes calldata params) external view returns (bool) {
        (bytes32 proofType, bytes32 psh) = abi.decode(params, (bytes32, bytes32));
        return registry.isValid(registry.proofIdOf(proofType, psh));
    }
}
