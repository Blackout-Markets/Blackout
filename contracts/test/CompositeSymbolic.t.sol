// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "../src/SettlementFactory.sol";
import {CompositeCondition} from "../src/conditions/CompositeCondition.sol";
import {ICondition} from "../src/interfaces/ICondition.sol";
import {Test} from "forge-std/Test.sol";

/// Leaf whose answer is fixed per params: `abi.encode(bool)`.
contract BoolLeaf is ICondition {
    function isMet(bytes32, bytes calldata params) external pure returns (bool) {
        return abi.decode(params, (bool));
    }
}

/// Symbolic (Halmos) and fuzz (forge) checks that CompositeCondition's short-circuit `_eval` equals a plain count.
contract CompositeSymbolicTest is Test {
    SettlementFactory factory;
    CompositeCondition comp;
    BoolLeaf leaf;

    function setUp() public {
        factory = new SettlementFactory(address(this));
        comp = new CompositeCondition(factory);
        leaf = new BoolLeaf();
        factory.setCondition(address(leaf), true);
    }

    function _node(uint8 op, uint8 k, bool[4] memory v, uint256 n) internal view returns (bytes memory) {
        CompositeCondition.Child[] memory cs = new CompositeCondition.Child[](n);
        for (uint256 i; i < n; ++i) {
            cs[i] = CompositeCondition.Child(leaf, abi.encode(v[i]));
        }
        return abi.encode(op, k, cs);
    }

    function _expected(uint8 op, uint8 k, bool[4] memory v, uint256 n) internal pure returns (bool) {
        uint256 hits;
        for (uint256 i; i < n; ++i) {
            if (v[i]) ++hits;
        }
        if (op == 0) return hits == n;
        if (op == 1) return hits >= 1;
        return hits >= k;
    }

    function _valid(uint8 op, uint8 k, uint256 n) internal pure returns (bool) {
        return (op == 0 && k == 0) || (op == 1 && k == 0) || (op == 2 && k != 0 && k <= n);
    }

    /// For every op, k, 1..4 children and every truth assignment: isMet == count semantics, and
    /// explain agrees with isMet and reports exactly the true children; malformed nodes revert.
    function _check(uint8 op, uint8 k, uint256 n, bool a, bool b, bool c, bool d) internal view {
        bool[4] memory v = [a, b, c, d];
        bytes memory p = _node(op, k, v, n);
        if (!_valid(op, k, n)) {
            try comp.isMet(0, p) returns (bool) {
                assert(false);
            } catch {}
            return;
        }
        bool met = comp.isMet(0, p);
        assert(met == _expected(op, k, v, n));
        (bool m2, uint256 bits) = comp.explain(0, p);
        assert(m2 == met);
        for (uint256 i; i < n; ++i) {
            assert(((bits >> i) & 1 == 1) == v[i]);
        }
        assert(bits >> n == 0);
    }

    // Halmos needs a concrete child count; one symbolic check per width.
    function check_eval1(uint8 op, uint8 k, bool a) public view {
        _check(op, k, 1, a, false, false, false);
    }

    function check_eval2(uint8 op, uint8 k, bool a, bool b) public view {
        _check(op, k, 2, a, b, false, false);
    }

    function check_eval3(uint8 op, uint8 k, bool a, bool b, bool c) public view {
        _check(op, k, 3, a, b, c, false);
    }

    function check_eval4(uint8 op, uint8 k, bool a, bool b, bool c, bool d) public view {
        _check(op, k, 4, a, b, c, d);
    }

    function testFuzz_evalMatchesCount(uint8 op, uint8 k, uint8 n, bool a, bool b, bool c, bool d) public view {
        _check(op % 4, k % 6, uint256(n % 4) + 1, a, b, c, d);
    }
}
