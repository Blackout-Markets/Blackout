// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {HonkVerifier} from "../src/shielded/TransactVerifier.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Test, Vm} from "forge-std/Test.sol";

/// @dev Replays real UltraHonk proofs from test/fixtures/shielded.json (packages/shielded/scripts/fixtures.ts)
///      against the generated verifier. The vault and token sit at the addresses the proofs were bound to.
contract ShieldedVaultTest is Test {
    using stdJson for string;

    string json;
    ShieldedVault vault;
    MockToken token;
    HonkVerifier verifier;
    address recipient;
    address alice = makeAddr("alice");
    address owner = makeAddr("owner");

    function setUp() public {
        json = vm.readFile("test/fixtures/shielded.json");
        assertEq(json.readUint(".chainId"), block.chainid, "fixture chain id");
        verifier = new HonkVerifier();
        deployCodeTo("MockToken.sol:MockToken", abi.encode("Test USD", "tUSD", uint8(6)), json.readAddress(".token"));
        deployCodeTo("ShieldedVault.sol:ShieldedVault", abi.encode(verifier, owner), json.readAddress(".vault"));
        vault = ShieldedVault(json.readAddress(".vault"));
        token = MockToken(json.readAddress(".token"));
        recipient = json.readAddress(".recipient");

        vm.prank(owner);
        vault.setDepositCap(address(token), 1_000e6);
        token.mint(alice, 100e6);
        vm.prank(alice);
        token.approve(address(vault), type(uint256).max);
    }

    function _tx(uint256 i) internal view returns (bytes memory) {
        return json.readBytes(string.concat(".txs[", vm.toString(i), "].calldata"));
    }

    function _send(uint256 i) internal returns (bool ok, bytes memory ret) {
        vm.prank(alice);
        (ok, ret) = address(vault).call(_tx(i));
    }

    function _sendOk(uint256 i) internal {
        (bool ok, bytes memory ret) = _send(i);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _expectRevert(uint256 i, bytes4 sel) internal {
        (bool ok, bytes memory ret) = _send(i);
        assertFalse(ok, "should revert");
        assertEq(bytes4(ret), sel);
    }

    /// external so calldata slicing can decode a fixture call
    function decode(bytes calldata data)
        external
        pure
        returns (ShieldedVault.Proof memory, ShieldedVault.ExtData memory)
    {
        return abi.decode(data[4:], (ShieldedVault.Proof, ShieldedVault.ExtData));
    }

    function _call(ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) internal returns (bytes4) {
        vm.prank(alice);
        (bool ok, bytes memory ret) = address(vault).call(abi.encodeCall(ShieldedVault.transact, (p, e)));
        assertFalse(ok, "should revert");
        return bytes4(ret);
    }

    // ---------- happy path ----------

    function test_depositTransferWithdraw() public {
        assertEq(vault.currentRoot(), vault.EMPTY_ROOT());

        _sendOk(0); // deposit 100
        assertEq(token.balanceOf(address(vault)), 100e6);
        assertEq(token.balanceOf(alice), 0);
        assertEq(vault.nextIndex(), 2);

        uint256 g = gasleft();
        _sendOk(1); // private transfer: no token moves
        emit log_named_uint("gas transfer (incl. call overhead)", g - gasleft());
        assertEq(token.balanceOf(address(vault)), 100e6);
        assertEq(vault.nextIndex(), 4);

        _sendOk(2); // Bob withdraws 25 to recipient
        assertEq(token.balanceOf(recipient), 25e6);
        assertEq(token.balanceOf(address(vault)), 75e6);
        assertEq(vault.nextIndex(), 6);
    }

    // ---------- on-chain append (BO-04 structural fix) ----------

    function _postRoot(uint256 i) internal view returns (bytes32) {
        return json.readBytes32(string.concat(".txs[", vm.toString(i), "].postRoot"));
    }

    /// The vault's Poseidon2 append must reach the same root as the SDK tree after every tx.
    function test_onChainAppendMatchesSdkRoots() public {
        _sendOk(0);
        assertEq(vault.currentRoot(), _postRoot(0));
        _sendOk(1);
        assertEq(vault.currentRoot(), _postRoot(1));
        _sendOk(2);
        assertEq(vault.currentRoot(), _postRoot(2));
        _sendOk(4);
        assertEq(vault.currentRoot(), _postRoot(4));
        assertEq(vault.nextIndex(), 8);
    }

    /// A proof made against an older root still lands after another tx moved the tree (was InvalidProof).
    function test_proofSurvivesTreeMovingFirst() public {
        _sendOk(0);
        _sendOk(1);
        bytes32 provedAgainst = vault.currentRoot();
        _sendOk(2); // someone else's tx lands first
        assertTrue(vault.currentRoot() != provedAgainst);
        uint256 before = token.balanceOf(recipient);
        _sendOk(4); // Alice's withdrawal, proved against `provedAgainst`
        assertEq(token.balanceOf(recipient) - before, 40e6);
        assertEq(token.balanceOf(address(vault)), 35e6);
    }

    function test_privateTransferEmitsNoAmountOrAsset() public {
        _sendOk(0);
        vm.recordLogs();
        _sendOk(1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 4, "2 nullifiers + 2 commitments, no Transfer");
        for (uint256 i = 0; i < logs.length; i++) {
            assertEq(logs[i].emitter, address(vault));
        }
    }

    // ---------- tree capacity (BO-02) ----------

    function _setNextIndex(uint256 n) internal {
        bytes32 slot = bytes32(uint256(68));
        uint256 w = uint256(vm.load(address(vault), slot));
        w = (w & ~(uint256(type(uint32).max) << 32)) | (n << 32);
        vm.store(address(vault), slot, bytes32(w));
        assertEq(vault.nextIndex(), n);
    }

    function test_withdrawReserveKeepsExitsOpen() public {
        uint256 full = 2 ** vault.TREE_DEPTH();
        _setNextIndex(full - vault.WITHDRAW_RESERVE());
        _expectRevert(0, ShieldedVault.TreeFull.selector); // deposit
        (ShieldedVault.Proof memory pt, ShieldedVault.ExtData memory et) = this.decode(_tx(1));
        assertEq(et.extAmount, 0);
        pt.root = vault.currentRoot(); // pass the root check so the capacity gate is what rejects
        assertEq(_call(pt, et), ShieldedVault.TreeFull.selector); // private transfer

        // a withdrawal passes the capacity gate (this fixture proof is for another tree state, so it then fails)
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(2));
        assertLt(e.extAmount, 0);
        p.root = vault.currentRoot();
        assertEq(_call(p, e), ShieldedVault.InvalidProof.selector);

        _setNextIndex(full - 2);
        assertEq(_call(p, e), ShieldedVault.InvalidProof.selector);
        _setNextIndex(full);
        assertEq(_call(p, e), ShieldedVault.TreeFull.selector);
    }

    // ---------- spend protection ----------

    function test_doubleSpendRejected() public {
        _sendOk(0);
        _sendOk(1);
        _sendOk(2);
        _expectRevert(3, ShieldedVault.NullifierSpent.selector); // valid proof, note already spent
    }

    function test_replayRejected() public {
        _sendOk(0);
        token.mint(alice, 100e6);
        _expectRevert(0, ShieldedVault.NullifierSpent.selector);
    }

    function test_unknownRootRejected() public {
        _sendOk(0);
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(1));
        p.root = bytes32(uint256(p.root) ^ 1);
        assertEq(_call(p, e), ShieldedVault.UnknownRoot.selector);
    }

    function test_outOfOrderRejected() public {
        _expectRevert(1, ShieldedVault.UnknownRoot.selector); // transfer before the deposit exists
    }

    // ---------- proof binding ----------

    function test_tamperedRecipientRejected() public {
        _sendOk(0);
        _sendOk(1);
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(2));
        e.recipient = alice;
        assertEq(_call(p, e), ShieldedVault.InvalidProof.selector);
    }

    function test_tamperedAmountRejected() public {
        _sendOk(0);
        _sendOk(1);
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(2));
        e.extAmount = -60e6;
        assertEq(_call(p, e), ShieldedVault.InvalidProof.selector);
    }

    function test_tamperedCiphertextRejected() public {
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(0));
        e.encryptedOutput1[40] ^= 0x01;
        assertEq(_call(p, e), ShieldedVault.InvalidProof.selector);
    }

    function test_forgedCommitmentRejected() public {
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(0));
        p.commitments[0] = bytes32(uint256(p.commitments[0]) ^ 1);
        assertEq(_call(p, e), ShieldedVault.InvalidProof.selector);
    }

    function test_nonFieldCommitmentRejected() public {
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(0));
        p.commitments[1] = bytes32(uint256(p.commitments[1]) + vault.FIELD_SIZE());
        assertEq(_call(p, e), ShieldedVault.InvalidCommitment.selector);
    }

    function test_forgedNullifierRejected() public {
        _sendOk(0);
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(1));
        p.nullifiers[0] = bytes32(uint256(p.nullifiers[0]) ^ 1);
        assertEq(_call(p, e), ShieldedVault.InvalidProof.selector);
    }

    function test_otherVaultRejected() public {
        ShieldedVault other = new ShieldedVault(verifier, owner);
        vm.prank(owner);
        other.setDepositCap(address(token), 1_000e6);
        vm.prank(alice);
        token.approve(address(other), type(uint256).max);
        vm.prank(alice);
        (bool ok, bytes memory ret) = address(other).call(_tx(0));
        assertFalse(ok);
        assertEq(bytes4(ret), ShieldedVault.InvalidProof.selector);
    }

    // ---------- admin limits ----------

    function test_depositClosedWithoutCap() public {
        vm.prank(owner);
        vault.setDepositCap(address(token), 0);
        _expectRevert(0, ShieldedVault.DepositClosed.selector);
    }

    function test_depositAboveCap() public {
        vm.prank(owner);
        vault.setDepositCap(address(token), 99e6);
        _expectRevert(0, ShieldedVault.DepositAboveCap.selector);
    }

    function test_withdrawWorksAfterDepositsClosed() public {
        _sendOk(0);
        _sendOk(1);
        vm.prank(owner);
        vault.setDepositCap(address(token), 0);
        _sendOk(2);
        assertEq(token.balanceOf(recipient), 25e6);
    }

    function test_onlyOwnerSetsCap() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        vault.setDepositCap(address(token), 1);
    }

    function test_privateTransferMustNotNameToken() public {
        _sendOk(0);
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(1));
        e.token = address(token);
        assertEq(_call(p, e), ShieldedVault.InvalidToken.selector);
    }

    function test_withdrawNeedsRecipient() public {
        _sendOk(0);
        _sendOk(1);
        (ShieldedVault.Proof memory p, ShieldedVault.ExtData memory e) = this.decode(_tx(2));
        e.recipient = address(0);
        assertEq(_call(p, e), ShieldedVault.InvalidRecipient.selector);
    }
}
