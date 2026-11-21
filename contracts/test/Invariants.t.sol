// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BilateralEscrow} from "../src/BilateralEscrow.sol";
import {AgentAccount} from "../src/agents/AgentAccount.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {Base} from "./Settlement.t.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {IEntryPoint} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";

/// @dev Random create / fund / cancel / refund / time-warp sequences against the escrow.
contract EscrowHandler is Test {
    BilateralEscrow immutable escrow;
    address immutable buyer;
    address immutable seller;
    address immutable payToken;
    address immutable deliverToken;

    BilateralEscrow.Terms[] internal _deals;
    bytes32[] public ids;
    uint256 salt;
    mapping(bytes4 => uint256) public calls;

    constructor(BilateralEscrow e, address b, address s, address pay, address deliver) {
        (escrow, buyer, seller, payToken, deliverToken) = (e, b, s, pay, deliver);
    }

    function dealCount() external view returns (uint256) {
        return ids.length;
    }

    function terms(uint256 i) external view returns (BilateralEscrow.Terms memory) {
        return _deals[i];
    }

    function create(uint96 pay, uint96 deliver, uint32 ttl, bool byBuyer, bool andFund) external {
        BilateralEscrow.Terms memory t = BilateralEscrow.Terms({
            buyer: buyer,
            seller: seller,
            payToken: payToken,
            payAmount: bound(pay, 1, 10_000e6),
            deliverToken: deliverToken,
            deliverAmount: bound(deliver, 1, 10e18),
            deadline: uint64(block.timestamp + bound(ttl, 1 minutes, 3 days)),
            salt: bytes32(++salt)
        });
        address who = byBuyer ? buyer : seller;
        bytes32 id;
        vm.prank(who);
        if (andFund) {
            try escrow.createAndFund(t) returns (bytes32 x) {
                id = x;
            } catch {
                return;
            }
        } else {
            try escrow.create(t) returns (bytes32 x) {
                id = x;
            } catch {
                return;
            }
        }
        _deals.push(t);
        ids.push(id);
        calls[this.create.selector]++;
    }

    function fund(uint256 i, bool byBuyer) external {
        if (ids.length == 0) return;
        i = bound(i, 0, ids.length - 1);
        vm.prank(byBuyer ? buyer : seller);
        try escrow.fund(ids[i], _deals[i]) {
            calls[this.fund.selector]++;
        } catch {}
    }

    function cancel(uint256 i, bool byBuyer) external {
        if (ids.length == 0) return;
        i = bound(i, 0, ids.length - 1);
        vm.prank(byBuyer ? buyer : seller);
        try escrow.cancel(ids[i], _deals[i]) {
            calls[this.cancel.selector]++;
        } catch {}
    }

    function refund(uint256 i) external {
        if (ids.length == 0) return;
        i = bound(i, 0, ids.length - 1);
        try escrow.refund(ids[i], _deals[i]) {
            calls[this.refund.selector]++;
        } catch {}
    }

    function warp(uint32 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 2 days));
    }
}

/// Escrow solvency: the contract holds exactly the deposits of open deals, tokens are conserved, closed is final.
contract EscrowInvariants is Base {
    EscrowHandler h;
    uint256 usdgSupply;
    uint256 nvdaSupply;

    function setUp() public override {
        super.setUp();
        h = new EscrowHandler(escrow, buyer, seller, address(usdg), address(nvda));
        targetContract(address(h));
        bytes4[] memory sels = new bytes4[](5);
        sels[0] = h.create.selector;
        sels[1] = h.fund.selector;
        sels[2] = h.cancel.selector;
        sels[3] = h.refund.selector;
        sels[4] = h.warp.selector;
        targetSelector(FuzzSelector(address(h), sels));
        usdgSupply = usdg.balanceOf(buyer) + usdg.balanceOf(seller);
        nvdaSupply = nvda.balanceOf(buyer) + nvda.balanceOf(seller);
    }

    function invariant_escrowHoldsExactlyOpenDeposits() public view {
        uint256 pay;
        uint256 deliver;
        for (uint256 i; i < h.dealCount(); ++i) {
            (, bool bf, bool sf, bool closed) = escrow.deals(h.ids(i));
            if (closed) continue;
            BilateralEscrow.Terms memory t = h.terms(i);
            if (bf) pay += t.payAmount;
            if (sf) deliver += t.deliverAmount;
        }
        // + pull-payment credits for parties whose push transfer failed (BO-03)
        pay += escrow.owed(address(usdg), buyer) + escrow.owed(address(usdg), seller);
        deliver += escrow.owed(address(nvda), buyer) + escrow.owed(address(nvda), seller);
        assertEq(usdg.balanceOf(address(escrow)), pay, "usdg held != open buyer deposits + owed");
        assertEq(nvda.balanceOf(address(escrow)), deliver, "nvda held != open seller deposits + owed");
    }

    function invariant_tokensConserved() public view {
        assertEq(usdg.balanceOf(buyer) + usdg.balanceOf(seller) + usdg.balanceOf(address(escrow)), usdgSupply);
        assertEq(nvda.balanceOf(buyer) + nvda.balanceOf(seller) + nvda.balanceOf(address(escrow)), nvdaSupply);
    }

    /// closed in the escrow <=> terminal in the registry; only Settled counts as final for chained conditions.
    function invariant_closedMatchesRegistry() public view {
        for (uint256 i; i < h.dealCount(); ++i) {
            bytes32 id = h.ids(i);
            (,,, bool closed) = escrow.deals(id);
            Status st = registry.statusOf(id);
            bool terminal = st == Status.Settled || st == Status.Refunded || st == Status.Cancelled;
            assertEq(closed, terminal, "escrow closed flag and registry status disagree");
            assertEq(registry.isFinal(id), st == Status.Settled);
        }
    }

    /// Non-vacuity: every run must actually open deals and move some of them (try/catch hides reverts).
    function afterInvariant() public view {
        assertGt(h.calls(h.create.selector), 0, "no deal created");
        assertGt(h.calls(h.fund.selector) + h.calls(h.cancel.selector) + h.calls(h.refund.selector), 0, "no deal moved");
    }
}

