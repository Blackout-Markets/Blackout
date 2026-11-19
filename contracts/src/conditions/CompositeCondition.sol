// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "../SettlementFactory.sol";
import {ICondition} from "../interfaces/ICondition.sol";

/// @title CompositeCondition
/// @notice Boolean composition of condition modules (brief §10.3): AND, OR and THRESHOLD (k of n), nestable.
///         params = abi.encode(Node) with Node = (uint8 op, uint8 k, Child[] children), Child = (module, params).
///         A child whose module is this contract is a nested node: its params are decoded and evaluated in-frame,
///         not through an external self-call.
/// @dev Every leaf module must be allowlisted in the factory, checked over the whole tree at evaluation time. Without that, putting
///      this contract on the allowlist would let any agreement smuggle in an unvetted module. Delisting a leaf
///      therefore makes composites that use it unmet (the same as a reverting condition: delays, never traps,
///      since AgreementEngine.refund needs no condition).
///      A leaf that reverts counts as false, so OR / THRESHOLD branches stay usable when one source is down.
///      Malformed trees (bad op, k out of range, too wide, too deep) revert, which the engine reads as unmet.
///      Evaluation short-circuits; gas is bounded by MAX_CHILDREN ** MAX_DEPTH leaf calls in the worst case.
contract CompositeCondition is ICondition {
    uint8 public constant AND = 0;
    uint8 public constant OR = 1;
    uint8 public constant THRESHOLD = 2;
    uint256 public constant MAX_CHILDREN = 8;
    uint256 public constant MAX_DEPTH = 4;

    struct Child {
        ICondition module;
        bytes params;
    }

    SettlementFactory public immutable factory;

    error BadNode();
    error TooDeep();
    error ConditionNotAllowed(address module);

    constructor(SettlementFactory factory_) {
        factory = factory_;
    }

    function encodeNode(uint8 op, uint8 k, Child[] calldata children) external pure returns (bytes memory) {
        return abi.encode(op, k, children);
    }

    function isMet(bytes32 agreementId, bytes calldata params) external view returns (bool) {
        _validate(params, 1);
        return _eval(agreementId, params, 1);
    }

    /// @notice Per-child result of the top-level node (bit i = child i met), for UIs and receipts.
    ///         Evaluates every child, no short-circuit.
    function explain(bytes32 agreementId, bytes calldata params) external view returns (bool met, uint256 bits) {
        _validate(params, 1);
        (uint8 op, uint8 k, Child[] memory cs) = _decode(params);
        uint256 hits = 0;
        for (uint256 i; i < cs.length; ++i) {
            if (_child(agreementId, cs[i], 1)) {
                bits |= 1 << i;
                ++hits;
            }
        }
        met = _need(op, k, cs.length) <= hits;
    }

    /// Whole-tree shape and allowlist check before any leaf runs, so a tree is valid or not regardless of which
    /// branch short-circuits (an unvetted module never sits in an agreement, even in a branch not taken today).
    function _validate(bytes memory params, uint256 depth) internal view {
        if (depth > MAX_DEPTH) revert TooDeep();
        (uint8 op, uint8 k, Child[] memory cs) = _decode(params);
        _need(op, k, cs.length);
        for (uint256 i; i < cs.length; ++i) {
            address m = address(cs[i].module);
            if (m == address(this)) _validate(cs[i].params, depth + 1);
            else if (!factory.isCondition(m)) revert ConditionNotAllowed(m);
        }
    }

    function _eval(bytes32 id, bytes memory params, uint256 depth) internal view returns (bool) {
        (uint8 op, uint8 k, Child[] memory cs) = _decode(params);
        uint256 need = _need(op, k, cs.length);
        uint256 hits = 0;
        for (uint256 i; i < cs.length; ++i) {
            if (_child(id, cs[i], depth)) {
                if (++hits >= need) return true;
            } else if (op == AND || need - hits > cs.length - i - 1) {
                return false; // the rest cannot reach `need` any more
            }
        }
        return false;
    }

    function _child(bytes32 id, Child memory c, uint256 depth) internal view returns (bool) {
        if (address(c.module) == address(this)) return _eval(id, c.params, depth + 1);
        try c.module.isMet(id, c.params) returns (bool met) {
            return met;
        } catch {
            return false;
        }
    }

    function _decode(bytes memory params) internal pure returns (uint8 op, uint8 k, Child[] memory cs) {
        (op, k, cs) = abi.decode(params, (uint8, uint8, Child[]));
        if (cs.length == 0 || cs.length > MAX_CHILDREN) revert BadNode();
    }

    /// Number of children that must hold.
    function _need(uint8 op, uint8 k, uint256 n) internal pure returns (uint256) {
        if (op == AND && k == 0) return n;
        if (op == OR && k == 0) return 1;
        if (op == THRESHOLD && k != 0 && k <= n) return k;
        revert BadNode();
    }
}
