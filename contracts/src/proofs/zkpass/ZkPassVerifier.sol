// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice A zkPass TransGate result (EVM path), as returned by `@zkpass/transgate-js-sdk` `launch(schemaId, recipient)`.
/// @dev taskId and schemaId are the ASCII ids right-padded into bytes32 (web3 `stringToHex`), uHash is the
///      provider-side user hash (zkPass "nullifier"), publicFieldsHash commits to the schema's public fields.
struct ZkPassProof {
    bytes32 taskId;
    bytes32 schemaId;
    bytes32 uHash;
    address recipient;
    bytes32 publicFieldsHash;
    address validator;
    bytes allocatorSignature;
    bytes validatorSignature;
}

/// @title ZkPassVerifier
/// @notice Checks a zkPass zkTLS result on chain, the same two checks the official zkPass `ProofVerifier` example
///         makes: the task allocator signed (taskId, schemaId, validator), and that validator signed
///         (taskId, schemaId, uHash, publicFieldsHash, recipient). Both are EIP-191 personal-sign over keccak(abi.encode).
/// @dev The zkTLS session and proof generation happen between the user's TransGate client and zkPass nodes; this
///      contract trusts the zkPass allocator key (immutable) to have assigned an honest validator. It does not see the
///      private source data, only hashes. A result with recipient == 0 is refused: every BLACKOUT use binds a wallet.
contract ZkPassVerifier {
    /// zkPass EVM task allocator (TransGate JS SDK `EVMTaskAllocator`, zkPass-tutorial-examples ProofVerifier).
    address public immutable allocator;

    error NoRecipient();

    constructor(address allocator_) {
        allocator = allocator_;
    }

    function verify(ZkPassProof calldata p) public view returns (bool) {
        if (p.recipient == address(0)) revert NoRecipient();
        bytes32 a = keccak256(abi.encode(p.taskId, p.schemaId, p.validator));
        if (_signer(a, p.allocatorSignature) != allocator) return false;
        bytes32 v = keccak256(abi.encode(p.taskId, p.schemaId, p.uHash, p.publicFieldsHash, p.recipient));
        return p.validator != address(0) && _signer(v, p.validatorSignature) == p.validator;
    }

    /// EIP-191 recover with low-s and v in {27, 28}; any malformed signature yields address(0).
    function _signer(bytes32 h, bytes calldata sig) private pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        if (v != 27 && v != 28) return address(0);
        return ecrecover(keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)), v, r, s);
    }
}
