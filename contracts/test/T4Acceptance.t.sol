// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {ProofCondition} from "../src/proofs/ProofCondition.sol";
import {ProofRegistry} from "../src/proofs/ProofRegistry.sol";
import {FlagVerifier} from "./ProofRegistry.t.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Test} from "forge-std/Test.sol";

/// T4 acceptance (design notes §10): a proof-gated settlement must be impossible to finalize with an invalid
/// proof, an expired proof, a wrong settlement binding, a wrong policy, or a replayed proof. Each case also checks
/// that funds stay escrowed and the status stays Funded. Real-proof versions live in ProofCircuits.t.sol
/// (tampered statements, spent-note replay, credential expiry).
contract T4AcceptanceTest is Test {
    bytes32 constant T = keccak256("blackout.proof.mock.v1");
    bytes32 constant T_OTHER = keccak256("blackout.proof.other.v1");

    SettlementFactory factory;
    AgreementEngine engine;
    ProofRegistry reg;
    ProofCondition cond;
    FlagVerifier flag;
    MockToken usdg;
    address owner = makeAddr("safe");
    address payer = makeAddr("payer");
    address payee = makeAddr("payee");
    address prover = makeAddr("prover");

    function setUp() public {
        factory = new SettlementFactory(owner);
        engine = new AgreementEngine(factory);
        reg = new ProofRegistry(owner);
        cond = new ProofCondition(reg);
        flag = new FlagVerifier();
        usdg = new MockToken("Test USDG", "USDG", 6);
        vm.startPrank(owner);
        factory.setModule(address(engine), true);
        factory.setAsset(address(usdg), true);
        factory.setCondition(address(cond), true);
        reg.registerProofType(T, flag);
        reg.registerProofType(T_OTHER, flag);
        vm.stopPrank();
        usdg.mint(payer, 1000e6);
        vm.prank(payer);
        usdg.approve(address(engine), type(uint256).max);
    }

    function _pi(uint256 seed) internal pure returns (bytes32[] memory pi) {
        pi = new bytes32[](2);
        pi[0] = bytes32(seed);
        pi[1] = keccak256(abi.encode(seed));
    }

    function _agreement(bytes32 t, bytes32[] memory pi, bytes32 salt)
        internal
        view
        returns (AgreementEngine.Agreement memory a)
    {
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(cond, abi.encode(t, keccak256(abi.encodePacked(pi))));
        a = AgreementEngine.Agreement({
            payer: payer,
            payee: payee,
            asset: address(usdg),
            amount: 500e6,
            deadline: uint64(block.timestamp + 7 days),
            salt: salt,
            conditions: cs
        });
    }

    function _create(AgreementEngine.Agreement memory a) internal returns (bytes32 sid) {
        vm.prank(payer);
        sid = engine.create(a);
    }

    function _submit(bytes32 t, bytes32[] memory pi, uint64 exp) internal returns (bytes32) {
        vm.prank(prover);
        return reg.submit(t, hex"01", pi, bytes32("subject"), exp);
    }

    function _assertBlocked(bytes32 sid, AgreementEngine.Agreement memory a) internal {
        uint256 paid = usdg.balanceOf(payee);
        uint256 held = usdg.balanceOf(address(engine));
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(sid, a);
        assertEq(usdg.balanceOf(payee), paid);
        assertEq(usdg.balanceOf(address(engine)), held);
        assertGe(held, 500e6);
        assertEq(uint8(factory.registry().statusOf(sid)), uint8(Status.Funded));
    }

    function test_invalidProofCannotFinalize() public {
        bytes32[] memory pi = _pi(1);
        AgreementEngine.Agreement memory a = _agreement(T, pi, bytes32(0));
        bytes32 sid = _create(a);
        flag.set(1); // verifier says false
        vm.prank(prover);
        vm.expectRevert(ProofRegistry.InvalidProof.selector);
        reg.submit(T, hex"01", pi, bytes32("subject"), 0);
        flag.set(2); // verifier reverts (malformed proof)
        vm.prank(prover);
        vm.expectRevert(ProofRegistry.InvalidProof.selector);
        reg.submit(T, hex"01", pi, bytes32("subject"), 0);
        _assertBlocked(sid, a);
    }

    function test_expiredProofCannotFinalize() public {
        bytes32[] memory pi = _pi(2);
        AgreementEngine.Agreement memory a = _agreement(T, pi, bytes32(0));
        bytes32 sid = _create(a);
        _submit(T, pi, uint64(block.timestamp + 1 hours));
        vm.warp(block.timestamp + 1 hours);
        _assertBlocked(sid, a);
    }

    function test_wrongBindingCannotFinalize() public {
        bytes32[] memory pi = _pi(3);
        AgreementEngine.Agreement memory a = _agreement(T, pi, bytes32(0));
        bytes32 sid = _create(a);
        _submit(T, _pi(4), 0); // valid proof of a different statement
        _assertBlocked(sid, a);

        // Pointing finalize at terms bound to the other statement is a terms mismatch, not a bypass.
        AgreementEngine.Agreement memory swapped = _agreement(T, _pi(4), bytes32(0));
        vm.expectRevert(AgreementEngine.TermsMismatch.selector);
        engine.finalize(sid, swapped);
    }

    function test_wrongPolicyCannotFinalize() public {
        bytes32[] memory pi = _pi(5);
        AgreementEngine.Agreement memory a = _agreement(T, pi, bytes32(0));
        bytes32 sid = _create(a);
        _submit(T_OTHER, pi, 0); // same statement, proven under another proof type
        _assertBlocked(sid, a);

        // The right type, but its policy is switched off by governance: the record stops counting.
        _submit(T, pi, 0);
        vm.prank(owner);
        reg.setProofTypeActive(T, false);
        _assertBlocked(sid, a);
    }

    function test_replayedProofCannotFinalize() public {
        bytes32[] memory pi = _pi(6);
        AgreementEngine.Agreement memory a = _agreement(T, pi, bytes32(0));
        bytes32 sid = _create(a);
        bytes32 id = _submit(T, pi, 0);

        vm.prank(prover);
        vm.expectRevert(ProofRegistry.AlreadyRecorded.selector);
        reg.submit(T, hex"01", pi, bytes32("subject"), 0);

        engine.finalize(sid, a);
        assertEq(usdg.balanceOf(payee), 500e6);
        vm.expectRevert(AgreementEngine.Closed.selector); // the same settlement cannot pay twice
        engine.finalize(sid, a);

        // A revoked proof no longer gates anything.
        AgreementEngine.Agreement memory b = _agreement(T, pi, bytes32(uint256(1)));
        bytes32 sid2 = _create(b);
        vm.prank(prover);
        reg.revoke(id);
        _assertBlocked(sid2, b);
    }
}
