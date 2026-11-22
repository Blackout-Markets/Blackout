// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {BilateralEscrow} from "../src/BilateralEscrow.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {SettlementRegistry} from "../src/SettlementRegistry.sol";
import {AttestationCondition, SettlementCondition, TimeCondition} from "../src/conditions/Conditions.sol";
import {ICondition} from "../src/interfaces/ICondition.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {ExactTransfer} from "../src/libraries/ExactTransfer.sol";
import {FeeToken, FreezableToken, MockToken} from "./mocks/MockToken.sol";
import {Test} from "forge-std/Test.sol";

contract RevertingCondition is ICondition {
    function isMet(bytes32, bytes calldata) external pure returns (bool) {
        revert("boom");
    }
}

abstract contract Base is Test {
    SettlementFactory factory;
    SettlementRegistry registry;
    BilateralEscrow escrow;
    AgreementEngine engine;
    MockToken usdg;
    MockToken nvda;

    address owner = makeAddr("safe");
    address buyer = makeAddr("buyer");
    address seller = makeAddr("seller");
    address stranger = makeAddr("stranger");

    function setUp() public virtual {
        factory = new SettlementFactory(owner);
        registry = factory.registry();
        escrow = new BilateralEscrow(factory);
        engine = new AgreementEngine(factory);
        usdg = new MockToken("Test USDG", "USDG", 6);
        nvda = new MockToken("Test NVDA", "NVDA", 18);
        vm.startPrank(owner);
        factory.setModule(address(escrow), true);
        factory.setModule(address(engine), true);
        factory.setAsset(address(usdg), true);
        factory.setAsset(address(nvda), true);
        vm.stopPrank();

        usdg.mint(buyer, 1_000_000e6);
        nvda.mint(seller, 1_000e18);
        vm.prank(buyer);
        usdg.approve(address(escrow), type(uint256).max);
        vm.prank(seller);
        nvda.approve(address(escrow), type(uint256).max);
        vm.prank(buyer);
        usdg.approve(address(engine), type(uint256).max);
    }

    function _terms(uint256 pay, uint256 deliver) internal view returns (BilateralEscrow.Terms memory) {
        return BilateralEscrow.Terms({
            buyer: buyer,
            seller: seller,
            payToken: address(usdg),
            payAmount: pay,
            deliverToken: address(nvda),
            deliverAmount: deliver,
            deadline: uint64(block.timestamp + 1 hours),
            salt: bytes32(0)
        });
    }
}

