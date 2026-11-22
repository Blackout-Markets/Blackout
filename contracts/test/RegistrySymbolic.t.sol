// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "../src/SettlementFactory.sol";
import {SettlementRegistry} from "../src/SettlementRegistry.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {Test} from "forge-std/Test.sol";

/// Symbolic (Halmos) and fuzz (forge) checks of the settlement state machine over every 4-step transition sequence.
contract RegistrySymbolicTest is Test {
    SettlementFactory factory;
    SettlementRegistry reg;
    bytes32 constant ID = bytes32(uint256(1));

    function setUp() public {
        factory = new SettlementFactory(address(this)); // deployed the way production does
        reg = factory.registry();
    }

    function _register() internal {
        vm.prank(address(factory));
        reg.register(ID, address(this)); // this test is the module
    }

    function _terminal(Status s) internal pure returns (bool) {
        return s == Status.Settled || s == Status.Refunded || s == Status.Cancelled || s == Status.Invalidated;
    }

    function _step(Status prev, uint8 raw) internal returns (Status) {
        Status to = Status(raw % 9);
        try reg.setStatus(ID, to) {
            Status now_ = reg.statusOf(ID);
            assert(now_ == to);
            assert(!_terminal(prev)); // terminal states never move
            assert(to != Status.None && to != Status.Created); // never rewinds
            if (to == Status.Settled) assert(prev == Status.Funded); // settle only from fully funded
            if (to == Status.Refunded) assert(prev == Status.Expired); // refund only after expiry
            if (to == Status.Funded) assert(prev == Status.Created || prev == Status.PartiallyFunded);
            if (to == Status.Invalidated) assert(prev == Status.Created);
            return to;
        } catch {
            assert(reg.statusOf(ID) == prev); // a rejected transition changes nothing
            return prev;
        }
    }

    function check_stateMachine(uint8 a, uint8 b, uint8 c, uint8 d) public {
        _register();
        Status s = Status.Created;
        s = _step(s, a);
        s = _step(s, b);
        s = _step(s, c);
        s = _step(s, d);
        assert(reg.isFinal(ID) == (s == Status.Settled));
    }

    function testFuzz_stateMachine(uint8 a, uint8 b, uint8 c, uint8 d) public {
        check_stateMachine(a, b, c, d);
    }

    function check_onlyModuleMoves(address who, uint8 raw) public {
        _register();
        vm.assume(who != address(this));
        vm.prank(who);
        try reg.setStatus(ID, Status(raw % 9)) {
            assert(false);
        } catch {}
        assert(reg.statusOf(ID) == Status.Created);
    }
}
