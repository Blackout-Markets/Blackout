// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "../src/SettlementFactory.sol";
import {AdminGate} from "../src/governance/AdminGate.sol";
import {ProofRegistry} from "../src/proofs/ProofRegistry.sol";
import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {HonkVerifier, IVerifier} from "../src/shielded/TransactVerifier.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Test} from "forge-std/Test.sol";

contract AdminGateTest is Test {
    uint256 constant DELAY = 2 days;
    address safe = makeAddr("safe");
    address attacker = makeAddr("attacker");
    TimelockController tl;
    AdminGate gate;
    SettlementFactory factory;
    ShieldedVault vault;
    ProofRegistry proofs;
    MockToken usd;
    address module = makeAddr("module");
    bytes32 constant PT = keccak256("transact");

    function setUp() public {
        address[] memory s = new address[](1);
        s[0] = safe;
        tl = new TimelockController(DELAY, s, s, address(0)); // no admin: delay changes go through itself
        factory = new SettlementFactory(address(this));
        HonkVerifier v = new HonkVerifier();
        vault = new ShieldedVault(v, address(this));
        proofs = new ProofRegistry(address(this));
        usd = new MockToken("USD", "USD", 6);
        factory.setModule(module, true);
        vault.setDepositCap(address(usd), 1_000e6);
        proofs.registerProofType(PT, IVerifier(address(v)));

        gate = new AdminGate(address(tl), safe, factory, vault, proofs);
        factory.transferOwnership(address(gate));
        vault.transferOwnership(address(gate));
        proofs.transferOwnership(address(gate));
        gate.accept(factory);
        gate.accept(vault);
        gate.accept(proofs);
    }

    function _viaTimelock(address target, bytes memory data) internal {
        bytes memory call = abi.encodeCall(AdminGate.execute, (target, data));
        vm.prank(safe);
        tl.schedule(address(gate), 0, call, 0, 0, DELAY);
        vm.prank(safe);
        vm.expectRevert(); // not ready before the delay
        tl.execute(address(gate), 0, call, 0, 0);
        vm.warp(block.timestamp + DELAY);
        vm.prank(safe);
        tl.execute(address(gate), 0, call, 0, 0);
    }

    function test_constructorRejectsZero() public {
        vm.expectRevert(AdminGate.ZeroAddress.selector);
        new AdminGate(address(0), safe, factory, vault, proofs);
        vm.expectRevert(AdminGate.ZeroAddress.selector);
        new AdminGate(address(tl), address(0), factory, vault, proofs);
    }

    function test_guardianDelistsCondition() public {
        address c = makeAddr("cond");
        _viaTimelock(address(factory), abi.encodeCall(SettlementFactory.setCondition, (c, true)));
        assertTrue(factory.isCondition(c));
        vm.prank(safe);
        gate.delistCondition(c);
        assertFalse(factory.isCondition(c));
    }

    function test_gateOwnsEverything() public view {
        assertEq(factory.owner(), address(gate));
        assertEq(vault.owner(), address(gate));
        assertEq(proofs.owner(), address(gate));
    }

    function test_guardianTightensInstantly() public {
        vm.startPrank(safe);
        gate.delistModule(module);
        gate.lowerDepositCap(address(usd), 0);
        gate.disableProofType(PT);
        vm.stopPrank();
        assertFalse(factory.isModule(module));
        assertEq(vault.depositCap(address(usd)), 0);
        (, bool active) = proofs.proofTypes(PT);
        assertFalse(active);
    }

    function test_guardianCannotLoosen() public {
        vm.startPrank(safe);
        vm.expectRevert(AdminGate.NotTightening.selector);
        gate.lowerDepositCap(address(usd), 1_000e6); // equal is not lower
        vm.expectRevert(AdminGate.NotTightening.selector);
        gate.lowerDepositCap(address(usd), 5_000e6);
        vm.expectRevert(AdminGate.NotTimelock.selector);
        gate.execute(address(vault), abi.encodeCall(ShieldedVault.setDepositCap, (address(usd), 5_000e6)));
        vm.stopPrank();
    }

    function test_strangersCannotTouch() public {
        vm.startPrank(attacker);
        vm.expectRevert(AdminGate.NotGuardian.selector);
        gate.delistModule(module);
        vm.expectRevert(AdminGate.NotTimelock.selector);
        gate.execute(address(factory), abi.encodeCall(SettlementFactory.setModule, (attacker, true)));
        vm.expectRevert(); // timelock: attacker lacks PROPOSER_ROLE
        tl.schedule(address(gate), 0, "", 0, 0, DELAY);
        vm.stopPrank();
    }

    function test_loosenOnlyAfterDelay() public {
        _viaTimelock(address(vault), abi.encodeCall(ShieldedVault.setDepositCap, (address(usd), 5_000e6)));
        assertEq(vault.depositCap(address(usd)), 5_000e6);
        _viaTimelock(address(factory), abi.encodeCall(SettlementFactory.setAsset, (address(usd), true)));
        assertTrue(factory.isAsset(address(usd)));
    }

    function test_ownershipMoveIsDelayed() public {
        address next = makeAddr("nextGate");
        _viaTimelock(address(factory), abi.encodeWithSignature("transferOwnership(address)", next));
        assertEq(factory.pendingOwner(), next);
        assertEq(factory.owner(), address(gate)); // still the gate until next accepts
    }

    function test_failedInnerCallBubbles() public {
        bytes memory call = abi.encodeCall(
            AdminGate.execute, (address(proofs), abi.encodeCall(ProofRegistry.setProofTypeActive, (bytes32(0), true)))
        );
        vm.prank(safe);
        tl.schedule(address(gate), 0, call, 0, 0, DELAY);
        vm.warp(block.timestamp + DELAY);
        vm.prank(safe);
        vm.expectRevert(); // UnknownType inside CallFailed
        tl.execute(address(gate), 0, call, 0, 0);
    }
}