/// @dev Random agent spends, foreign spenders, raw transfers and day changes against one AgentAccount session.
contract AgentHandler is Test {
    AgentAccount immutable acct;
    address immutable agent;
    address immutable token;
    address immutable spender;
    address immutable stranger;
    uint128 public immutable perCall;
    uint128 public immutable daily;

    mapping(uint256 => uint256) public spentOnDay;
    uint256 public overCap; // successful moves that broke a cap or went to a non-granted recipient
    uint256 public ok;
    uint256 public inPolicy; // approves the policy must allow (granted spender, within per-call and daily caps)
    uint256 public falseRejects; // in-policy approves that reverted anyway

    constructor(AgentAccount a, address ag, address tk, address sp, address st, uint128 pc, uint128 d) {
        (acct, agent, token, spender, stranger, perCall, daily) = (a, ag, tk, sp, st, pc, d);
    }

    function approve(uint128 amount, bool foreign) external {
        amount = uint128(bound(amount, 0, 2 * uint256(daily)));
        address to = foreign ? stranger : spender;
        uint256 day = block.timestamp / 1 days;
        bool allowed = !foreign && amount <= perCall && spentOnDay[day] + amount <= daily;
        if (allowed) inPolicy++;
        vm.prank(agent);
        try acct.executeAsSession(agent, token, 0, abi.encodeCall(IERC20.approve, (to, amount))) {
            ok++;
            spentOnDay[day] += amount;
            if (foreign || amount > perCall || spentOnDay[day] > daily) overCap++;
        } catch {
            if (allowed) falseRejects++;
        }
    }

    function transfer(uint128 amount) external {
        vm.prank(agent);
        try acct.executeAsSession(agent, token, 0, abi.encodeCall(IERC20.transfer, (stranger, amount))) {
            overCap++; // transfer is never granted
        } catch {}
    }

    function sendValue(uint96 v) external {
        vm.prank(agent);
        try acct.executeAsSession(agent, token, bound(v, 1, 1 ether), abi.encodeCall(IERC20.approve, (spender, 1))) {
            overCap++;
        } catch {}
    }

    function warp(uint32 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 12 hours));
    }
}

/// Session caps hold under any sequence: per-call, per-UTC-day, recipient allow-list, no transfers, no native value.
contract AgentInvariants is Base {
    AgentAccount acct;
    AgentHandler h;
    address agent = makeAddr("agent");

    function setUp() public override {
        super.setUp();
        address root = makeAddr("root");
        acct = new AgentAccount(IEntryPoint(makeAddr("entryPoint")), root);
        usdg.mint(address(acct), 100_000e6);
        vm.deal(address(acct), 10 ether);
        AgentAccount.Call[] memory cs = new AgentAccount.Call[](2);
        cs[0] = AgentAccount.Call(address(usdg), IERC20.approve.selector);
        cs[1] = AgentAccount.Call(address(escrow), BilateralEscrow.createAndFund.selector); // grants escrow as spender
        AgentAccount.Limit[] memory ls = new AgentAccount.Limit[](1);
        ls[0] = AgentAccount.Limit(address(usdg), 1_000e6, 1_500e6);
        vm.prank(root);
        acct.grantSession(agent, uint48(block.timestamp), uint48(block.timestamp + 365 days), bytes32(0), cs, ls);

        h = new AgentHandler(acct, agent, address(usdg), address(escrow), stranger, 1_000e6, 1_500e6);
        targetContract(address(h));
    }

    function invariant_capsNeverExceeded() public view {
        assertEq(h.overCap(), 0, "a session move broke policy");
    }

    function invariant_noForeignAllowanceOrValueLeak() public view {
        assertEq(usdg.allowance(address(acct), stranger), 0);
        assertEq(usdg.balanceOf(address(acct)), 100_000e6); // approvals only; nothing ever leaves
        assertEq(address(acct).balance, 10 ether);
    }

    /// Non-vacuity: every in-policy approve must succeed, so the cap invariant is not met by rejecting everything.
    /// (A per-run "ok > 0" is flaky: only ~1/6 of random approves are in policy, so short runs can have none.)
    function afterInvariant() public view {
        assertEq(h.falseRejects(), 0, "in-policy session approve rejected");
        assertEq(h.ok() >= h.inPolicy(), true, "fewer successes than in-policy attempts");
    }

    function invariant_remainingWithinCap() public view {
        (uint256 pc, uint256 d) = acct.remainingToday(agent, address(usdg));
        assertLe(pc, 1_000e6);
        assertLe(d, 1_500e6);
    }
}
