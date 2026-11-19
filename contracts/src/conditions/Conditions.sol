// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICondition} from "../interfaces/ICondition.sol";
import {ISettlementRegistry} from "../interfaces/ISettlementRegistry.sol";

/// @notice Met at or after a timestamp. params = abi.encode(uint64 notBefore)
contract TimeCondition is ICondition {
    function isMet(bytes32, bytes calldata params) external view returns (bool) {
        return block.timestamp >= abi.decode(params, (uint64));
    }
}

/// @notice Met up to and including a timestamp. params = abi.encode(uint64 notAfter)
/// @dev For deadlines inside composite branches ("A before T, or B"); the agreement deadline itself is enforced by
///      AgreementEngine.
contract DeadlineCondition is ICondition {
    function isMet(bytes32, bytes calldata params) external view returns (bool) {
        return block.timestamp <= abi.decode(params, (uint64));
    }
}

/// @notice Met once another settlement reached Settled. Enables chained settlement (flow D).
///         params = abi.encode(bytes32 upstreamSettlementId)
contract SettlementCondition is ICondition {
    ISettlementRegistry public immutable registry;

    constructor(ISettlementRegistry registry_) {
        registry = registry_;
    }

    function isMet(bytes32, bytes calldata params) external view returns (bool) {
        return registry.isFinal(abi.decode(params, (bytes32)));
    }
}

/// @notice Met when a named attestor confirmed the agreement (milestone, delivery, oracle). Flow C.
///         params = abi.encode(address attestor)
/// @dev Attestations are keyed by (agreementId, attestor) so one attestor cannot satisfy another's condition.
contract AttestationCondition is ICondition {
    mapping(bytes32 => mapping(address => bool)) public attested;

    event Attested(bytes32 indexed agreementId, address indexed attestor);

    function attest(bytes32 agreementId) external {
        attested[agreementId][msg.sender] = true;
        emit Attested(agreementId, msg.sender);
    }

    function isMet(bytes32 agreementId, bytes calldata params) external view returns (bool) {
        return attested[agreementId][abi.decode(params, (address))];
    }
}