contract BilateralEscrowTest is Base {
    // Flow A: create → fund → fund → atomic settle
    function test_atomicSettlement() public {
        BilateralEscrow.Terms memory t = _terms(7_200e6, 40e18);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.PartiallyFunded));

        vm.expectEmit(true, true, false, false);
        emit BilateralEscrow.SettlementReceipt(id, escrow.hashTerms(t), bytes32(0));
        vm.prank(seller);
        escrow.fund(id, t);

        assertEq(uint8(registry.statusOf(id)), uint8(Status.Settled));
        assertTrue(registry.isFinal(id));
        assertEq(nvda.balanceOf(buyer), 40e18);
        assertEq(usdg.balanceOf(seller), 7_200e6);
        assertEq(usdg.balanceOf(address(escrow)), 0);
        assertEq(nvda.balanceOf(address(escrow)), 0);
    }

    function test_idIsPredictable() public {
        BilateralEscrow.Terms memory t = _terms(1e6, 1e18);
        bytes32 predicted = factory.predictId(address(escrow), seller, escrow.hashTerms(t));
        vm.prank(seller);
        assertEq(escrow.create(t), predicted);
    }

    // Flow B: one side funds, deadline passes, anyone refunds
    function test_timeoutRefund() public {
        BilateralEscrow.Terms memory t = _terms(7_200e6, 40e18);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);

        vm.prank(stranger);
        vm.expectRevert(BilateralEscrow.NotExpired.selector);
        escrow.refund(id, t);

        vm.warp(t.deadline + 1);
        vm.prank(seller);
        vm.expectRevert(BilateralEscrow.PastDeadline.selector);
        escrow.fund(id, t);

        vm.prank(stranger);
        escrow.refund(id, t);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Refunded));
        assertEq(usdg.balanceOf(buyer), 1_000_000e6);

        vm.expectRevert(BilateralEscrow.DealClosed.selector);
        escrow.refund(id, t);
    }

    /// BO-03: the seller gets frozen by its own token; the buyer's refund must still go through.
    function test_frozenPartyDoesNotLockCounterparty() public {
        FreezableToken frz = new FreezableToken();
        vm.prank(owner);
        factory.setAsset(address(frz), true);
        frz.mint(seller, 10e18);
        vm.prank(seller);
        frz.approve(address(escrow), type(uint256).max);
        BilateralEscrow.Terms memory t = _terms(5e6, 1e18);
        t.deliverToken = address(frz);
        vm.prank(seller);
        bytes32 id = escrow.createAndFund(t);
        frz.setFrozen(seller, true);
        vm.prank(buyer);
        escrow.fund(id, t); // settling is unaffected: the frozen seller only receives usdg
        assertEq(frz.balanceOf(buyer), 1e18);

        // second deal: seller funds, gets frozen, deal expires; the refund must not revert
        frz.setFrozen(seller, false);
        t.salt = bytes32(uint256(1));
        vm.prank(seller);
        id = escrow.createAndFund(t);
        frz.setFrozen(seller, true);
        vm.warp(t.deadline + 1);
        vm.prank(stranger);
        escrow.refund(id, t);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Refunded));
        assertEq(escrow.owed(address(frz), seller), 1e18);

        address fresh = makeAddr("fresh");
        vm.prank(stranger);
        vm.expectRevert(BilateralEscrow.NothingOwed.selector);
        escrow.claim(address(frz), stranger);
        vm.prank(seller);
        escrow.claim(address(frz), fresh);
        assertEq(frz.balanceOf(fresh), 1e18);
        assertEq(escrow.owed(address(frz), seller), 0);
    }

    function test_frozenSideDoesNotBlockBuyerRefund() public {
        FreezableToken frz = new FreezableToken();
        vm.prank(owner);
        factory.setAsset(address(frz), true);
        frz.mint(buyer, 10e18);
        vm.prank(buyer);
        frz.approve(address(escrow), type(uint256).max);
        BilateralEscrow.Terms memory t = _terms(1e18, 1e18);
        t.payToken = address(frz);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);
        vm.prank(seller);
        nvda.approve(address(escrow), 0); // seller never funds
        frz.setFrozen(buyer, true);
        vm.prank(seller);
        escrow.cancel(id, t); // would revert without the fallback
        assertEq(escrow.owed(address(frz), buyer), 1e18);
    }

    function test_cancelReturnsDeposit() public {
        BilateralEscrow.Terms memory t = _terms(5e6, 1e18);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);
        vm.prank(stranger);
        vm.expectRevert(BilateralEscrow.NotParty.selector);
        escrow.cancel(id, t);
        vm.prank(seller);
        escrow.cancel(id, t);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Cancelled));
        assertEq(usdg.balanceOf(buyer), 1_000_000e6);
    }

    function test_strangerCannotFund() public {
        BilateralEscrow.Terms memory t = _terms(5e6, 1e18);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);
        vm.prank(stranger);
        vm.expectRevert(BilateralEscrow.NotParty.selector);
        escrow.fund(id, t);
    }

    function test_cancelAfterDeadlineRejected() public {
        BilateralEscrow.Terms memory t = _terms(5e6, 1e18);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);
        vm.warp(t.deadline + 1);
        vm.prank(seller);
        vm.expectRevert(BilateralEscrow.PastDeadline.selector);
        escrow.cancel(id, t);
    }

    function test_factoryAdminGuards() public {
        vm.startPrank(owner);
        vm.expectRevert(SettlementFactory.ZeroAddress.selector);
        factory.setModule(address(0), true);
        vm.expectRevert(SettlementFactory.ZeroAddress.selector);
        factory.setAsset(address(0), true);
        vm.expectRevert(SettlementFactory.ZeroAddress.selector);
        factory.setCondition(address(0), true);
        factory.setAsset(address(nvda), false);
        vm.stopPrank();
        assertFalse(factory.isAsset(address(nvda)));
    }

    function test_rejectsTamperedTerms() public {
        BilateralEscrow.Terms memory t = _terms(7_200e6, 40e18);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);
        t.deliverAmount = 1; // seller tries to deliver less
        vm.prank(seller);
        vm.expectRevert(BilateralEscrow.TermsMismatch.selector);
        escrow.fund(id, t);
    }

    function test_noDoubleFunding() public {
        BilateralEscrow.Terms memory t = _terms(1e6, 1e18);
        vm.startPrank(buyer);
        bytes32 id = escrow.createAndFund(t);
        vm.expectRevert(BilateralEscrow.AlreadyFunded.selector);
        escrow.fund(id, t);
        vm.stopPrank();
    }

    function test_settledCannotBeRefunded() public {
        BilateralEscrow.Terms memory t = _terms(1e6, 1e18);
        vm.prank(buyer);
        bytes32 id = escrow.createAndFund(t);
        vm.prank(seller);
        escrow.fund(id, t);
        vm.warp(t.deadline + 1);
        vm.expectRevert(BilateralEscrow.DealClosed.selector);
        escrow.refund(id, t);
    }

    function test_rejectsInvalidTerms() public {
        BilateralEscrow.Terms memory t = _terms(0, 1e18);
        vm.prank(buyer);
        vm.expectRevert(BilateralEscrow.InvalidTerms.selector);
        escrow.create(t);

        t = _terms(1e6, 1e18);
        vm.prank(stranger);
        vm.expectRevert(BilateralEscrow.NotParty.selector);
        escrow.create(t);
    }

    function test_rejectsUnlistedAsset() public {
        MockToken rogue = new MockToken("R", "R", 18);
        BilateralEscrow.Terms memory t = _terms(1e6, 1e18);
        t.deliverToken = address(rogue);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(SettlementFactory.AssetNotAllowed.selector, address(rogue)));
        escrow.create(t);
    }

    function test_rejectsFeeOnTransferToken() public {
        FeeToken fee = new FeeToken();
        vm.prank(owner);
        factory.setAsset(address(fee), true);
        fee.mint(buyer, 100e18);
        BilateralEscrow.Terms memory t = _terms(1e6, 1e18);
        t.payToken = address(fee);
        t.payAmount = 100e18;
        vm.startPrank(buyer);
        fee.approve(address(escrow), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(ExactTransfer.InexactTransfer.selector, address(fee), 100e18, 99e18));
        escrow.createAndFund(t);
        vm.stopPrank();
    }

    function test_onlyModuleMovesStatus() public {
        BilateralEscrow.Terms memory t = _terms(1e6, 1e18);
        vm.prank(buyer);
        bytes32 id = escrow.create(t);
        vm.expectRevert(SettlementRegistry.NotModule.selector);
        registry.setStatus(id, Status.Settled);
        vm.expectRevert(SettlementRegistry.NotFactory.selector);
        registry.register(keccak256("x"), address(this));
    }

    function test_onlyOwnerCurates() public {
        vm.prank(stranger);
        vm.expectRevert();
        factory.setAsset(address(1), true);
    }

    function testFuzz_settleConservesBalances(uint96 pay, uint96 deliver, bool sellerFirst) public {
        pay = uint96(bound(pay, 1, 1_000_000e6));
        deliver = uint96(bound(deliver, 1, 1_000e18));
        BilateralEscrow.Terms memory t = _terms(pay, deliver);
        vm.prank(buyer);
        bytes32 id = escrow.create(t);
        if (sellerFirst) {
            vm.prank(seller);
            escrow.fund(id, t);
            vm.prank(buyer);
            escrow.fund(id, t);
        } else {
            vm.prank(buyer);
            escrow.fund(id, t);
            vm.prank(seller);
            escrow.fund(id, t);
        }
        assertEq(usdg.balanceOf(seller), pay);
        assertEq(nvda.balanceOf(buyer), deliver);
        assertEq(usdg.balanceOf(buyer) + pay, 1_000_000e6);
        assertEq(nvda.balanceOf(seller) + deliver, 1_000e18);
    }
}

