// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BilateralEscrow} from "../src/BilateralEscrow.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {Test} from "forge-std/Test.sol";

/// @notice M2 cross-check: the off-chain quote commitment (packages/private-rfq `hashTerms`) must equal
///         BilateralEscrow.hashTerms for the same terms, or an accepted quote could not be settled.
///         The same vector is asserted in packages/private-rfq/test/private-rfq.test.ts.
contract CoordinationVectorTest is Test {
    function test_quoteCommitmentMatchesEscrowHashTerms() public {
        BilateralEscrow escrow = new BilateralEscrow(new SettlementFactory(address(this)));
        BilateralEscrow.Terms memory t = BilateralEscrow.Terms({
            buyer: 0x1111111111111111111111111111111111111111,
            seller: 0x2222222222222222222222222222222222222222,
            payToken: 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168,
            payAmount: 6_900_000_000,
            deliverToken: 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC,
            deliverAmount: 40e18,
            deadline: 1_800_003_600,
            salt: bytes32(uint256(0xaa))
        });
        assertEq(escrow.hashTerms(t), 0x95d5477dcf6f5714ff65a4ffc24e805ad2581dfa8b595df76f3b17ff3f3b2b52);
    }
}
