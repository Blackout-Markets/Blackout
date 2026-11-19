// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IVerifier} from "../shielded/TransactVerifier.sol";

interface IKnownRoots {
    function isKnownRoot(bytes32 root) external view returns (bool);
}

/// @title FundingVerifier
/// @notice The verifier bound to `blackout.proof.funding.v1` in the ProofRegistry. Wraps the generated UltraHonk
///         verifier of circuits/funding and adds the one check the circuit cannot make: the proven tree root must
///         be a root the ShieldedVault actually had. Without it a prover could invent a tree full of fake notes.
/// @dev Public inputs: [root, asset, threshold, context]. Both dependencies are immutable, like every registry
///      binding: a new circuit or vault means a new proof type.
contract FundingVerifier is IVerifier {
    IVerifier public immutable honk;
    IKnownRoots public immutable vault;

    error UnknownRoot();

    constructor(IVerifier honk_, IKnownRoots vault_) {
        honk = honk_;
        vault = vault_;
    }

    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool) {
        if (publicInputs.length != 4 || !vault.isKnownRoot(publicInputs[0])) revert UnknownRoot();
        return honk.verify(proof, publicInputs);
    }
}
