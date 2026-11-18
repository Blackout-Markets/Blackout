// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Canonical lifecycle of every BLACKOUT settlement (brief §7.2, §7.4).
/// @dev Values are append-only: never reorder, other contracts and the indexer store them.
enum Status {
    None,
    Created,
    PartiallyFunded,
    Funded,
    Settled,
    Expired,
    Refunded,
    Cancelled,
    Invalidated
}

interface ISettlementRegistry {
    event StatusChanged(bytes32 indexed settlementId, Status from, Status to);

    function statusOf(bytes32 settlementId) external view returns (Status);

    /// @notice The module (escrow / agreement engine) that owns this settlement's state.
    function moduleOf(bytes32 settlementId) external view returns (address);

    /// @notice True once the settlement reached a successful terminal state.
    function isFinal(bytes32 settlementId) external view returns (bool);

    function register(bytes32 settlementId, address module) external;

    function setStatus(bytes32 settlementId, Status to) external;
}
