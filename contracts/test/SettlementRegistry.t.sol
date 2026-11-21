// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementRegistry} from "../src/SettlementRegistry.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {Test} from "forge-std/Test.sol";

/// Exhaustive check of the settlement state machine: every (from, to) pair over the 9 states is either the
/// documented transition or reverts BadTransition. This test acts as both factory and module.
contract SettlementRegistryTest is Test {
    SettlementRegistry reg;

    function setUp() public {
        reg = new SettlementRegistry(address(this));
    }

    function _allowed(uint8 f, uint8 t) internal pure returns (bool) {
        Status from = Status(f);
        Status to = Status(t);
        if (from == Status.Created) {
            return to == Status.PartiallyFunded || to == Status.Funded || to == Status.Expired || to == Status.Cancelled
                || to == Status.Invalidated;
        }
        if (from == Status.PartiallyFunded) {
            return to == Status.Funded || to == Status.Expired || to == Status.Cancelled;
        }
        if (from == Status.Funded) return to == Status.Settled || to == Status.Expired;
        if (from == Status.Expired) return to == Status.Refunded;
        return false;
    }

    /// Drives a fresh id to `target` along a legal path; returns false when `target` is unreachable (None).
    function _reach(bytes32 id, uint8 target) internal returns (bool) {
        if (Status(target) == Status.None) return false;
        reg.register(id, address(this));
        Status s = Status(target);
        if (s == Status.Created) return true;
        if (s == Status.Settled) {
            reg.setStatus(id, Status.Funded);
        } else if (s == Status.Refunded) {
            reg.setStatus(id, Status.Expired);
        }
        reg.setStatus(id, s);
        return true;
    }

    function test_transitionMatrix() public {
        uint256 legal;
        for (uint8 f = 0; f < 9; f++) {
            for (uint8 t = 0; t < 9; t++) {
                bytes32 id = keccak256(abi.encode(f, t));
                if (!_reach(id, f)) continue;
                if (_allowed(f, t)) {
                    reg.setStatus(id, Status(t));
                    assertEq(uint8(reg.statusOf(id)), t);
                    legal++;
                } else {
                    vm.expectRevert(abi.encodeWithSelector(SettlementRegistry.BadTransition.selector, f, t));
                    reg.setStatus(id, Status(t));
                }
            }
        }
        assertEq(legal, 11);
    }

    function test_onlyFactoryAndModule() public {
        bytes32 id = keccak256("x");
        vm.prank(address(0xBEEF));
        vm.expectRevert(SettlementRegistry.NotFactory.selector);
        reg.register(id, address(this));
        reg.register(id, address(this));
        vm.expectRevert(SettlementRegistry.AlreadyRegistered.selector);
        reg.register(id, address(this));
        vm.prank(address(0xBEEF));
        vm.expectRevert(SettlementRegistry.NotModule.selector);
        reg.setStatus(id, Status.Funded);
        assertFalse(reg.isFinal(id));
        reg.setStatus(id, Status.Funded);
        reg.setStatus(id, Status.Settled);
        assertTrue(reg.isFinal(id));
        assertEq(reg.moduleOf(id), address(this));
    }
}
