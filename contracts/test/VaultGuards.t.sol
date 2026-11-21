// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {IVerifier} from "../src/shielded/TransactVerifier.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Test, Vm} from "forge-std/Test.sol";

contract SwitchVerifier is IVerifier {
    bool public result = true;

    function set(bool r) external {
        result = r;
    }

    function verify(bytes calldata, bytes32[] calldata) external view returns (bool) {
        return result;
    }
}

/// Guard-level tests with a switchable verifier. They exist to kill the Gambit mutants that the real-proof suite
/// could not reach (every revert path in transact, the tree reserve, root history wraparound, event indices).
contract VaultGuardsTest is Test {
    ShieldedVault v;
    SwitchVerifier sv;
    MockToken t;
    address alice = address(0xA11CE);
    uint256 n; // nullifier/commitment counter

    function setUp() public {
        sv = new SwitchVerifier();
        v = new ShieldedVault(sv, address(this));
        t = new MockToken("T", "T", 18);
        v.setDepositCap(address(t), 1e21);
        t.mint(alice, 1e24);
        vm.prank(alice);
        t.approve(address(v), type(uint256).max);
    }

    function _p() internal returns (ShieldedVault.Proof memory p) {
        p.root = v.currentRoot();
        p.nullifiers[0] = bytes32(++n);
        p.nullifiers[1] = bytes32(++n);
        p.commitments[0] = bytes32(++n);
        p.commitments[1] = bytes32(++n);
    }

    function _e(int256 amt) internal view returns (ShieldedVault.ExtData memory e) {
        e.recipient = alice;
        e.extAmount = amt;
        e.token = amt == 0 ? address(0) : address(t);
    }

    function _send(ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) internal {
        vm.prank(alice);
        v.transact(p, e);
    }

    function _expect(ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e, bytes4 sel) internal {
        vm.prank(alice);
        vm.expectRevert(sel);
        v.transact(p, e);
    }

    function test_verifierFalseRejected() public {
        sv.set(false);
        _expect(_p(), _e(1e18), ShieldedVault.InvalidProof.selector);
    }

    function test_duplicateNullifierRejected() public {
        ShieldedVault.Proof memory p = _p();
        p.nullifiers[1] = p.nullifiers[0];
        _expect(p, _e(1e18), ShieldedVault.DuplicateNullifier.selector);
    }

    function test_extAmountBounds() public {
        int256 m = v.MAX_EXT_AMOUNT();
        _expect(_p(), _e(m), ShieldedVault.InvalidExtAmount.selector);
        _expect(_p(), _e(-m), ShieldedVault.InvalidExtAmount.selector);
        // -MAX + 1 passes the bound check and reaches the next guard (withdraw of more than the vault holds)
        ShieldedVault.Proof memory p = _p();
        ShieldedVault.ExtData memory e = _e(-m + 1);
        vm.prank(alice);
        vm.expectRevert();
        v.transact(p, e);
        _expect(_p(), _e(-m - 1), ShieldedVault.InvalidExtAmount.selector);
    }

    function test_publicLegNeedsToken() public {
        ShieldedVault.ExtData memory e = _e(1e18);
        e.token = address(0);
        _expect(_p(), e, ShieldedVault.InvalidToken.selector);
        e = _e(0);
        e.token = address(t);
        _expect(_p(), e, ShieldedVault.InvalidToken.selector);
    }

    function test_setCapZeroTokenRejected() public {
        vm.expectRevert(ShieldedVault.InvalidToken.selector);
        v.setDepositCap(address(0), 1);
    }

    function test_zeroRootUnknown() public {
        assertFalse(v.isKnownRoot(bytes32(0)));
        // roots[1..63] are still zero right after deploy; a zero root must not pass as known.
        ShieldedVault.Proof memory p = _p();
        p.root = bytes32(0);
        _expect(p, _e(1e18), ShieldedVault.UnknownRoot.selector);
    }

    function test_withdrawReserveExact() public {
        assertEq(v.WITHDRAW_RESERVE(), 2 ** 16);
        uint256 cap = 2 ** 20 - 2 ** 16;
        _setNextIndex(uint32(cap - 2));
        _send(_p(), _e(1e18)); // last deposit slot before the reserve
        _expect(_p(), _e(1e18), ShieldedVault.TreeFull.selector);
        _expect(_p(), _e(0), ShieldedVault.TreeFull.selector);
        _send(_p(), _e(-1e17)); // withdrawals still go through into the reserve
    }

    function test_treeFullAtCapacity() public {
        _send(_p(), _e(1e18));
        _setNextIndex(uint32(2 ** 20 - 2));
        _send(_p(), _e(-1e17));
        _expect(_p(), _e(-1e17), ShieldedVault.TreeFull.selector);
    }

    function test_rootHistoryWraps() public {
        bytes32 first;
        for (uint256 i = 0; i < 64; i++) {
            _send(_p(), _e(1e18));
            if (i == 0) first = v.currentRoot();
        }
        // 64 roots after EMPTY_ROOT: EMPTY_ROOT is gone, the first post-deposit root is the oldest still known.
        assertFalse(v.isKnownRoot(v.EMPTY_ROOT()));
        assertTrue(v.isKnownRoot(first));
        _send(_p(), _e(1e18));
        assertFalse(v.isKnownRoot(first));
    }

    function test_commitmentEventIndices() public {
        _send(_p(), _e(1e18));
        ShieldedVault.Proof memory p = _p();
        vm.recordLogs();
        _send(p, _e(1e18));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("NewCommitment(bytes32,uint256,bytes)");
        uint256 seen;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != sig) continue;
            assertEq(logs[i].topics[1], p.commitments[seen]);
            assertEq(uint256(logs[i].topics[2]), 2 + seen);
            seen++;
        }
        assertEq(seen, 2);
    }

    function _setNextIndex(uint32 idx) internal {
        bytes32 s = vm.load(address(v), bytes32(uint256(68)));
        uint256 w = (uint256(s) & ~(uint256(type(uint32).max) << 32)) | (uint256(idx) << 32);
        vm.store(address(v), bytes32(uint256(68)), bytes32(w));
        assertEq(v.nextIndex(), idx);
    }
}
