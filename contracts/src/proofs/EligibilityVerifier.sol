// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IVerifier} from "../shielded/TransactVerifier.sol";

/// @notice Optional verifier extension: a statement that stops being true at a time carried in its public inputs.
///         ProofRegistry caps a record's expiry at this time, whatever expiry the submitter asked for.
interface IExpiringVerifier {
    function expiryOf(bytes32[] calldata publicInputs) external view returns (uint64);
}

/// @title EligibilityVerifier
/// @notice The verifier bound to `blackout.proof.eligibility.v1`. Wraps the generated UltraHonk verifier of
///         circuits/eligibility and exposes the credential's `valid_until` (public input 4) as the record expiry,
///         so a proof of an expired credential cannot keep satisfying conditions (INTERNAL_AUDIT BO-07).
/// @dev Public inputs: [issuer, subject, cred_type, min_level, valid_until, context].
contract EligibilityVerifier is IVerifier, IExpiringVerifier {
    IVerifier public immutable honk;

    constructor(IVerifier honk_) {
        honk = honk_;
    }

    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool) {
        return publicInputs.length == 6 && honk.verify(proof, publicInputs);
    }

    function expiryOf(bytes32[] calldata publicInputs) external pure returns (uint64) {
        // The circuit bounds valid_until to 64 bits. 0 is returned as 0, which the registry rejects as already lapsed.
        return uint64(uint256(publicInputs[4]));
    }
}
