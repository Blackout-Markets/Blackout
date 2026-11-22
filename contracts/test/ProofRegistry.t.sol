// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AgreementEngine} from "../src/AgreementEngine.sol";
import {SettlementFactory} from "../src/SettlementFactory.sol";
import {Status} from "../src/interfaces/ISettlementRegistry.sol";
import {ProofCondition} from "../src/proofs/ProofCondition.sol";
import {ProofRegistry} from "../src/proofs/ProofRegistry.sol";
import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {HonkVerifier, IVerifier} from "../src/shielded/TransactVerifier.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Test} from "forge-std/Test.sol";

contract FlagVerifier is IVerifier {
    uint8 public mode; // 0 accept, 1 reject, 2 revert

    function set(uint8 m) external {
        mode = m;
    }

    function verify(bytes calldata, bytes32[] calldata) external view returns (bool) {
        if (mode == 2) revert("bad proof");
        return mode == 0;
    }
}

contract CapVerifier is IVerifier {
    function verify(bytes calldata, bytes32[] calldata) external pure returns (bool) {
        return true;
    }

    function expiryOf(bytes32[] calldata pi) external pure returns (uint64) {
        return uint64(uint256(pi[0]));
    }
}

contract ProofRegistryTest is Test {
    using stdJson for string;

    bytes32 constant T_TRANSACT = keccak256("blackout.proof.shielded-transact.v1");
    bytes32 constant T_MOCK = keccak256("blackout.proof.mock.v1");

    ProofRegistry reg;
    ProofCondition cond;
    FlagVerifier flag;
    address owner = makeAddr("safe");
    address prover = makeAddr("prover");

    function setUp() public {
        reg = new ProofRegistry(owner);
        cond = new ProofCondition(reg);
        flag = new FlagVerifier();
        vm.prank(owner);
        reg.registerProofType(T_MOCK, flag);
    }

    function _inputs(uint256 seed) internal pure returns (bytes32[] memory pi) {
        pi = new bytes32[](2);
        pi[0] = bytes32(seed);
        pi[1] = keccak256(abi.encode(seed));
    }

    function _submit(bytes32[] memory pi, uint64 exp) internal returns (bytes32) {
        vm.prank(prover);
        return reg.submit(T_MOCK, hex"01", pi, bytes32("subject"), exp);
    }

    function _params(bytes32 t, bytes32[] memory pi) internal pure returns (bytes memory) {
        return abi.encode(t, keccak256(abi.encodePacked(pi)));
    }

    // ---------- real UltraHonk proof (M3 transact circuit) ----------

    /// Rebuilds the public inputs of fixture tx 0 (a deposit into an empty vault) and records the real proof.
    function test_realTransactProofRecorded() public {
        string memory json = vm.readFile("test/fixtures/shielded.json");
        HonkVerifier honk = new HonkVerifier();
        deployCodeTo("MockToken.sol:MockToken", abi.encode("Test USD", "tUSD", uint8(6)), json.readAddress(".token"));
        deployCodeTo("ShieldedVault.sol:ShieldedVault", abi.encode(honk, owner), json.readAddress(".vault"));
        ShieldedVault vault = ShieldedVault(json.readAddress(".vault"));

        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(json.readBytes(".txs[0].calldata"));
        bytes32[] memory pi = new bytes32[](8);
        pi[0] = p.root;
        pi[1] = bytes32(uint256(e.extAmount));
        pi[2] = bytes32(uint256(uint160(e.token)));
        pi[3] = vault.extDataHash(e);
        pi[4] = p.nullifiers[0];
        pi[5] = p.nullifiers[1];
        pi[6] = p.commitments[0];
        pi[7] = p.commitments[1];

        vm.prank(owner);
        reg.registerProofType(T_TRANSACT, honk);
        vm.prank(prover);
        bytes32 id = reg.submit(T_TRANSACT, p.proof, pi, p.commitments[0], 0);
        assertTrue(reg.isValid(id));
        assertTrue(cond.isMet(bytes32(0), _params(T_TRANSACT, pi)));
        assertEq(reg.getRecord(id).verifier, address(honk));

        // one flipped public input: real verifier rejects
        pi[4] = bytes32(uint256(e.extAmount) + 1);
        vm.prank(prover);
        vm.expectRevert(ProofRegistry.InvalidProof.selector);
        reg.submit(T_TRANSACT, p.proof, pi, bytes32(0), 0);
    }

    function decode(bytes calldata data)
        external
        pure
        returns (ShieldedVault.Proof memory, ShieldedVault.ExtData memory)
    {
        return abi.decode(data[4:], (ShieldedVault.Proof, ShieldedVault.ExtData));
    }

    // ---------- registry rules ----------

    function test_recordAndCondition() public {
        bytes32[] memory pi = _inputs(1);
        bytes32 id = _submit(pi, 0);
        assertEq(id, reg.proofIdOf(T_MOCK, keccak256(abi.encodePacked(pi))));
        assertTrue(reg.isValid(id));
        assertTrue(cond.isMet(bytes32(0), _params(T_MOCK, pi)));
        assertFalse(cond.isMet(bytes32(0), _params(T_MOCK, _inputs(2))), "other statement");
        assertFalse(cond.isMet(bytes32(0), _params(T_TRANSACT, pi)), "same signals, other type");
    }

    function test_rejectedAndRevertingProofs() public {
        flag.set(1);
        vm.expectRevert(ProofRegistry.InvalidProof.selector);
        _submit(_inputs(1), 0);
        flag.set(2);
        vm.expectRevert(ProofRegistry.InvalidProof.selector);
        _submit(_inputs(1), 0);
    }

    function test_duplicateRejected() public {
        _submit(_inputs(1), 0);
        vm.expectRevert(ProofRegistry.AlreadyRecorded.selector);
        _submit(_inputs(1), 0);
    }

    /// BO-01: a squatter that front-runs the submission and then revokes it, or gives it a 1 s expiry, must not
    /// block the statement: the honest prover resubmits and the agreement's condition holds again.
    function test_squattedRecordCanBeReplaced() public {
        bytes32[] memory pi = _inputs(7);
        address squatter = makeAddr("squatter");
        vm.prank(squatter);
        bytes32 id = reg.submit(T_MOCK, hex"01", pi, bytes32("junk"), 0);
        vm.prank(squatter);
        reg.revoke(id);
        assertFalse(cond.isMet(bytes32(0), _params(T_MOCK, pi)));
        assertEq(_submit(pi, 0), id);
        assertTrue(cond.isMet(bytes32(0), _params(T_MOCK, pi)));
        assertEq(reg.getRecord(id).submitter, prover);
        assertEq(reg.getRecord(id).subjectCommitment, bytes32("subject"));

        bytes32[] memory pj = _inputs(8);
        vm.prank(squatter);
        reg.submit(T_MOCK, hex"01", pj, 0, uint64(block.timestamp + 1));
        vm.warp(block.timestamp + 1);
        assertFalse(cond.isMet(bytes32(0), _params(T_MOCK, pj)));
        _submit(pj, 0);
        assertTrue(cond.isMet(bytes32(0), _params(T_MOCK, pj)));
    }

    function test_unknownTypeRejected() public {
        vm.expectRevert(ProofRegistry.UnknownType.selector);
        reg.submit(T_TRANSACT, hex"", _inputs(1), 0, 0);
    }

    function test_expiry() public {
        vm.expectRevert(ProofRegistry.InvalidExpiry.selector);
        _submit(_inputs(1), uint64(block.timestamp));
        bytes32 id = _submit(_inputs(1), uint64(block.timestamp + 100));
        assertTrue(reg.isValid(id));
        vm.warp(block.timestamp + 100);
        assertFalse(reg.isValid(id));
    }

    function test_verifierExpiryCapsSubmitter() public {
        bytes32 T = keccak256("cap");
        CapVerifier cv = new CapVerifier();
        vm.prank(owner);
        reg.registerProofType(T, cv);
        uint64 n = uint64(block.timestamp);
        bytes32[] memory pi = _inputs(n + 100); // verifier cap = now + 100
        vm.startPrank(prover);
        bytes32 id = reg.submit(T, hex"01", pi, 0, n + 500); // later than cap -> capped
        assertEq(reg.getRecord(id).expiresAt, n + 100);
        pi[1] = bytes32(uint256(1));
        id = reg.submit(T, hex"01", pi, 0, n + 50); // earlier than cap -> kept
        assertEq(reg.getRecord(id).expiresAt, n + 50);
        pi[1] = bytes32(uint256(2));
        id = reg.submit(T, hex"01", pi, 0, 0); // none -> cap
        assertEq(reg.getRecord(id).expiresAt, n + 100);
        vm.stopPrank();
    }

    function test_reEnableProofType() public {
        bytes32 id = _submit(_inputs(1), 0);
        vm.startPrank(owner);
        reg.setProofTypeActive(T_MOCK, false);
        reg.setProofTypeActive(T_MOCK, true);
        vm.stopPrank();
        assertTrue(reg.isValid(id));
    }

    function test_revokeOnlySubmitter() public {
        bytes32 id = _submit(_inputs(1), 0);
        vm.expectRevert(ProofRegistry.NotSubmitter.selector);
        reg.revoke(id);
        vm.prank(prover);
        reg.revoke(id);
        assertFalse(reg.isValid(id));
    }

    function test_typeBindingIsPermanent_ownerCanOnlyDisable() public {
        bytes32 id = _submit(_inputs(1), 0);
        FlagVerifier other = new FlagVerifier();
        vm.startPrank(owner);
        vm.expectRevert(ProofRegistry.TypeExists.selector);
        reg.registerProofType(T_MOCK, other);
        reg.setProofTypeActive(T_MOCK, false);
        vm.stopPrank();
        assertFalse(reg.isValid(id));
        vm.expectRevert(ProofRegistry.TypeInactive.selector);
        _submit(_inputs(2), 0);
    }

    function test_onlyOwnerCurates() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, prover));
        vm.prank(prover);
        reg.registerProofType(T_TRANSACT, flag);
        vm.prank(owner);
        vm.expectRevert(ProofRegistry.InvalidVerifier.selector);
        reg.registerProofType(T_TRANSACT, IVerifier(prover)); // EOA
    }

    // ---------- settlement refuses until the proof is valid (brief acceptance) ----------

    function test_agreementGatedByProof() public {
        SettlementFactory factory = new SettlementFactory(owner);
        AgreementEngine engine = new AgreementEngine(factory);
        MockToken usdg = new MockToken("Test USDG", "USDG", 6);
        vm.startPrank(owner);
        factory.setModule(address(engine), true);
        factory.setAsset(address(usdg), true);
        factory.setCondition(address(cond), true);
        vm.stopPrank();

        address payer = makeAddr("payer");
        address payee = makeAddr("payee");
        usdg.mint(payer, 500e6);
        vm.prank(payer);
        usdg.approve(address(engine), type(uint256).max);

        bytes32[] memory pi = _inputs(42);
        AgreementEngine.Condition[] memory cs = new AgreementEngine.Condition[](1);
        cs[0] = AgreementEngine.Condition(cond, _params(T_MOCK, pi));
        AgreementEngine.Agreement memory a = AgreementEngine.Agreement({
            payer: payer,
            payee: payee,
            asset: address(usdg),
            amount: 500e6,
            deadline: uint64(block.timestamp + 1 days),
            salt: 0,
            conditions: cs
        });
        vm.prank(payer);
        bytes32 sid = engine.create(a);

        vm.expectRevert(abi.encodeWithSelector(AgreementEngine.ConditionUnmet.selector, 0));
        engine.finalize(sid, a);

        _submit(pi, 0);
        engine.finalize(sid, a);
        assertEq(usdg.balanceOf(payee), 500e6);
        assertEq(uint8(factory.registry().statusOf(sid)), uint8(Status.Settled));
    }
}
