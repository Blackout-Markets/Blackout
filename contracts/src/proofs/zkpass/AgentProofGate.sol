// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgentAccount} from "../../agents/AgentAccount.sol";
import {ExternalProofRegistry} from "./ExternalProofRegistry.sol";
import {ZkPassProof} from "./ZkPassVerifier.sol";

/// @title AgentProofGate
/// @notice Proof-gated agent authority. Deploy an AgentAccount whose owner is this gate; the human `principal` then
///         drives it through the gate. A session can only be granted together with a fresh zkPass proof of
///         `schemaId` whose signed recipient is the principal; the proof is verified on chain, bound to this grant,
///         and consumed, so it cannot unlock a second session. Brief §5.
///
///         No proof, wrong schema, proof for another wallet, invalid signature, or a replayed task: no session.
///         Once granted, the session is the ordinary AgentAccount session: per-call and daily caps, granted
///         targets/selectors, window and revocation are enforced by AgentAccount, unchanged. The gate only adds a
///         condition in front of `grantSession`; it can never widen a session.
/// @dev Revoking and plain owner calls need no proof (tightening and owner actions stay instant).
contract AgentProofGate {
    AgentAccount public account;
    ExternalProofRegistry public immutable registry;
    address public immutable principal;
    bytes32 public immutable schemaId;
    uint64 public grants;

    event SessionUnlockedByProof(address indexed agent, bytes32 indexed receiptId, uint64 grant);

    error NotPrincipal();
    error AccountSet();
    error AccountNotOwned();
    error WrongSchema();
    error WrongSubject();

    constructor(ExternalProofRegistry registry_, address principal_, bytes32 schemaId_) {
        registry = registry_;
        principal = principal_;
        schemaId = schemaId_;
    }

    modifier onlyPrincipal() {
        if (msg.sender != principal) revert NotPrincipal();
        _;
    }

    /// One-time link to the AgentAccount (its owner is immutable and must be this gate).
    function setAccount(AgentAccount account_) external onlyPrincipal {
        if (address(account) != address(0)) revert AccountSet();
        if (account_.owner() != address(this)) revert AccountNotOwned();
        account = account_;
    }

    /// The binding the next grant's proof must be registered under.
    function nextBinding() public view returns (bytes32) {
        return keccak256(abi.encode(address(this), grants));
    }

    function grantSessionWithProof(
        ZkPassProof calldata proof,
        address agent,
        uint48 validAfter,
        uint48 validUntil,
        bytes32 policyHash,
        AgentAccount.Call[] calldata calls,
        AgentAccount.Limit[] calldata limits
    ) external onlyPrincipal returns (bytes32 receiptId) {
        if (proof.schemaId != schemaId) revert WrongSchema();
        if (proof.recipient != principal) revert WrongSubject();
        // effects first: the grant counter moves before any external call (each grant has its own binding)
        uint64 g = grants++;
        bytes32 binding = keccak256(abi.encode(address(this), g));
        receiptId = registry.receiptIdOf(binding, schemaId);
        // Someone may have registered this exact proof for this grant already (it is public once sent); reuse it.
        if (registry.getReceipt(receiptId).registeredAt == 0) {
            if (registry.registerZkPass(proof, binding, address(this)) != receiptId) revert WrongSubject();
        }
        ExternalProofRegistry.Receipt memory r = registry.getReceipt(receiptId);
        if (r.subject != principal || r.taskId != proof.taskId || r.consumer != address(this)) revert WrongSubject();
        registry.consume(receiptId);
        account.grantSession(agent, validAfter, validUntil, policyHash, calls, limits);
        emit SessionUnlockedByProof(agent, receiptId, g);
    }

    function revokeSession(address agent) external onlyPrincipal {
        account.revokeSession(agent);
    }

    /// Owner call through the account (e.g. take funds back). Not a session: needs no proof.
    function execute(address target, uint256 value, bytes calldata data) external onlyPrincipal returns (bytes memory) {
        return account.execute(target, value, data);
    }
}
