// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ExactTransfer} from "../libraries/ExactTransfer.sol";
import {Poseidon2} from "./Poseidon2.sol";
import {IVerifier} from "./TransactVerifier.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title ShieldedVault
/// @notice Multi-asset shielded pool (brief §9.5). Public ERC-20 in, private notes inside, public ERC-20 out.
///         Every state change is one `transact` carrying an UltraHonk proof of the `circuits/transact` statement:
///         notes exist under a known root, the caller knows their spend secret, nullifiers are correctly derived,
///         and value is conserved. The vault then appends the two new commitments at the next free pair itself.
/// @dev The proof depends on the tree only through the membership root, so it stays valid while other
///      transactions land first (INTERNAL_AUDIT BO-04). Tree nodes are hashed here with Poseidon2.sol, which is
///      locked to Barretenberg / Noir `Poseidon2::hash` by test vectors (test/Poseidon2.t.sol).
///      Events carry commitments, nullifiers and note ciphertexts only. Deposit and withdrawal amounts are public
///      by nature (an ERC-20 transfer); private transfers expose neither amount nor asset.
///      The owner can only set per-asset deposit caps. Withdrawals never depend on the owner or on a cap.
contract ShieldedVault is Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using ExactTransfer for IERC20;

    uint256 public constant FIELD_SIZE = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 public constant TREE_DEPTH = 20;
    uint256 public constant ROOT_HISTORY_SIZE = 64;
    int256 public constant MAX_EXT_AMOUNT = 2 ** 127;
    /// @notice Leaves kept for withdrawals only. A zero-value private transfer needs no tokens (padding inputs skip
    ///         membership), so gas alone could fill the tree; without a reserve that would also block every
    ///         withdrawal and lock the pool (INTERNAL_AUDIT BO-02). Deposits and transfers stop at the reserve.
    uint256 public constant WITHDRAW_RESERVE = 2 ** 16;
    /// @dev Root of the empty depth-20 Poseidon2 tree. Locked against the circuit (`test_empty_root`) and the SDK.
    bytes32 public constant EMPTY_ROOT = 0x1c8c3ca0b3a3d75850fcd4dc7bf1e3445cd0cfff3ca510630fd90b47e8a24755;

    struct Proof {
        bytes proof;
        bytes32 root; // membership root, any of the last ROOT_HISTORY_SIZE roots
        bytes32[2] nullifiers;
        bytes32[2] commitments;
    }

    struct ExtData {
        address recipient; // withdrawal recipient
        int256 extAmount; // > 0 deposit, < 0 withdrawal, 0 private transfer
        address token; // zero for private transfers
        bytes encryptedOutput1;
        bytes encryptedOutput2;
    }

    IVerifier public immutable verifier;

    /// @notice Max deposit per transact for each asset. Zero means deposits of that asset are closed.
    mapping(address token => uint256) public depositCap;
    mapping(bytes32 => bool) public nullifierSpent;

    bytes32[ROOT_HISTORY_SIZE] public roots;
    uint32 public currentRootIndex;
    uint32 public nextIndex;
    /// @dev filledSubtrees[h] = last left node written at height h (h = 1 is the pair level), for the append.
    uint256[TREE_DEPTH] internal filledSubtrees;

    event NewCommitment(bytes32 indexed commitment, uint256 indexed index, bytes encryptedOutput);
    event NewNullifier(bytes32 indexed nullifier);
    event DepositCapSet(address indexed token, uint256 cap);

    error UnknownRoot();
    error NullifierSpent();
    error DuplicateNullifier();
    error InvalidExtAmount();
    error InvalidToken();
    error DepositClosed();
    error DepositAboveCap();
    error InvalidRecipient();
    error TreeFull();
    error InvalidProof();
    error InvalidCommitment();

    constructor(IVerifier verifier_, address owner_) Ownable(owner_) {
        verifier = verifier_;
        roots[0] = EMPTY_ROOT;
    }

    function setDepositCap(address token, uint256 cap) external onlyOwner {
        if (token == address(0)) revert InvalidToken();
        depositCap[token] = cap;
        emit DepositCapSet(token, cap);
    }

    function currentRoot() public view returns (bytes32) {
        return roots[currentRootIndex];
    }

    function isKnownRoot(bytes32 root) public view returns (bool) {
        if (root == bytes32(0)) return false;
        uint256 i = currentRootIndex;
        for (uint256 k = 0; k < ROOT_HISTORY_SIZE; k++) {
            if (roots[i] == root) return true;
            i = i == 0 ? ROOT_HISTORY_SIZE - 1 : i - 1;
        }
        return false;
    }

    /// @notice Binds recipient, amount, token and note ciphertexts to the proof (no front-running or swapping).
    function extDataHash(ExtData calldata e) public view returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode(block.chainid, address(this), e))) % FIELD_SIZE);
    }

    function transact(Proof calldata p, ExtData calldata e) external nonReentrant {
        if (!isKnownRoot(p.root)) revert UnknownRoot();
        if (p.nullifiers[0] == p.nullifiers[1]) revert DuplicateNullifier();
        if (nullifierSpent[p.nullifiers[0]] || nullifierSpent[p.nullifiers[1]]) revert NullifierSpent();
        if (e.extAmount >= MAX_EXT_AMOUNT || e.extAmount <= -MAX_EXT_AMOUNT) revert InvalidExtAmount();
        if (uint256(p.commitments[0]) >= FIELD_SIZE || uint256(p.commitments[1]) >= FIELD_SIZE) {
            revert InvalidCommitment();
        }
        uint256 limit = e.extAmount < 0 ? 2 ** TREE_DEPTH : 2 ** TREE_DEPTH - WITHDRAW_RESERVE;
        if (uint256(nextIndex) + 2 > limit) revert TreeFull();

        uint256 publicAsset = 0; // 0 = no public token leg
        if (e.extAmount == 0) {
            if (e.token != address(0)) revert InvalidToken();
        } else {
            if (e.token == address(0)) revert InvalidToken();
            publicAsset = uint256(uint160(e.token));
        }
        if (e.extAmount > 0) {
            uint256 cap = depositCap[e.token];
            if (cap == 0) revert DepositClosed();
            if (uint256(e.extAmount) > cap) revert DepositAboveCap();
        } else if (e.extAmount < 0 && e.recipient == address(0)) {
            revert InvalidRecipient();
        }

        bytes32[] memory pi = new bytes32[](8);
        pi[0] = p.root;
        pi[1] = bytes32(_fieldAmount(e.extAmount));
        pi[2] = bytes32(publicAsset);
        pi[3] = extDataHash(e);
        pi[4] = p.nullifiers[0];
        pi[5] = p.nullifiers[1];
        pi[6] = p.commitments[0];
        pi[7] = p.commitments[1];
        // The generated verifier reverts on most malformed proofs instead of returning false.
        try verifier.verify(p.proof, pi) returns (bool ok) {
            if (!ok) revert InvalidProof();
        } catch {
            revert InvalidProof();
        }

        if (e.extAmount > 0) IERC20(e.token).pullExact(msg.sender, uint256(e.extAmount));

        nullifierSpent[p.nullifiers[0]] = true;
        nullifierSpent[p.nullifiers[1]] = true;
        emit NewNullifier(p.nullifiers[0]);
        emit NewNullifier(p.nullifiers[1]);

        uint32 index = nextIndex;
        nextIndex = index + 2;
        uint32 slot = uint32((currentRootIndex + 1) % ROOT_HISTORY_SIZE);
        currentRootIndex = slot;
        roots[slot] = _appendPair(index / 2, uint256(p.commitments[0]), uint256(p.commitments[1]));
        emit NewCommitment(p.commitments[0], index, e.encryptedOutput1);
        emit NewCommitment(p.commitments[1], index + 1, e.encryptedOutput2);

        if (e.extAmount < 0) IERC20(e.token).safeTransfer(e.recipient, uint256(-e.extAmount));
    }

    /// @dev Incremental Merkle append of one pair at `pairIndex`; returns the new root. Mirrors
    ///      the SDK CommitmentTree (packages/shielded) (empty leaf = 0, node = Poseidon2(left, right)).
    function _appendPair(uint256 pairIndex, uint256 left, uint256 right) internal returns (bytes32) {
        uint256 node = Poseidon2.hash2(left, right);
        uint256 idx = pairIndex;
        for (uint256 h = 1; h < TREE_DEPTH; h++) {
            if (idx & 1 == 0) {
                filledSubtrees[h] = node;
                node = Poseidon2.hash2(node, Poseidon2.zero(h));
            } else {
                node = Poseidon2.hash2(filledSubtrees[h], node);
            }
            idx >>= 1;
        }
        return bytes32(node);
    }

    function _fieldAmount(int256 a) internal pure returns (uint256) {
        return a >= 0 ? uint256(a) : FIELD_SIZE - uint256(-a);
    }
}
