// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {ObjectionCondition} from "../src/conditions/Conditions.sol";
import {ICondition} from "../src/interfaces/ICondition.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Test} from "forge-std/Test.sol";

/// Optimistic agreements: paid after a challenge window unless the named objector objects inside it.
contract ObjectionConditionTest is Test {
    SettlementFactory factory;
    AgreementEngine engine;
    ObjectionCondition objection;
    MockToken usd;
    address payer = makeAddr("payer");
    address payee = makeAddr("payee");
    address objector = makeAddr("objector");
    address stranger = makeAddr("stranger");

    function setUp() public {
        factory = new SettlementFactory(address(this));
        engine = new AgreementEngine(factory);
        objection = new ObjectionCondition();
        usd = new MockToken("USD", "USD", 6);
        factory.setModule(address(engine), true);
        factory.setAsset(address(usd), true);
        factory.setCondition(address(objection), true);
        usd.mint(payer, 1_000e6);
        vm.prank(payer);
        usd.approve(address(engine), type(uint256).max);
    }

    function _open(uint64 window) internal returns (bytes32 id, AgreementEngine.Agreement memory a) {
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(
            ICondition(address(objection)), abi.encode(objector, uint64(block.timestamp) + window)
        );
        a = AgreementEngine.Agreement(
            payer, payee, address(usd), 100e6, uint64(block.timestamp + 7 days), bytes32(0), cs
        );
        vm.prank(payer);
        id = engine.create(a);
    }

    function test_releasesAfterWindowWithoutObjection() public {
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(2 days);
        (bool ok,) = engine.conditionsMet(id, a);
        assertFalse(ok, "inside the window");
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(id, a);
        vm.warp(block.timestamp + 2 days);
        engine.finalize(id, a);
        assertEq(usd.balanceOf(payee), 100e6);
    }

    function test_objectionInsideWindowBlocksAndRefunds() public {
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(2 days);
        vm.prank(objector);
        objection.object(id);
        vm.warp(block.timestamp + 3 days);
        (bool ok,) = engine.conditionsMet(id, a);
        assertFalse(ok, "objected");
        vm.warp(a.deadline + 1);
        engine.refund(id, a);
        assertEq(usd.balanceOf(payer), 1_000e6);
    }

    function test_strangerAndLateObjectionsDoNotCount() public {
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(2 days);
        vm.prank(stranger);
        objection.object(id);
        vm.warp(block.timestamp + 2 days);
        vm.prank(objector);
        objection.object(id); // at the end of the window: too late
        engine.finalize(id, a);
        assertEq(usd.balanceOf(payee), 100e6);
    }

    function test_objectionIsPerAgreementAndOnce() public {
        (bytes32 id1, AgreementEngine.Agreement memory a1) = _open(1 days);
        vm.warp(block.timestamp + 1);
        (bytes32 id2, AgreementEngine.Agreement memory a2) = _open(1 days);
        vm.startPrank(objector);
        objection.object(id1);
        vm.expectRevert(ObjectionCondition.AlreadyObjected.selector);
        objection.object(id1);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        (bool ok1,) = engine.conditionsMet(id1, a1);
        (bool ok2,) = engine.conditionsMet(id2, a2);
        assertFalse(ok1);
        assertTrue(ok2);
    }
}
