// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ZkPassProof, ZkPassVerifier} from "./ZkPassVerifier.sol";

/// @title ExternalProofRegistry
/// @notice Records verified external (zkTLS) proofs as BLACKOUT receipts, each bound to exactly one use: an agreement
///         id, an agent session key, or any other 32-byte binding a consumer names. Brief §7–§10.
///
///         - verified: the provider verifier (ZkPassVerifier) accepts the result, checked on chain at registration
///         - identity binding: the proof's signed `recipient` is stored as the receipt subject; consumers compare it
///         - replay: a zkPass task id can be registered once, ever, so one proof gates one binding (one-time use)
///         - freshness: `registeredAt` is the block time of registration. zkPass results carry no signed timestamp,
///           so freshness is measured from registration, not from proof generation (docs/ZKPASS_INTEGRATION.md)
///         - consumption: a consumer named in the receipt (e.g. ProofGatedOwner) may mark it consumed after use
/// @dev Permissionless: anyone may register a valid proof (it is a public fact), but the binding is fixed at
///      registration, so a front-runner can only bind someone's proof to a different id, never steal its subject.
///      To avoid that griefing, callers register in the same tx as the action that needs it.
contract ExternalProofRegistry {
    bytes32 public constant ZKPASS = keccak256("zkpass");

    struct Receipt {
        bytes32 provider;
        bytes32 schemaId;
        bytes32 taskId;
        bytes32 uHash;
        bytes32 publicFieldsHash;
        address subject;
        address consumer; // may consume; 0 = nobody (read-only gate such as an agreement condition)
        uint64 registeredAt;
        uint64 consumedAt;
    }

    ZkPassVerifier public immutable zkpass;

    mapping(bytes32 receiptId => Receipt) private _receipts;
    mapping(bytes32 taskKey => bytes32 receiptId) public receiptOfTask;
    mapping(bytes32 bindingKey => bytes32 receiptId) public receiptOfBinding;

    event ProofRegistered(
        bytes32 indexed receiptId,
        bytes32 indexed binding,
        bytes32 indexed schemaId,
        address subject,
        address consumer,
        bytes32 taskId
    );
    event ProofConsumed(bytes32 indexed receiptId, address indexed consumer);

    error InvalidProof();
    error ProofReplayed();
    error BindingTaken();
    error NotConsumer();
    error AlreadyConsumed();

    constructor(ZkPassVerifier zkpass_) {
        zkpass = zkpass_;
    }

    function receiptIdOf(bytes32 binding, bytes32 schemaId) public pure returns (bytes32) {
        return keccak256(abi.encode(binding, schemaId));
    }

    /// @notice Verify a zkPass result on chain and bind it to `binding` for `consumer`.
    function registerZkPass(ZkPassProof calldata p, bytes32 binding, address consumer)
        external
        returns (bytes32 receiptId)
    {
        if (!zkpass.verify(p)) revert InvalidProof();
        bytes32 taskKey = keccak256(abi.encode(ZKPASS, p.taskId));
        if (receiptOfTask[taskKey] != 0) revert ProofReplayed();
        receiptId = receiptIdOf(binding, p.schemaId);
        if (_receipts[receiptId].registeredAt != 0) revert BindingTaken();
        receiptOfTask[taskKey] = receiptId;
        receiptOfBinding[keccak256(abi.encode(binding, p.schemaId))] = receiptId;
        _receipts[receiptId] = Receipt(
            ZKPASS, p.schemaId, p.taskId, p.uHash, p.publicFieldsHash, p.recipient, consumer, uint64(block.timestamp), 0
        );
        emit ProofRegistered(receiptId, binding, p.schemaId, p.recipient, consumer, p.taskId);
    }

    function consume(bytes32 receiptId) external {
        Receipt storage r = _receipts[receiptId];
        if (r.registeredAt == 0 || r.consumer != msg.sender) revert NotConsumer();
        if (r.consumedAt != 0) revert AlreadyConsumed();
        r.consumedAt = uint64(block.timestamp);
        emit ProofConsumed(receiptId, msg.sender);
    }

    function getReceipt(bytes32 receiptId) external view returns (Receipt memory) {
        return _receipts[receiptId];
    }

    /// @notice True when `binding` holds an unconsumed receipt of `schemaId` for `subject`, registered within `maxAge`
    ///         seconds (0 = no age limit).
    function isValidFor(bytes32 binding, bytes32 schemaId, address subject, uint64 maxAge) public view returns (bool) {
        Receipt storage r = _receipts[receiptIdOf(binding, schemaId)];
        if (r.registeredAt == 0 || r.consumedAt != 0 || r.subject != subject) return false;
        return maxAge == 0 || block.timestamp <= uint256(r.registeredAt) + maxAge;
    }
}
