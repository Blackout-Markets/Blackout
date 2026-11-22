// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {AcceptAll} from "./VaultInvariants.t.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Test} from "forge-std/Test.sol";

/// ShieldedVault accounting rules with the proof check stubbed out (AcceptAll): these hold for any proof the
/// verifier accepts, so they do not depend on the circuit. Halmos `check_*`, forge fuzz `testFuzz_*`.
/// Commitments are concrete so the Poseidon2 Merkle append stays concrete; nullifiers and amounts are symbolic.
contract VaultSymbolicTest is Test {
    uint256 constant CAP = 1000e6;
    ShieldedVault vault;
    MockToken token;
    address user = address(0xA11CE);

    function setUp() public {
        vault = new ShieldedVault(new AcceptAll(), address(this));
        token = new MockToken("USDG", "USDG", 6);
        vault.setDepositCap(address(token), CAP);
        token.mint(user, 1e30);
        vm.prank(user);
        token.approve(address(vault), type(uint256).max);
    }

    function _tx(bytes32 n0, bytes32 n1, int256 amt, uint256 c) internal returns (bool ok) {
        ShieldedVault.Proof memory p;
        p.root = vault.currentRoot();
        p.nullifiers = [n0, n1];
        p.commitments = [bytes32(c), bytes32(c + 1)];
        ShieldedVault.ExtData memory e;
        e.extAmount = amt;
        e.token = amt == 0 ? address(0) : address(token);
        e.recipient = user;
        vm.prank(user);
        try vault.transact(p, e) {
            ok = true;
        } catch {}
    }

    /// A nullifier is accepted at most once, within a tx and across txs; every accepted tx marks both spent.
    function _nullifiers(bytes32 a, bytes32 b, bytes32 c, bytes32 d) internal {
        bool ok1 = _tx(a, b, 0, 1);
        assertEq(ok1, a != b);
        if (ok1) assertTrue(vault.nullifierSpent(a) && vault.nullifierSpent(b));
        bool fresh = c != d && !vault.nullifierSpent(c) && !vault.nullifierSpent(d);
        bool ok2 = _tx(c, d, 0, 3);
        assertEq(ok2, fresh);
        if (ok1 && ok2) assertTrue(c != a && c != b && d != a && d != b);
    }

    /// Deposits above the per-asset cap, or into a closed asset, never move tokens; accepted deposits move exactly
    /// `amt`, and withdrawals never pay out more than the vault holds.
    function _cap(uint256 amt, uint256 out) internal {
        amt = amt % (2 * CAP + 1);
        uint256 before = token.balanceOf(address(vault));
        bool ok = _tx(bytes32(uint256(1)), bytes32(uint256(2)), int256(amt), 1);
        assertEq(ok, amt <= CAP); // amt == 0 is a private transfer (no token leg)
        assertEq(token.balanceOf(address(vault)), before + (ok ? amt : 0));

        out = out % (2 * CAP + 1);
        uint256 held = token.balanceOf(address(vault));
        bool okW = _tx(bytes32(uint256(3)), bytes32(uint256(4)), -int256(out), 3);
        if (out == 0) assertTrue(okW); // zero: private transfer
        else assertEq(okW, out <= held);
        assertEq(token.balanceOf(address(vault)), okW ? held - out : held);

        vault.setDepositCap(address(token), 0);
        assertFalse(_tx(bytes32(uint256(5)), bytes32(uint256(6)), 1, 5));
    }

    function check_nullifierSingleUse(bytes32 a, bytes32 b, bytes32 c, bytes32 d) public {
        _nullifiers(a, b, c, d);
    }

    function testFuzz_nullifierSingleUse(bytes32 a, bytes32 b, bytes32 c, bytes32 d, bool reuse) public {
        if (reuse) c = a; // make the replay branch common under fuzzing
        _nullifiers(a, b, c, d);
    }

    function check_depositCap(uint256 amt, uint256 out) public {
        _cap(amt, out);
    }

    function testFuzz_depositCap(uint256 amt, uint256 out) public {
        _cap(amt, out);
    }
}
