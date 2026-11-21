// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Poseidon2} from "../src/shielded/Poseidon2.sol";
import {Test} from "forge-std/Test.sol";

contract Poseidon2Harness {
    function hash2(uint256 a, uint256 b) external pure returns (uint256) {
        return Poseidon2.hash2(a, b);
    }

    function zero(uint256 h) external pure returns (uint256) {
        return Poseidon2.zero(h);
    }
}

/// Vectors from bb.js `poseidon2Hash` (packages/shielded `poseidon2`), the hash the Noir circuits use.
contract Poseidon2Test is Test {
    Poseidon2Harness internal h = new Poseidon2Harness();

    function test_vectors_match_bb() public view {
        assertEq(h.hash2(0, 0), 0x0b63a53787021a4a962a452c2921b3663aff1ffd8d5510540f8e659e782956f1);
        assertEq(h.hash2(1, 2), 0x038682aa1cb5ae4e0a3f13da432a95c77c5c111f6f030faf9cad641ce1ed7383);
    }

    function test_zero_chain() public view {
        assertEq(h.zero(0), 0);
        for (uint256 k = 1; k <= 20; k++) {
            assertEq(h.zero(k), h.hash2(h.zero(k - 1), h.zero(k - 1)));
        }
        // ShieldedVault.EMPTY_ROOT, locked against the circuit's test_empty_root
        assertEq(h.zero(20), 0x1c8c3ca0b3a3d75850fcd4dc7bf1e3445cd0cfff3ca510630fd90b47e8a24755);
    }

    function test_zero_out_of_range_reverts() public {
        vm.expectRevert();
        h.zero(21);
    }

    function test_gas_hash2() public {
        uint256 g = gasleft();
        Poseidon2.hash2(3, 4);
        emit log_named_uint("hash2 gas", g - gasleft());
    }
}
