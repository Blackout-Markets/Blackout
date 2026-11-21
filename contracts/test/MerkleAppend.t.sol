// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Poseidon2} from "../src/shielded/Poseidon2.sol";
import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {IVerifier} from "../src/shielded/TransactVerifier.sol";
import {Test} from "forge-std/Test.sol";

contract AppendHarness is ShieldedVault {
    constructor() ShieldedVault(IVerifier(address(1)), address(this)) {}

    function appendPair(uint256 pairIndex, uint256 l, uint256 r) external returns (bytes32) {
        return _appendPair(pairIndex, l, r);
    }

    function fieldAmount(int256 a) external pure returns (uint256) {
        return _fieldAmount(a);
    }
}

/// Differential test of the vault's incremental append (BO-04) against a full recomputation of the tree.
contract MerkleAppendTest is Test {
    AppendHarness h;

    function setUp() public {
        h = new AppendHarness();
    }

    function _naiveRoot(uint256[] memory leaves) internal pure returns (bytes32) {
        uint256[] memory level = leaves;
        for (uint256 d = 0; d < 20; d++) {
            uint256 n = (level.length + 1) / 2;
            uint256[] memory up = new uint256[](n);
            for (uint256 i = 0; i < n; i++) {
                uint256 r = 2 * i + 1 < level.length ? level[2 * i + 1] : Poseidon2.zero(d);
                up[i] = Poseidon2.hash2(level[2 * i], r);
            }
            level = up;
        }
        return bytes32(level[0]);
    }

    function testFuzz_appendMatchesFullRecompute(uint256 seed, uint8 pairsRaw) public {
        uint256 pairs = bound(pairsRaw, 1, 12);
        uint256[] memory leaves = new uint256[](2 * pairs);
        bytes32 root;
        for (uint256 i = 0; i < pairs; i++) {
            leaves[2 * i] = uint256(keccak256(abi.encode(seed, 2 * i))) % h.FIELD_SIZE();
            leaves[2 * i + 1] = uint256(keccak256(abi.encode(seed, 2 * i + 1))) % h.FIELD_SIZE();
            root = h.appendPair(i, leaves[2 * i], leaves[2 * i + 1]);
            uint256[] memory prefix = new uint256[](2 * i + 2);
            for (uint256 j = 0; j < prefix.length; j++) {
                prefix[j] = leaves[j];
            }
            assertEq(root, _naiveRoot(prefix));
        }
    }

    // ---------- Halmos (symbolic) ----------

    /// extAmount -> field element is injective and round-trips for every amount the vault can see.
    function check_fieldAmountRoundTrip(int256 a) public view {
        vm.assume(a > -int256(2 ** 248) && a < int256(2 ** 248));
        uint256 f = h.fieldAmount(a);
        assert(f < h.FIELD_SIZE());
        int256 back = f < h.FIELD_SIZE() / 2 ? int256(f) : -int256(h.FIELD_SIZE() - f);
        assert(back == a);
    }
}
