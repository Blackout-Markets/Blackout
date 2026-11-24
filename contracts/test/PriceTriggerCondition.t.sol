// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {PriceTriggerCondition} from "../src/conditions/PriceTriggerCondition.sol";
import {ICondition} from "../src/interfaces/ICondition.sol";
import {MockPriceFeed} from "./mocks/MockPriceFeed.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Test} from "forge-std/Test.sol";

/// Price-trigger agreements: paid once the named feed reports a price at or beyond the threshold.
contract PriceTriggerConditionTest is Test {
    SettlementFactory factory;
    AgreementEngine engine;
    PriceTriggerCondition cond;
    MockPriceFeed feed;
    MockToken usd;
    address payer = makeAddr("payer");
    address payee = makeAddr("payee");

    function setUp() public {
        vm.warp(1_000_000);
        factory = new SettlementFactory(address(this));
        engine = new AgreementEngine(factory);
        cond = new PriceTriggerCondition();
        feed = new MockPriceFeed(8);
        usd = new MockToken("USD", "USD", 6);
        factory.setModule(address(engine), true);
        factory.setAsset(address(usd), true);
        factory.setCondition(address(cond), true);
        usd.mint(payer, 1_000e6);
        vm.prank(payer);
        usd.approve(address(engine), type(uint256).max);
    }

    function _open(uint8 direction, int256 threshold)
        internal
        returns (bytes32 id, AgreementEngine.Agreement memory a)
    {
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(
            ICondition(address(cond)),
            abi.encode(address(feed), direction, threshold, uint32(1 hours), uint64(block.timestamp))
        );
        a = AgreementEngine.Agreement(
            payer, payee, address(usd), 100e6, uint64(block.timestamp + 7 days), bytes32(0), cs
        );
        vm.prank(payer);
        id = engine.create(a);
    }

    function _met(bytes32 id, AgreementEngine.Agreement memory a) internal view returns (bool ok) {
        (ok,) = engine.conditionsMet(id, a);
    }

    function test_releasesWhenPriceRisesToThreshold() public {
        feed.push(400e8);
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(0, 450e8);
        assertFalse(_met(id, a), "below threshold");
        vm.warp(block.timestamp + 10);
        feed.push(451e8);
        assertTrue(_met(id, a));
        engine.finalize(id, a);
        assertEq(usd.balanceOf(payee), 100e6);
    }

    function test_fallsToDirection() public {
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(1, 300e8);
        feed.push(310e8);
        assertFalse(_met(id, a));
        feed.push(300e8);
        assertTrue(_met(id, a), "equal counts");
    }

    function test_latchKeepsReleaseAfterPriceMovesBack() public {
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(0, 450e8);
        vm.warp(block.timestamp + 5);
        uint80 r = feed.push(460e8);
        cond.trigger(id, a.conditions[0].params, r);
        vm.warp(block.timestamp + 5);
        feed.push(420e8);
        vm.warp(block.timestamp + 2 hours); // live round is stale and below: only the latch holds
        assertTrue(_met(id, a));
        vm.expectRevert(PriceTriggerCondition.AlreadyTriggered.selector);
        cond.trigger(id, a.conditions[0].params, r);
        engine.finalize(id, a);
        assertEq(usd.balanceOf(payee), 100e6);
    }

    function test_staleOrPreAgreementRoundsDoNotCount() public {
        uint80 early = feed.push(500e8); // crossed before the agreement existed
        vm.warp(block.timestamp + 1);
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(0, 450e8);
        assertFalse(_met(id, a), "pre-agreement round");
        vm.expectRevert(PriceTriggerCondition.NotCrossed.selector);
        cond.trigger(id, a.conditions[0].params, early);

        uint80 r = feed.push(460e8);
        vm.warp(block.timestamp + 1 hours + 1);
        assertFalse(_met(id, a), "stale live round");
        vm.expectRevert(PriceTriggerCondition.NotCrossed.selector);
        cond.trigger(id, a.conditions[0].params, r);

        vm.warp(a.deadline + 1);
        engine.refund(id, a);
        assertEq(usd.balanceOf(payer), 1_000e6);
    }

    function test_nonPositiveAnswersAndBrokenFeedsAreUnmet() public {
        (bytes32 id, AgreementEngine.Agreement memory a) = _open(1, 300e8);
        feed.push(0);
        assertFalse(_met(id, a), "zero answer");
        feed.push(-1);
        assertFalse(_met(id, a), "negative answer");

        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(
            ICondition(address(cond)), abi.encode(address(usd), uint8(0), int256(1), uint32(1 hours), uint64(0))
        );
        assertFalse(cond.isMet(id, cs[0].params), "a non-feed reverts and reads as unmet");
    }

    function test_latchIsPerAgreement() public {
        (bytes32 id1, AgreementEngine.Agreement memory a1) = _open(0, 450e8);
        vm.warp(block.timestamp + 1);
        uint80 r = feed.push(460e8);
        cond.trigger(id1, a1.conditions[0].params, r);
        assertEq(cond.triggeredAt(id1, keccak256(a1.conditions[0].params)), block.timestamp);
        assertEq(cond.triggeredAt(bytes32(uint256(1)), keccak256(a1.conditions[0].params)), 0);
    }
}
