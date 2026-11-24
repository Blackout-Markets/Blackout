// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BilateralEscrow} from "../src/BilateralEscrow.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {Base} from "./Settlement.t.sol";
import {PermitToken} from "./mocks/PermitToken.sol";

/// Gasless seller deposit: a relayer submits the seller's leg with the seller's Fund signature and an EIP-2612 permit.
contract GaslessFundTest is Base {
    PermitToken tsla;
    uint256 sellerKey;
    address gSeller;
    address relayer = makeAddr("relayer");

    function setUp() public override {
        super.setUp();
        tsla = new PermitToken("Tesla", "TSLA");
        vm.prank(owner);
        factory.setAsset(address(tsla), true);
        (gSeller, sellerKey) = makeAddrAndKey("gaslessSeller");
        tsla.mint(gSeller, 10e18);
    }

    function _deal() internal returns (bytes32 id, BilateralEscrow.Terms memory t) {
        t = BilateralEscrow.Terms({
            buyer: buyer,
            seller: gSeller,
            payToken: address(usdg),
            payAmount: 2_000e6,
            deliverToken: address(tsla),
            deliverAmount: 5e18,
            deadline: uint64(block.timestamp + 1 hours),
            salt: bytes32(0)
        });
        vm.prank(buyer);
        id = escrow.createAndFund(t);
    }

    function _sign(bytes32 digest) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sellerKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _permit(uint256 amount) internal view returns (BilateralEscrow.Permit memory p) {
        p.deadline = block.timestamp + 1 hours;
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                gSeller,
                address(escrow),
                amount,
                tsla.nonces(gSeller),
                p.deadline
            )
        );
        (p.v, p.r, p.s) =
            vm.sign(sellerKey, keccak256(abi.encodePacked("\x19\x01", tsla.DOMAIN_SEPARATOR(), structHash)));
    }

    function test_relayerSettlesWithPermitAndSellerPaysNoGas() public {
        (bytes32 id, BilateralEscrow.Terms memory t) = _deal();
        assertEq(gSeller.balance, 0);
        vm.prank(relayer);
        escrow.fundFor(id, t, gSeller, _sign(escrow.fundDigest(id, gSeller)), _permit(5e18));
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Settled));
        assertEq(tsla.balanceOf(buyer), 5e18);
        assertEq(usdg.balanceOf(gSeller), 2_000e6);
        assertEq(usdg.balanceOf(relayer) + tsla.balanceOf(relayer), 0, "relayer gains nothing");
    }

    function test_frontRunPermitStillFunds() public {
        (bytes32 id, BilateralEscrow.Terms memory t) = _deal();
        BilateralEscrow.Permit memory p = _permit(5e18);
        tsla.permit(gSeller, address(escrow), 5e18, p.deadline, p.v, p.r, p.s); // griefer uses the permit first
        vm.prank(relayer);
        escrow.fundFor(id, t, gSeller, _sign(escrow.fundDigest(id, gSeller)), p);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Settled));
    }

    function test_allowanceAloneIsNotEnough() public {
        // seller approved the escrow for an earlier deal; a stranger opens a deal naming the seller at a bad price
        vm.prank(gSeller);
        tsla.approve(address(escrow), type(uint256).max);
        (bytes32 id, BilateralEscrow.Terms memory t) = _deal();
        bytes memory forged = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), uint8(27));
        BilateralEscrow.Permit memory none;
        vm.expectRevert(); // ECDSA rejects garbage before it can count as the seller's signature
        escrow.fundFor(id, t, gSeller, forged, none);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(uint256(keccak256("someone else")), escrow.fundDigest(id, gSeller));
        vm.expectRevert(BilateralEscrow.BadSignature.selector);
        escrow.fundFor(id, t, gSeller, abi.encodePacked(r, s, v), none);
        assertEq(tsla.balanceOf(gSeller), 10e18);
    }

    function test_signatureIsBoundToOneDealAndCannotReplay() public {
        (bytes32 id, BilateralEscrow.Terms memory t) = _deal();
        vm.warp(block.timestamp + 1);
        t.salt = bytes32(uint256(1));
        vm.prank(buyer);
        bytes32 id2 = escrow.createAndFund(t);
        bytes memory sig2 = _sign(escrow.fundDigest(id2, gSeller));
        BilateralEscrow.Permit memory none;
        vm.prank(gSeller);
        tsla.approve(address(escrow), type(uint256).max);
        t.salt = bytes32(0);
        vm.expectRevert(BilateralEscrow.BadSignature.selector);
        escrow.fundFor(id, t, gSeller, sig2, none);
        t.salt = bytes32(uint256(1));
        escrow.fundFor(id2, t, gSeller, sig2, none);
        vm.expectRevert(BilateralEscrow.DealClosed.selector);
        escrow.fundFor(id2, t, gSeller, sig2, none);
    }

    function test_cannotRedirectLegToWrongPartyOrTerms() public {
        (bytes32 id, BilateralEscrow.Terms memory t) = _deal();
        bytes memory sig = _sign(escrow.fundDigest(id, gSeller));
        BilateralEscrow.Permit memory p = _permit(5e18);
        t.deliverAmount = 6e18;
        vm.expectRevert(BilateralEscrow.TermsMismatch.selector);
        escrow.fundFor(id, t, gSeller, sig, p);
        t.deliverAmount = 5e18;
        vm.expectRevert(BilateralEscrow.BadSignature.selector);
        escrow.fundFor(id, t, stranger, sig, p);
    }
}
