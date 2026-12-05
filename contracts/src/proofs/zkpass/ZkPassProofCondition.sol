// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICondition} from "../../interfaces/ICondition.sol";
import {ExternalProofRegistry} from "./ExternalProofRegistry.sol";

/// @title ZkPassProofCondition
/// @notice Proof-gated settlement: an agreement condition met while the ExternalProofRegistry holds an unconsumed
///         zkPass receipt of the required schema, bound to THIS agreement id, whose signed recipient is the required
///         subject, registered no longer than `maxAge` ago (0 = no limit).
///         params = abi.encode(bytes32 schemaId, address subject, uint64 maxAge)
/// @dev The raw private value never reaches the chain: only the schema id, the zkPass user hash and the public-fields
///      hash. A proof bound to another agreement, another subject or another schema does not satisfy it, and a zkPass
///      task id can only ever be bound once (replay). Freshness counts from registration (see the registry).
contract ZkPassProofCondition is ICondition {
    ExternalProofRegistry public immutable registry;

    constructor(ExternalProofRegistry registry_) {
        registry = registry_;
    }

    function isMet(bytes32 agreementId, bytes calldata params) external view returns (bool) {
        (bytes32 schemaId, address subject, uint64 maxAge) = abi.decode(params, (bytes32, address, uint64));
        return registry.isValidFor(agreementId, schemaId, subject, maxAge);
    }
}
