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

/// @notice Optimistic release: met at or after `notBefore` unless the named objector objected first.
///         params = abi.encode(address objector, uint64 notBefore)
/// @dev Objections are keyed by (agreementId, objector) and are final; once the window has passed an objection no
///      longer counts, so a late objector cannot claw back a release that was already allowed. An objected
///      agreement simply never meets this condition and refunds to the payer after its deadline.
contract ObjectionCondition is ICondition {
    mapping(bytes32 => mapping(address => uint64)) public objectedAt;

    event Objected(bytes32 indexed agreementId, address indexed objector);

    error AlreadyObjected();

    function object(bytes32 agreementId) external {
        if (objectedAt[agreementId][msg.sender] != 0) revert AlreadyObjected();
        objectedAt[agreementId][msg.sender] = uint64(block.timestamp);
        emit Objected(agreementId, msg.sender);
    }

    function isMet(bytes32 agreementId, bytes calldata params) external view returns (bool) {
        (address objector, uint64 notBefore) = abi.decode(params, (address, uint64));
        if (block.timestamp < notBefore) return false;
        uint64 at = objectedAt[agreementId][objector];
        return at == 0 || at >= notBefore;
    }
}
