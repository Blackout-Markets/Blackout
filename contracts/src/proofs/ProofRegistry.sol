// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IVerifier} from "../shielded/TransactVerifier.sol";
import {IExpiringVerifier} from "./EligibilityVerifier.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title ProofRegistry
/// @notice Canonical store of verified proofs (brief §10.1). A proof is checked once, here, against the verifier
///         bound to its proof type; afterwards conditions and receipts read a compact record instead of re-verifying.
/// @dev Only `keccak256(publicInputs)` is stored. Raw public signals stay in calldata of the submit transaction.
///      `proofId = keccak256(proofType, publicSignalsHash)` is deterministic, so an agreement can commit in advance
///      to the exact statement that must be proven (see ProofCondition) without anyone being able to satisfy it
///      with a different statement.
///      A proof type binds to one verifier forever. The owner may only switch a type off (for example after a
///      soundness bug), which makes every record of that type invalid. The owner can never mark a proof valid.
contract ProofRegistry is Ownable2Step {
    struct ProofType {
        IVerifier verifier;
        bool active;
    }

    struct ProofRecord {
        bytes32 proofType;
        address verifier;
        address submitter;
        bytes32 subjectCommitment; // optional: commitment to the subject (note, credential holder, agent)
        uint64 issuedAt;
        uint64 expiresAt; // 0 = never
        bool revoked;
    }

    mapping(bytes32 proofType => ProofType) public proofTypes;
    mapping(bytes32 proofId => ProofRecord) internal _records;

    event ProofTypeRegistered(bytes32 indexed proofType, address indexed verifier);
    event ProofTypeActive(bytes32 indexed proofType, bool active);
    event ProofVerified(
        bytes32 indexed proofId,
        bytes32 indexed proofType,
        bytes32 publicSignalsHash,
        bytes32 subjectCommitment,
        address verifier,
        uint64 expiresAt
    );
    event ProofRevoked(bytes32 indexed proofId);

    error TypeExists();
    error UnknownType();
    error TypeInactive();
    error InvalidVerifier();
    error InvalidExpiry();
    error AlreadyRecorded();
    error InvalidProof();
    error NotSubmitter();

    constructor(address owner_) Ownable(owner_) {}

    // ── curation (owner) ─────────────────────────────────────────

    function registerProofType(bytes32 proofType, IVerifier verifier) external onlyOwner {
        if (address(verifier) == address(0) || address(verifier).code.length == 0) revert InvalidVerifier();
        if (address(proofTypes[proofType].verifier) != address(0)) revert TypeExists();
        proofTypes[proofType] = ProofType(verifier, true);
        emit ProofTypeRegistered(proofType, address(verifier));
        emit ProofTypeActive(proofType, true);
    }

    function setProofTypeActive(bytes32 proofType, bool active) external onlyOwner {
        if (address(proofTypes[proofType].verifier) == address(0)) revert UnknownType();
        proofTypes[proofType].active = active;
        emit ProofTypeActive(proofType, active);
    }

    // ── proofs ───────────────────────────────────────────────────

    function proofIdOf(bytes32 proofType, bytes32 publicSignalsHash) public pure returns (bytes32) {
        return keccak256(abi.encode(proofType, publicSignalsHash));
    }

    function publicSignalsHashOf(bytes32[] calldata publicInputs) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(publicInputs));
    }

    /// @notice Verify a proof and record it. Reverts unless the bound verifier accepts it.
    function submit(
        bytes32 proofType,
        bytes calldata proof,
        bytes32[] calldata publicInputs,
        bytes32 subjectCommitment,
        uint64 expiresAt
    ) external returns (bytes32 proofId) {
        ProofType memory t = proofTypes[proofType];
        if (address(t.verifier) == address(0)) revert UnknownType();
        if (!t.active) revert TypeInactive();
        if (expiresAt != 0 && expiresAt <= block.timestamp) revert InvalidExpiry();

        bytes32 psh = publicSignalsHashOf(publicInputs);
        proofId = proofIdOf(proofType, psh);
        // A live record is final. A revoked or expired one may be replaced: otherwise whoever submits first (e.g. a
        // front-runner replaying the prover's calldata) could revoke it or give it a 1-second expiry and block the
        // statement forever, so an agreement committed to it could never finalize (INTERNAL_AUDIT BO-01).
        if (_records[proofId].issuedAt != 0 && isValid(proofId)) revert AlreadyRecorded();

        // Generated Honk verifiers revert on most malformed proofs instead of returning false.
        try t.verifier.verify(proof, publicInputs) returns (bool ok) {
            if (!ok) revert InvalidProof();
        } catch {
            revert InvalidProof();
        }

        expiresAt = _capExpiry(address(t.verifier), publicInputs, expiresAt);

        _records[proofId] = ProofRecord({
            proofType: proofType,
            verifier: address(t.verifier),
            submitter: msg.sender,
            subjectCommitment: subjectCommitment,
            issuedAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            revoked: false
        });
        emit ProofVerified(proofId, proofType, psh, subjectCommitment, address(t.verifier), expiresAt);
    }

    /// @notice The submitter may withdraw a record (for example a stale funding proof). Revocation is not final:
    ///         anyone holding the proof may submit it again, since a proof is a public fact about its statement.
    function revoke(bytes32 proofId) external {
        ProofRecord storage r = _records[proofId];
        if (r.issuedAt == 0 || r.submitter != msg.sender) revert NotSubmitter();
        r.revoked = true;
        emit ProofRevoked(proofId);
    }

    function getRecord(bytes32 proofId) external view returns (ProofRecord memory) {
        return _records[proofId];
    }

    /// @notice Recorded, not revoked, not expired, and its type still active.
    function isValid(bytes32 proofId) public view returns (bool) {
        ProofRecord storage r = _records[proofId];
        if (r.issuedAt == 0 || r.revoked) return false;
        if (r.expiresAt != 0 && block.timestamp >= r.expiresAt) return false;
        return proofTypes[r.proofType].active;
    }

    /// @dev A verifier may declare when its statement lapses (IExpiringVerifier). The record can never outlive that,
    ///      so a time-bound statement (e.g. a credential's valid_until) stops satisfying conditions on time
    ///      (INTERNAL_AUDIT BO-07). Verifiers without the extension leave the submitter's expiry unchanged.
    function _capExpiry(address verifier, bytes32[] calldata publicInputs, uint64 expiresAt)
        private
        view
        returns (uint64)
    {
        (bool ok, bytes memory ret) = verifier.staticcall(abi.encodeCall(IExpiringVerifier.expiryOf, (publicInputs)));
        if (!ok || ret.length != 32) return expiresAt;
        uint64 cap = abi.decode(ret, (uint64));
        if (cap <= block.timestamp) revert InvalidExpiry();
        return expiresAt == 0 || expiresAt > cap ? cap : expiresAt;
    }
}
