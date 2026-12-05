// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {AgentAccount} from "../src/agents/AgentAccount.sol";
import {ICondition} from "../src/interfaces/ICondition.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {AgentProofGate} from "../src/proofs/zkpass/AgentProofGate.sol";
import {ExternalProofRegistry} from "../src/proofs/zkpass/ExternalProofRegistry.sol";
import {ZkPassProofCondition} from "../src/proofs/zkpass/ZkPassProofCondition.sol";
import {ZkPassProof, ZkPassVerifier} from "../src/proofs/zkpass/ZkPassVerifier.sol";
import {Base} from "./Settlement.t.sol";
import {IEntryPoint} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// zkPass integration (docs/ZKPASS_INTEGRATION.md): on-chain verification of TransGate results, proof-gated
/// settlement (ZkPassProofCondition) and proof-gated agent authority (AgentProofGate).
contract ZkPassTest is Base {
    // Official zkPass allocator (TransGate JS SDK EVMTaskAllocator) and a real result from zkPass-tutorial-examples.
    address constant ZKPASS_ALLOCATOR = 0x19a567b3b212a5b35bA0E3B600FbEd5c2eE9083d;

    ZkPassVerifier verifier;
    ExternalProofRegistry reg;
    ZkPassProofCondition cond;
    address alloc;
    uint256 allocKey;
    address validator;
    uint256 validatorKey;
    bytes32 constant SCHEMA = bytes32("blackout-proof-of-assets-v1");
    uint256 nonce;

    function setUp() public override {
        super.setUp();
        (alloc, allocKey) = makeAddrAndKey("zkpass-allocator");
        (validator, validatorKey) = makeAddrAndKey("zkpass-validator");
        verifier = new ZkPassVerifier(alloc);
        reg = new ExternalProofRegistry(verifier);
        cond = new ZkPassProofCondition(reg);
        vm.prank(owner);
        factory.setCondition(address(cond), true);
    }

    // ── helpers ──

    function _sign(uint256 key, bytes32 h) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(key, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h)));
        return abi.encodePacked(r, s, v);
    }

    function _proof(bytes32 schema, address recipient) internal returns (ZkPassProof memory p) {
        p.taskId = keccak256(abi.encode("task", ++nonce));
        p.schemaId = schema;
        p.uHash = keccak256(abi.encode("user", nonce));
        p.recipient = recipient;
        p.publicFieldsHash = keccak256("1");
        p.validator = validator;
        p.allocatorSignature = _sign(allocKey, keccak256(abi.encode(p.taskId, p.schemaId, p.validator)));
        p.validatorSignature =
            _sign(validatorKey, keccak256(abi.encode(p.taskId, p.schemaId, p.uHash, p.publicFieldsHash, p.recipient)));
    }

    // ── verifier ──

    /// The real zkPass result published in zkPass-tutorial-examples verifies against the real allocator.
    function test_realZkPassResultVerifies() public {
        ZkPassVerifier real = new ZkPassVerifier(ZKPASS_ALLOCATOR);
        ZkPassProof memory p = ZkPassProof({
            taskId: bytes32("b16f527b8891454abe684c6a5f06dfb2"),
            schemaId: bytes32("c7eab8b7d7e44b05b41b613fe548edf5"),
            uHash: 0xa3a5c8c3dd7dfe4abc91433fb9ad3de08344578713070983c905123b7ea91dda,
            recipient: 0xeCD12972E428a8256c9805b708E007882568d7D6,
            publicFieldsHash: 0xc89efdaa54c0f20c7adf612882df0950f5a951637e0307cdcb4c672f298b8bc6,
            validator: 0xb1C4C1E1Cdd5Cf69E27A3A08C8f51145c2E12C6a,
            allocatorSignature: hex"8e789c4c4805d256ec9d332e734888d83dee9126030bd00a52a0d3342c3cc40613f88f8d3145360e5464b908fd82e94814a2f0549a459ac26489e76e1a89bd261b",
            validatorSignature: hex"5e47b2237c7208317f36a10039a37f637f33564138458770f87cd1880a45a2580052763accdd97f33a090523fd9220ed31f6ebabbfd51b263635e16fb0a0399a1b"
        });
        assertTrue(real.verify(p));
        p.recipient = address(0xBEEF); // the validator signed the recipient: changing it breaks the proof
        assertFalse(real.verify(p));
    }

    function test_invalidSignaturesRejected() public {
        ZkPassProof memory p = _proof(SCHEMA, buyer);
        assertTrue(verifier.verify(p));
        ZkPassProof memory q = p;
        q.publicFieldsHash = keccak256("2"); // tampered predicate output
        assertFalse(verifier.verify(q));
        q = _proof(SCHEMA, buyer);
        q.allocatorSignature = _sign(validatorKey, keccak256(abi.encode(q.taskId, q.schemaId, q.validator)));
        assertFalse(verifier.verify(q)); // not signed by the allocator
        q = _proof(SCHEMA, buyer);
        q.validatorSignature = hex"00";
        assertFalse(verifier.verify(q)); // malformed
        q = _proof(SCHEMA, address(0));
        vm.expectRevert(ZkPassVerifier.NoRecipient.selector);
        verifier.verify(q);
    }

    // ── proof-gated settlement ──

    function _agreement(uint64 maxAge) internal view returns (AgreementEngine.Agreement memory a) {
        AgreementEngine.Condition[] memory c = new AgreementEngine.Condition[](1);
        c[0] = AgreementEngine.Condition(ICondition(address(cond)), abi.encode(SCHEMA, seller, maxAge));
        a = AgreementEngine.Agreement({
            payer: buyer,
            payee: seller,
            asset: address(usdg),
            amount: 50_000e6,
            deadline: uint64(block.timestamp + 7 days),
            salt: bytes32(uint256(1)),
            conditions: c
        });
    }

    function _create(AgreementEngine.Agreement memory a) internal returns (bytes32 id) {
        vm.startPrank(buyer);
        usdg.approve(address(engine), a.amount);
        id = engine.create(a);
        vm.stopPrank();
    }

    function test_settlement_validProofUnlocks() public {
        AgreementEngine.Agreement memory a = _agreement(1 hours);
        bytes32 id = _create(a);
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(id, a); // no proof: refused
        reg.registerZkPass(_proof(SCHEMA, seller), id, address(0));
        engine.finalize(id, a);
        assertEq(uint8(registry.statusOf(id)), uint8(Status.Settled));
        assertEq(usdg.balanceOf(seller), 50_000e6);
    }

    function test_settlement_wrongSubjectSchemaDealAndStaleRejected() public {
        AgreementEngine.Agreement memory a = _agreement(1 hours);
        bytes32 id = _create(a);
        reg.registerZkPass(_proof(SCHEMA, stranger), id, address(0)); // proof of another wallet
        reg.registerZkPass(_proof(bytes32("other-schema"), seller), id, address(0)); // wrong schema
        reg.registerZkPass(_proof(SCHEMA, seller), keccak256("another deal"), address(0)); // another deal
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(id, a);

        a.salt = bytes32(uint256(2));
        bytes32 id2 = _create(a);
        reg.registerZkPass(_proof(SCHEMA, seller), id2, address(0));
        vm.warp(block.timestamp + 1 hours + 1); // stale
        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(id2, a);
    }

    function test_replayAndDoubleBindingRejected() public {
        ZkPassProof memory p = _proof(SCHEMA, seller);
        reg.registerZkPass(p, keccak256("deal 1"), address(0));
        vm.expectRevert(ExternalProofRegistry.ProofReplayed.selector);
        reg.registerZkPass(p, keccak256("deal 2"), address(0));
        vm.expectRevert(ExternalProofRegistry.BindingTaken.selector);
        reg.registerZkPass(_proof(SCHEMA, seller), keccak256("deal 1"), address(0));
        ZkPassProof memory bad = _proof(SCHEMA, seller);
        bad.uHash = bytes32(0);
        vm.expectRevert(ExternalProofRegistry.InvalidProof.selector);
        reg.registerZkPass(bad, keccak256("deal 3"), address(0));
    }

    // ── proof-gated agent authority ──

    function _gated() internal returns (AgentProofGate gate, AgentAccount acct, address principal) {
        principal = makeAddr("principal");
        gate = new AgentProofGate(reg, principal, SCHEMA);
        acct = new AgentAccount(IEntryPoint(makeAddr("entryPoint")), address(gate));
        vm.prank(principal);
        gate.setAccount(acct);
        usdg.mint(address(acct), 10_000e6);
    }

    function _grant(AgentProofGate gate, address principal, ZkPassProof memory p, address agent) internal {
        AgentAccount.Call[] memory calls = new AgentAccount.Call[](2);
        calls[0] = AgentAccount.Call(address(usdg), IERC20.approve.selector);
        calls[1] = AgentAccount.Call(address(escrow), escrow.refund.selector); // grants escrow as approve spender
        AgentAccount.Limit[] memory limits = new AgentAccount.Limit[](1);
        limits[0] = AgentAccount.Limit(address(usdg), 2_500e6, 10_000e6);
        vm.prank(principal);
        gate.grantSessionWithProof(
            p, agent, uint48(block.timestamp), uint48(block.timestamp + 1 days), keccak256("p"), calls, limits
        );
    }

    function test_agent_noProofNoAuthority() public {
        (AgentProofGate gate, AgentAccount acct, address principal) = _gated();
        address agent = makeAddr("agent");
        // owner path is closed to the principal directly: only the gate owns the account
        AgentAccount.Call[] memory calls;
        AgentAccount.Limit[] memory limits;
        vm.prank(principal);
        vm.expectRevert(AgentAccount.NotOwner.selector);
        acct.grantSession(agent, 0, uint48(block.timestamp + 1 days), 0, calls, limits);
        // proof for another wallet, wrong schema, invalid signature: refused
        ZkPassProof memory p = _proof(SCHEMA, stranger);
        vm.expectRevert(AgentProofGate.WrongSubject.selector);
        _grant(gate, principal, p, agent);
        p = _proof(bytes32("other-schema"), principal);
        vm.expectRevert(AgentProofGate.WrongSchema.selector);
        _grant(gate, principal, p, agent);
        p = _proof(SCHEMA, principal);
        p.publicFieldsHash = keccak256("2");
        vm.expectRevert(ExternalProofRegistry.InvalidProof.selector);
        _grant(gate, principal, p, agent);
        // still no session
        vm.prank(agent);
        vm.expectRevert(AgentAccount.SessionInactive.selector);
        acct.executeAsSession(agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 1)));
    }

    function test_agent_validProofGrantsSessionPolicyStillEnforced() public {
        (AgentProofGate gate, AgentAccount acct, address principal) = _gated();
        address agent = makeAddr("agent");
        ZkPassProof memory p = _proof(SCHEMA, principal);
        _grant(gate, principal, p, agent);
        vm.startPrank(agent);
        acct.executeAsSession(agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 2_000e6)));
        vm.expectRevert(abi.encodeWithSelector(AgentAccount.OverPerCall.selector, 3_000e6, 2_500e6));
        acct.executeAsSession(agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 3_000e6)));
        vm.stopPrank();
        // the same proof cannot unlock a second session (consumed + task replay)
        vm.expectRevert(ExternalProofRegistry.ProofReplayed.selector);
        _grant(gate, principal, p, makeAddr("agent2"));
        // revocation needs no proof
        vm.prank(principal);
        gate.revokeSession(agent);
        vm.prank(agent);
        vm.expectRevert(AgentAccount.SessionInactive.selector);
        acct.executeAsSession(agent, address(usdg), 0, abi.encodeCall(IERC20.approve, (address(escrow), 1)));
    }
}
