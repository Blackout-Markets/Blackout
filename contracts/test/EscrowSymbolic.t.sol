// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BilateralEscrow} from "../src/BilateralEscrow.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Test} from "forge-std/Test.sol";

/// Escrow conservation (Halmos `check_*`, forge fuzz `testFuzz_*`). For any amounts and any sequence of three
/// actions (fund by buyer, fund by seller, cancel by either party, refund after the deadline):
///  - the escrow holds exactly the deposits of the open deal and nothing once it is closed;
///  - value is conserved per token across buyer, seller and escrow;
///  - a closed deal ends either fully swapped (both funded) or with every deposit back with its owner.
contract EscrowSymbolicTest is Test {
    SettlementFactory factory;
    BilateralEscrow escrow;
    MockToken pay;
    MockToken dlv;
    address buyer = address(0xB0B);
    address seller = address(0x5E11);

    function setUp() public {
        factory = new SettlementFactory(address(this));
        escrow = new BilateralEscrow(factory);
        pay = new MockToken("Pay", "PAY", 6);
        dlv = new MockToken("Dlv", "DLV", 18);
        factory.setModule(address(escrow), true);
        factory.setAsset(address(pay), true);
        factory.setAsset(address(dlv), true);
    }

    function _run(uint128 payAmt, uint128 dlvAmt, uint8 a0, uint8 a1, uint8 a2) internal {
        vm.assume(payAmt > 0 && dlvAmt > 0);
        BilateralEscrow.Terms memory t = BilateralEscrow.Terms({
            buyer: buyer,
            seller: seller,
            payToken: address(pay),
            payAmount: payAmt,
            deliverToken: address(dlv),
            deliverAmount: dlvAmt,
            deadline: uint64(block.timestamp + 1 days),
            salt: bytes32(0)
        });
        pay.mint(buyer, payAmt);
        dlv.mint(seller, dlvAmt);
        vm.prank(buyer);
        pay.approve(address(escrow), payAmt);
        vm.prank(seller);
        dlv.approve(address(escrow), dlvAmt);
        vm.prank(buyer);
        bytes32 id = escrow.create(t);

        uint8[3] memory acts = [a0, a1, a2];
        for (uint256 i; i < 3; ++i) {
            _act(id, t, acts[i] % 5);
            _invariants(id, payAmt, dlvAmt);
        }
    }

    function _act(bytes32 id, BilateralEscrow.Terms memory t, uint8 a) internal {
        if (a == 0) vm.prank(buyer);
        else if (a == 1 || a == 3) vm.prank(seller);
        else if (a == 2) vm.prank(buyer);
        if (a <= 1) {
            try escrow.fund(id, t) {} catch {}
        } else if (a <= 3) {
            try escrow.cancel(id, t) {} catch {}
        } else {
            vm.warp(t.deadline + 1);
            try escrow.refund(id, t) {} catch {}
        }
    }

    function _invariants(bytes32 id, uint256 payAmt, uint256 dlvAmt) internal view {
        (, bool bf, bool sf, bool closed) = escrow.deals(id);
        // conservation (MockToken never fails a transfer, so `owed` stays empty)
        assertEq(pay.balanceOf(buyer) + pay.balanceOf(seller) + pay.balanceOf(address(escrow)), payAmt);
        assertEq(dlv.balanceOf(buyer) + dlv.balanceOf(seller) + dlv.balanceOf(address(escrow)), dlvAmt);
        if (!closed) {
            assertEq(pay.balanceOf(address(escrow)), bf ? payAmt : 0);
            assertEq(dlv.balanceOf(address(escrow)), sf ? dlvAmt : 0);
            assertEq(pay.balanceOf(seller), 0);
            assertEq(dlv.balanceOf(buyer), 0);
            return;
        }
        assertEq(pay.balanceOf(address(escrow)), 0);
        assertEq(dlv.balanceOf(address(escrow)), 0);
        if (bf && sf) {
            assertEq(pay.balanceOf(seller), payAmt);
            assertEq(dlv.balanceOf(buyer), dlvAmt);
        } else {
            assertEq(pay.balanceOf(buyer), payAmt);
            assertEq(dlv.balanceOf(seller), dlvAmt);
        }
    }

    function check_conservation(uint128 payAmt, uint128 dlvAmt, uint8 a0, uint8 a1, uint8 a2) public {
        _run(payAmt, dlvAmt, a0, a1, a2);
    }

    function testFuzz_conservation(uint128 payAmt, uint128 dlvAmt, uint8 a0, uint8 a1, uint8 a2) public {
        _run(payAmt, dlvAmt, a0, a1, a2);
    }
}