contract AgreementEngineTest is Base {
    TimeCondition timeC;
    SettlementCondition settledC;
    AttestationCondition attestC;
    address oracle = makeAddr("oracle");

    function setUp() public override {
        super.setUp();
        timeC = new TimeCondition();
        settledC = new SettlementCondition(registry);
        attestC = new AttestationCondition();
        vm.startPrank(owner);
        factory.setCondition(address(timeC), true);
        factory.setCondition(address(settledC), true);
        factory.setCondition(address(attestC), true);
        vm.stopPrank();
    }

    function _agreement(AgreementEngine.Condition[] memory cs)
        internal
        view
        returns (AgreementEngine.Agreement memory)
    {
        return AgreementEngine.Agreement({
            payer: buyer,
            payee: seller,
            asset: address(usdg),
            amount: 1_000e6,
            deadline: uint64(block.timestamp + 7 days),
            salt: bytes32(0),
            conditions: cs
        });
    }

    // Flow C: conditional milestone payment (time + attestation)
    function test_milestonePayment() public {
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](2);
        cs[0] = AgreementEngine.Condition(timeC, abi.encode(uint64(block.timestamp + 1 days)));
        cs[1] = AgreementEngine.Condition(attestC, abi.encode(oracle));
        AgreementEngine.Agreement memory a = _agreement(cs);

        vm.prank(buyer);
        bytes32 id = engine.create(a);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Funded));

        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(id, a);

        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 1));
        engine.finalize(id, a);

        vm.prank(stranger); // wrong attestor does not count
        attestC.attest(id);
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 1));
        engine.finalize(id, a);

        vm.prank(oracle);
        attestC.attest(id);
        vm.prank(stranger);
        engine.finalize(id, a);
        assertEq(usdg.balanceOf(seller), 1_000e6);
        assertTrue(registry.isFinal(id));
    }

    // Flow D: payment B releases only after settlement A is final
    function test_chainedSettlement() public {
        BilateralEscrow.Terms memory t = _terms(7_200e6, 40e18);
        vm.prank(buyer);
        bytes32 upstream = escrow.createAndFund(t);

        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(settledC, abi.encode(upstream));
        AgreementEngine.Agreement memory a = _agreement(cs);
        vm.prank(buyer);
        bytes32 id = engine.create(a);

        (bool ok,) = engine.conditionsMet(id, a);
        assertFalse(ok);

        vm.prank(seller);
        escrow.fund(upstream, t);
        engine.finalize(id, a);
        assertTrue(registry.isFinal(id));
    }

    function test_engineCloseAndTermsGuards() public {
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(timeC, abi.encode(uint64(0)));
        AgreementEngine.Agreement memory a = _agreement(cs);
        vm.prank(buyer);
        bytes32 id = engine.create(a);
        AgreementEngine.Agreement memory bad = _agreement(cs);
        bad.amount = 1;
        vm.expectRevert(AgreementEngine.TermsMismatch.selector);
        engine.finalize(id, bad);
        vm.expectRevert(AgreementEngine.NotExpired.selector);
        engine.refund(id, a);
        engine.finalize(id, a);
        vm.expectRevert(AgreementEngine.Closed.selector);
        engine.finalize(id, a);

        vm.prank(buyer);
        id = engine.create(a);
        vm.warp(block.timestamp + 8 days);
        engine.refund(id, a);
        vm.expectRevert(AgreementEngine.Closed.selector);
        engine.refund(id, a);
    }

    function test_refundAfterDeadlineEvenIfConditionReverts() public {
        RevertingCondition bad = new RevertingCondition();
        vm.prank(owner);
        factory.setCondition(address(bad), true);
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(bad, "");
        AgreementEngine.Agreement memory a = _agreement(cs);
        vm.prank(buyer);
        bytes32 id = engine.create(a);

        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(id, a);

        vm.warp(a.deadline + 1);
        vm.expectRevert(AgreementEngine.PastDeadline.selector);
        engine.finalize(id, a);
        engine.refund(id, a);
        assertEq(usdg.balanceOf(buyer), 1_000_000e6);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Refunded));
    }

    function test_rejectsUnlistedCondition() public {
        TimeCondition rogue = new TimeCondition();
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(rogue, abi.encode(uint64(0)));
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionNotAllowed.selector, address(rogue)));
        engine.create(_agreement(cs));
    }

    function test_onlyPayerCreates() public {
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(timeC, abi.encode(uint64(0)));
        vm.prank(stranger);
        vm.expectRevert(AgreementEngine.NotPayer.selector);
        engine.create(_agreement(cs));
    }
}

