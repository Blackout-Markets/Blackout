// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IVerifier} from "../shielded/TransactVerifier.sol";

/// @notice The slice of ShieldedVault that funding proofs depend on.
interface IKnownRoots {
    function isKnownRoot(bytes32 root) external view returns (bool);
    function nullifierSpent(bytes32 nullifier) external view returns (bool);
}

/// @dev Funding public inputs: [root, asset, threshold, context, nullifier0, nullifier1]. A zero nullifier is a
///      padding slot. True while every counted note is unspent (INTERNAL_AUDIT BO-06).
function fundingNotesUnspent(IKnownRoots vault, bytes32[] calldata pi) view returns (bool) {
    return (pi[4] == 0 || !vault.nullifierSpent(pi[4])) && (pi[5] == 0 || !vault.nullifierSpent(pi[5]));
}

/// @title FundingVerifier
/// @notice The verifier bound to `blackout.proof.funding.v2` in the ProofRegistry. Wraps the generated UltraHonk
///         verifier of circuits/funding and adds the one check the circuit cannot make: the proven tree root must
///         be a root the ShieldedVault actually had. Without it a prover could invent a tree full of fake notes.
/// @dev Public inputs: [root, asset, threshold, context, nullifier0, nullifier1]; a proof that counts a spent note
///      is rejected (BO-06). Both dependencies are immutable, like every registry
///      binding: a new circuit or vault means a new proof type.
contract FundingVerifier is IVerifier {
    IVerifier public immutable honk;
    IKnownRoots public immutable vault;

    error UnknownRoot();
    error NoteSpent();

    constructor(IVerifier honk_, IKnownRoots vault_) {
        honk = honk_;
        vault = vault_;
    }

    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool) {
        if (publicInputs.length != 6 || !vault.isKnownRoot(publicInputs[0])) revert UnknownRoot();
        if (!fundingNotesUnspent(vault, publicInputs)) revert NoteSpent();
        return honk.verify(proof, publicInputs);
    }
}
