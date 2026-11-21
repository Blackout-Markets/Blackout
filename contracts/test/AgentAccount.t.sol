// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BilateralEscrow} from "../src/BilateralEscrow.sol";
import {AgentAccount} from "../src/agents/AgentAccount.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {Base} from "./Settlement.t.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/ERC4337Utils.sol";
import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev M5a: an agent trades for the user through a scoped session, never holding the root key.
contract AgentAccountTest is Base {
    AgentAccount acct;
    address ep = makeAddr("entryPoint");
    address root;
    uint256 rootKey;
    address agent;
    uint256 agentKey;
    bytes32 constant POLICY = keccak256("policy-v1");

    function setUp() public override {
        super.setUp();
        (root, rootKey) = makeAddrAndKey("root");
        (agent, agentKey) = makeAddrAndKey("agent");
        acct = new AgentAccount(IEntryPoint(ep), root);
        usdg.mint(address(acct), 100_000e6);
        _grant(1_000e6, 1_500e6);
    }

    function _grant(uint128 perCall, uint128 daily) internal {
        AgentAccount.Call[] memory calls = new AgentAccount.Call[](3);
        calls[0] = AgentAccount.Call(address(usdg), IERC20.approve.selector);
        calls[1] = AgentAccount.Call(address(escrow), BilateralEscrow.createAndFund.selector);
        calls[2] = AgentAccount.Call(address(escrow), BilateralEscrow.refund.selector);
        AgentAccount.Limit[] memory limits = new AgentAccount.Limit[](1);
        limits[0] = AgentAccount.Limit(address(usdg), perCall, daily);
        vm.prank(root);
        acct.grantSession(agent, uint48(block.timestamp), uint48(block.timestamp + 1 days), POLICY, calls, limits);
    }

    function _terms(uint256 pay) internal view returns (BilateralEscrow.Terms memory t) {
        t = _terms(pay, 5e18);
        t.buyer = address(acct);
    }

    function _agentCall(address target, bytes memory data) internal returns (bytes memory) {
        vm.prank(agent);
        return acct.executeAsSession(agent, target, 0, data);
    }

    function test_agentBuysWithinPolicy() public {
        BilateralEscrow.Terms memory t = _terms(900e6);
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 900e6)));
        bytes32 id =
            abi.decode(_agentCall(address(escrow), abi.encodeCall(BilateralEscrow.createAndFund, (t))), (bytes32));
        vm.prank(seller);
        escrow.fund(id, t);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Settled));
        assertEq(nvda.balanceOf(address(acct)), 5e18);
        (, uint256 left) = acct.remainingToday(agent, address(usdg));
        assertEq(left, 600e6);
    }

    function test_capsAndDailyReset() public {
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.OverPerCall.selector, 1_001e6, 1_000e6));
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 1_001e6)));
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 1_000e6)));
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.OverDaily.selector, 1_600e6, 1_500e6));
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 600e6)));
        vm.warp(1 days); // next UTC day, still inside the session window
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 600e6)));
    }

    function test_noWithdrawPath() public {
        // transfer to self-chosen address: recipient is not a granted contract
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.RecipientNotGranted.selector, agent));
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (agent, 1e6)));
        // transfer selector never granted
        vm.expectRevert(
            abi.encodeWithSelector(AgentAccount.CallNotAllowed.selector, address(usdg), IERC20.transfer.selector)
        );
        _agentCall(address(usdg), abi.encodeCall(IERC20.transfer, (agent, 1e6)));
        // a token without a limit cannot move at all, even approve to a granted target
        vm.expectRevert(
            abi.encodeWithSelector(AgentAccount.CallNotAllowed.selector, address(nvda), IERC20.approve.selector)
        );
        _agentCall(address(nvda), abi.encodeCall(IERC20.approve, (address(escrow), 1)));
        // native value
        vm.deal(address(acct), 1 ether);
        vm.prank(agent);
        vm.expectRevert(AgentAccount.ValueNotAllowed.selector);
        acct.executeAsSession(agent, address(escrow), 1, "");
        // root-only surface
        vm.prank(agent);
        vm.expectRevert(AgentAccount.NotOwner.selector);
        acct.execute(agent, 1 ether, "");
        // impersonating the session from another key
        vm.prank(stranger);
        vm.expectRevert(AgentAccount.NotAgent.selector);
        acct.executeAsSession(agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 1)));
        // self-escalation cannot be granted
        AgentAccount.Call[] memory calls = new AgentAccount.Call[](1);
        calls[0] = AgentAccount.Call(address(acct), AgentAccount.grantSession.selector);
        vm.prank(root);
        vm.expectRevert(
            abi.encodeWithSelector(
                AgentAccount.CallNotAllowed.selector, address(acct), AgentAccount.grantSession.selector
            )
        );
        acct.grantSession(agent, 0, uint48(block.timestamp + 1), POLICY, calls, new AgentAccount.Limit[](0));
    }

    function test_windowAndRevocation() public {
        vm.warp(block.timestamp + 1 days + 1);
        vm.expectRevert(AgentAccount.SessionInactive.selector);
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 1)));
        _grant(1_000e6, 1_500e6);
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 1)));
        vm.prank(root);
        acct.revokeSession(agent);
        vm.expectRevert(AgentAccount.SessionInactive.selector);
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 1)));
        assertFalse(acct.isCallAllowed(agent, address(usdg), IERC20.approve.selector));
    }

    function _op(bytes memory callData) internal view returns (PackedUserOperation memory u) {
        u.sender = address(acct);
        u.callData = callData;
    }

    function test_erc4337Validation() public {
        bytes32 h = keccak256("userOpHash");
        bytes memory cd = abi.encodeCall(
            AgentAccount.executeAsSession,
            (agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 5e6)))
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, h);
        PackedUserOperation memory u = _op(cd);
        u.signature = abi.encodePacked(bytes1(0x01), r, s, v);
        vm.prank(ep);
        uint256 vd = acct.validateUserOp(u, h, 0);
        assertEq(vd, ERC4337Utils.packValidationData(true, uint48(block.timestamp), uint48(block.timestamp + 1 days)));
        vm.prank(ep);
        acct.executeAsSession(agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 5e6)));
        assertEq(usdg.allowance(address(acct), address(escrow)), 5e6);

        // session-signed op aimed at an owner function fails validation
        u.callData = abi.encodeCall(AgentAccount.execute, (agent, 0, ""));
        vm.prank(ep);
        assertEq(acct.validateUserOp(u, h, 0), ERC4337Utils.SIG_VALIDATION_FAILED);
        // session-signed op naming a different agent fails
        u.callData = abi.encodeCall(AgentAccount.executeAsSession, (stranger, address(usdg), 0, ""));
        vm.prank(ep);
        assertEq(acct.validateUserOp(u, h, 0), ERC4337Utils.SIG_VALIDATION_FAILED);
        // ops that would revert in execution fail validation, so a leaked key cannot burn the account's gas deposit
        _expectRejected(u, h, abi.encodeCall(IERC20.approve, (address(escrow), 1_001e6)), 0, address(usdg)); // over per-call
        _expectRejected(u, h, abi.encodeCall(IERC20.approve, (stranger, 1e6)), 0, address(usdg)); // recipient not granted
        _expectRejected(u, h, abi.encodeCall(IERC20.transfer, (stranger, 1e6)), 0, address(usdg)); // selector not granted
        _expectRejected(u, h, abi.encodeCall(IERC20.approve, (address(escrow), 1e6)), 1, address(usdg)); // native value
        _expectRejected(u, h, abi.encodeCall(IERC20.approve, (address(escrow), 1e6)), 0, address(escrow)); // wrong target
        u.callData = bytes.concat(AgentAccount.executeAsSession.selector, bytes32(uint256(uint160(agent))));
        vm.prank(ep);
        assertEq(acct.validateUserOp(u, h, 0), ERC4337Utils.SIG_VALIDATION_FAILED); // truncated calldata
        // owner-signed op may do anything
        (v, r, s) = vm.sign(rootKey, h);
        u.callData = abi.encodeCall(AgentAccount.execute, (agent, 0, ""));
        u.signature = abi.encodePacked(r, s, v);
        vm.prank(ep);
        assertEq(acct.validateUserOp(u, h, 0), ERC4337Utils.SIG_VALIDATION_SUCCESS);
        // agent key posing as owner fails
        (v, r, s) = vm.sign(agentKey, h);
        u.signature = abi.encodePacked(r, s, v);
        vm.prank(ep);
        assertEq(acct.validateUserOp(u, h, 0), ERC4337Utils.SIG_VALIDATION_FAILED);
    }

    function _expectRejected(PackedUserOperation memory u, bytes32 h, bytes memory inner, uint256 value, address target)
        internal
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, h);
        u.signature = abi.encodePacked(bytes1(0x01), r, s, v);
        u.callData = abi.encodeCall(AgentAccount.executeAsSession, (agent, target, value, inner));
        vm.prank(ep);
        assertEq(acct.validateUserOp(u, h, 0), ERC4337Utils.SIG_VALIDATION_FAILED);
    }

    /// Daily cap is enforced at validation too: after spending 1000 today, a 600 approve is rejected pre-execution.
    function test_erc4337RejectsOverDaily() public {
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 1_000e6)));
        bytes32 h = keccak256("op2");
        PackedUserOperation memory u = _op("");
        _expectRejected(u, h, abi.encodeCall(IERC20.approve, (address(escrow), 600e6)), 0, address(usdg));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, h);
        u.signature = abi.encodePacked(bytes1(0x01), r, s, v);
        u.callData = abi.encodeCall(
            AgentAccount.executeAsSession,
            (agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 500e6)))
        );
        vm.prank(ep);
        assertTrue(acct.validateUserOp(u, h, 0) != ERC4337Utils.SIG_VALIDATION_FAILED);
    }

    // ── guard coverage (closes Gambit survivors) ──

    function _calls1(address target, bytes4 sel) internal pure returns (AgentAccount.Call[] memory c) {
        c = new AgentAccount.Call[](1);
        c[0] = AgentAccount.Call(target, sel);
    }

    function test_grantRejectsBadWindow() public {
        AgentAccount.Call[] memory c = _calls1(address(escrow), BilateralEscrow.refund.selector);
        AgentAccount.Limit[] memory l = new AgentAccount.Limit[](0);
        uint48 n = uint48(block.timestamp);
        vm.startPrank(root);
        vm.expectRevert(AgentAccount.BadWindow.selector);
        acct.grantSession(address(0), n, n + 1 days, POLICY, c, l);
        vm.expectRevert(AgentAccount.BadWindow.selector);
        acct.grantSession(root, n, n + 1 days, POLICY, c, l);
        vm.expectRevert(AgentAccount.BadWindow.selector);
        acct.grantSession(stranger, n + 1 days, n + 1 days, POLICY, c, l);
        vm.warp(n + 10);
        vm.expectRevert(AgentAccount.BadWindow.selector);
        acct.grantSession(stranger, 0, n + 5, POLICY, c, l);
        vm.stopPrank();
    }

    function test_regrantAndRevokeDropOldCalls() public {
        AgentAccount.Limit[] memory l = new AgentAccount.Limit[](0);
        uint48 n = uint48(block.timestamp);
        vm.prank(root);
        acct.grantSession(agent, n, n + 1 days, POLICY, _calls1(address(escrow), BilateralEscrow.cancel.selector), l);
        assertFalse(acct.isCallAllowed(agent, address(usdg), IERC20.approve.selector)); // first grant gone
        vm.prank(root);
        acct.revokeSession(agent);
        vm.prank(root);
        acct.grantSession(agent, n, n + 1 days, POLICY, _calls1(address(escrow), BilateralEscrow.refund.selector), l);
        assertFalse(acct.isCallAllowed(agent, address(escrow), BilateralEscrow.cancel.selector)); // pre-revoke grant gone
        assertTrue(acct.isCallAllowed(agent, address(escrow), BilateralEscrow.refund.selector));
        assertFalse(acct.isCallAllowed(agent, address(usdg), IERC20.approve.selector)); // setUp grant stays dead
    }

    function _signed(bytes1 prefix, uint256 key, bytes32 h) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, h);
        return abi.encodePacked(prefix, r, s, v);
    }

    function _validate(bytes memory cd, bytes memory sig, bytes32 h) internal returns (uint256) {
        PackedUserOperation memory u = _op(cd);
        u.signature = sig;
        vm.prank(ep);
        return acct.validateUserOp(u, h, 0);
    }

    function test_erc4337SessionGuards() public {
        bytes32 h = keccak256("g");
        bytes memory inner = abi.encodeCall(IERC20.approve, (address(escrow), 5e6));
        bytes memory cd = abi.encodeCall(AgentAccount.executeAsSession, (agent, address(usdg), 0, inner));
        uint256 F = ERC4337Utils.SIG_VALIDATION_FAILED;
        assertTrue(_validate(cd, _signed(0x01, agentKey, h), h) != F); // baseline ok
        assertEq(_validate(cd, _signed(0x02, agentKey, h), h), F); // wrong session prefix
        assertEq(_validate(cd, _signed(0x01, rootKey, h), h), F); // signer is not the named agent
        bytes memory other = abi.encodeWithSelector(bytes4(0xdeadbeef), agent, address(usdg), uint256(0), inner);
        assertEq(_validate(other, _signed(0x01, agentKey, h), h), F); // not executeAsSession
        // allowed non-token call validates; a non-granted non-token selector does not
        bytes memory refund = abi.encodeWithSelector(BilateralEscrow.refund.selector, bytes32(0));
        cd = abi.encodeCall(AgentAccount.executeAsSession, (agent, address(escrow), 0, refund));
        assertTrue(_validate(cd, _signed(0x01, agentKey, h), h) != F);
        bytes memory cancel = abi.encodeWithSelector(BilateralEscrow.cancel.selector, bytes32(0));
        cd = abi.encodeCall(AgentAccount.executeAsSession, (agent, address(escrow), 0, cancel));
        assertEq(_validate(cd, _signed(0x01, agentKey, h), h), F);
    }

    function test_erc4337MalformedInnerData() public {
        bytes32 h = keccak256("m");
        bytes memory sig = _signed(0x01, agentKey, h);
        bytes memory head = abi.encodePacked(
            AgentAccount.executeAsSession.selector,
            bytes32(uint256(uint160(agent))),
            bytes32(uint256(uint160(address(usdg)))),
            bytes32(0)
        );
        // offset past the end of calldata
        bytes memory cd = bytes.concat(head, bytes32(uint256(0x1000)), bytes32(uint256(4)), bytes32(0));
        assertEq(_validate(cd, sig, h), ERC4337Utils.SIG_VALIDATION_FAILED);
        // length word itself would run past the end (off <= len < off + 32)
        cd = bytes.concat(head, bytes32(uint256(0x90)), bytes32(0));
        assertEq(_validate(cd, sig, h), ERC4337Utils.SIG_VALIDATION_FAILED);
        // length one byte longer than what is left
        cd = bytes.concat(
            head, bytes32(uint256(0x80)), bytes32(uint256(69)), abi.encodeCall(IERC20.approve, (address(escrow), 1))
        );
        assertEq(_validate(cd, sig, h), ERC4337Utils.SIG_VALIDATION_FAILED);
        // length exactly what is left still decodes (bounds are inclusive)
        cd = bytes.concat(
            head, bytes32(uint256(0x80)), bytes32(uint256(68)), abi.encodeCall(IERC20.approve, (address(escrow), 1))
        );
        assertTrue(_validate(cd, sig, h) != ERC4337Utils.SIG_VALIDATION_FAILED);
    }

    function test_transferFromAndUngrantedToken() public {
        AgentAccount.Call[] memory c = new AgentAccount.Call[](3);
        c[0] = AgentAccount.Call(address(usdg), IERC20.transferFrom.selector);
        c[1] = AgentAccount.Call(address(nvda), IERC20.approve.selector);
        c[2] = AgentAccount.Call(address(escrow), BilateralEscrow.refund.selector);
        AgentAccount.Limit[] memory l = new AgentAccount.Limit[](1);
        l[0] = AgentAccount.Limit(address(usdg), 1_000e6, 1_500e6);
        vm.prank(root);
        acct.grantSession(agent, uint48(block.timestamp), uint48(block.timestamp + 1 days), POLICY, c, l);
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.RecipientNotGranted.selector, stranger));
        _agentCall(address(usdg), abi.encodeCall(IERC20.transferFrom, (address(acct), stranger, 1)));
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.OverPerCall.selector, 2_000e6, 1_000e6));
        _agentCall(address(usdg), abi.encodeCall(IERC20.transferFrom, (address(acct), address(escrow), 2_000e6)));
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.TokenNotGranted.selector, address(nvda)));
        _agentCall(address(nvda), abi.encodeCall(IERC20.approve, (address(escrow), 1)));
    }

    function test_dailyBucketMidEpoch() public {
        vm.warp(10 days + 100);
        _grant(1_000e6, 1_500e6);
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 1_000e6)));
        vm.warp(10 days + 3_700);
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.OverDaily.selector, 1_600e6, 1_500e6));
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 600e6)));
        (, uint256 left) = acct.remainingToday(agent, address(usdg));
        assertEq(left, 500e6);
        vm.warp(11 days + 1);
        _agentCall(address(usdg), abi.encodeCall(IERC20.approve, (address(escrow), 600e6)));
    }

    function test_ownerExecuteBubblesFailure() public {
        vm.prank(root);
        vm.expectRevert();
        acct.execute(address(usdg), 0, abi.encodeCall(IERC20.transfer, (stranger, type(uint256).max)));
        vm.prank(root);
        bytes memory ok = acct.execute(address(usdg), 0, abi.encodeCall(IERC20.transfer, (stranger, 1)));
        assertTrue(abi.decode(ok, (bool)));
    }
}