/// docs/OPERATIONS.md levers: delisting stops NEW exposure only; open deals still settle or refund.
contract IncidentLeversTest is Base {
    function test_delistStopsNewDealsButNotExits() public {
        BilateralEscrow.Terms memory a = _terms(1_000e6, 1e18);
        BilateralEscrow.Terms memory b = _terms(2_000e6, 2e18);
        b.salt = bytes32(uint256(1));
        vm.startPrank(buyer);
        bytes32 idA = escrow.createAndFund(a);
        bytes32 idB = escrow.createAndFund(b);
        vm.stopPrank();

        vm.startPrank(owner);
        factory.setModule(address(escrow), false);
        factory.setAsset(address(nvda), false);
        vm.stopPrank();

        BilateralEscrow.Terms memory c = _terms(1e6, 1);
        c.salt = bytes32(uint256(2));
        vm.prank(buyer);
        vm.expectRevert(SettlementFactory.NotModule.selector);
        escrow.createAndFund(c);

        vm.prank(seller); // open deal A still settles atomically
        escrow.fund(idA, a);
        assertEq(uint8(registry.statusOf(idA)), uint8(Status.Settled));
        assertEq(nvda.balanceOf(buyer), 1e18);

        vm.warp(b.deadline + 1); // open deal B still refunds
        vm.prank(stranger);
        escrow.refund(idB, b);
        assertEq(uint8(registry.statusOf(idB)), uint8(Status.Refunded));
        assertEq(usdg.balanceOf(buyer), 1_000_000e6 - 1_000e6);
    }
}
