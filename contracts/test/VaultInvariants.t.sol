// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ShieldedVault} from "../src/shielded/ShieldedVault.sol";
import {IVerifier} from "../src/shielded/TransactVerifier.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {Test} from "forge-std/Test.sol";

/// @dev Accepts every proof, so the fuzzer can drive the vault's own bookkeeping (roots, nullifiers, indices, token
///      legs) without the circuit. Value conservation is the circuit's job and is tested with real proofs elsewhere.
contract AcceptAll is IVerifier {
    function verify(bytes calldata, bytes32[] calldata) external pure returns (bool) {
        return true;
    }
}

contract VaultHandler is Test {
    ShieldedVault immutable vault;
    MockToken immutable token;
    address[3] users = [address(0xA11CE), address(0xB0B), address(0xCAFE)];

    uint256 public netDeposited; // ghost: sum(deposits) - sum(withdrawals)
    uint256 public okTxs;
    uint256 public replaysAccepted;
    uint256 public staleAccepted;
    bytes32 public lastPostRoot;
    bytes32[] public spent;
    bytes32[] public pastRoots;
    uint256 nonce;
    mapping(bytes4 => uint256) public calls;

    constructor(ShieldedVault v, MockToken t) {
        (vault, token) = (v, t);
        for (uint256 i; i < 3; ++i) {
            t.mint(users[i], type(uint128).max);
            vm.prank(users[i]);
            t.approve(address(v), type(uint256).max);
        }
    }

    function spentCount() external view returns (uint256) {
        return spent.length;
    }

    function _proof(bytes32 root) internal returns (ShieldedVault.Proof memory p) {
        p.root = root;
        ++nonce;
        p.nullifiers = [keccak256(abi.encode("n", nonce, 0)), keccak256(abi.encode("n", nonce, 1))];
        p.commitments = [_f(keccak256(abi.encode("c", nonce, 0))), _f(keccak256(abi.encode("c", nonce, 1)))];
    }

    function _f(bytes32 x) internal view returns (bytes32) {
        return bytes32(uint256(x) % vault.FIELD_SIZE());
    }

    function _ext(int256 amt, address recipient) internal view returns (ShieldedVault.ExtData memory e) {
        e.extAmount = amt;
        e.recipient = recipient;
        e.token = amt == 0 ? address(0) : address(token);
    }

    function _ok(ShieldedVault.Proof memory p) internal {
        pastRoots.push(vault.currentRoot());
        spent.push(p.nullifiers[0]);
        spent.push(p.nullifiers[1]);
        lastPostRoot = vault.currentRoot();
        okTxs++;
    }

    function deposit(uint96 amount, uint8 who, uint8 rootAge) external {
        uint256 a = bound(amount, 1, 1_000_000e6);
        ShieldedVault.Proof memory p = _proof(_root(rootAge));
        vm.prank(users[who % 3]);
        try vault.transact(p, _ext(int256(a), address(0))) {
            netDeposited += a;
            _ok(p);
            calls[this.deposit.selector]++;
        } catch {}
    }

    function withdraw(uint96 amount, uint8 to, uint8 rootAge) external {
        if (netDeposited == 0) return;
        uint256 a = bound(amount, 1, netDeposited);
        ShieldedVault.Proof memory p = _proof(_root(rootAge));
        try vault.transact(p, _ext(-int256(a), users[to % 3])) {
            netDeposited -= a;
            _ok(p);
            calls[this.withdraw.selector]++;
        } catch {}
    }

    function transfer(uint8 rootAge) external {
        ShieldedVault.Proof memory p = _proof(_root(rootAge));
        try vault.transact(p, _ext(0, address(0))) {
            _ok(p);
            calls[this.transfer.selector]++;
        } catch {}
    }

    /// Reuse a spent nullifier: must never be accepted.
    function replay(uint256 i) external {
        if (spent.length == 0) return;
        ShieldedVault.Proof memory p = _proof(vault.currentRoot());
        p.nullifiers[1] = spent[bound(i, 0, spent.length - 1)];
        try vault.transact(p, _ext(0, address(0))) {
            replaysAccepted++;
        } catch {}
    }

    /// A root older than the history window: must never be accepted.
    function stale() external {
        if (pastRoots.length <= vault.ROOT_HISTORY_SIZE()) return;
        bytes32 r = pastRoots[pastRoots.length - vault.ROOT_HISTORY_SIZE() - 1];
        if (vault.isKnownRoot(r)) return; // the same root may legitimately reappear only via a fresh insert
        try vault.transact(_proof(r), _ext(0, address(0))) {
            staleAccepted++;
        } catch {}
    }

    function _root(uint8 age) internal view returns (bytes32) {
        if (pastRoots.length == 0 || age % 4 != 0) return vault.currentRoot();
        uint256 back = bound(age, 0, pastRoots.length - 1);
        return pastRoots[pastRoots.length - 1 - (back % vault.ROOT_HISTORY_SIZE())];
    }
}

/// Vault bookkeeping: tokens held == net deposits, every accepted tx appends one pair and spends two fresh
/// nullifiers, roots advance to the submitted post-root, spent nullifiers and expired roots are never reaccepted.
contract VaultInvariants is Test {
    ShieldedVault vault;
    MockToken token;
    VaultHandler h;

    function setUp() public {
        vault = new ShieldedVault(new AcceptAll(), address(this));
        token = new MockToken("T", "T", 6);
        vault.setDepositCap(address(token), 1_000_000e6);
        h = new VaultHandler(vault, token);
        targetContract(address(h));
    }

    function invariant_holdsExactlyNetDeposits() public view {
        assertEq(token.balanceOf(address(vault)), h.netDeposited());
    }

    function invariant_onePairPerAcceptedTx() public view {
        assertEq(vault.nextIndex(), 2 * h.okTxs());
        assertEq(h.spentCount(), 2 * h.okTxs());
    }

    function invariant_rootAdvancesToPostRoot() public view {
        if (h.okTxs() == 0) assertEq(vault.currentRoot(), vault.EMPTY_ROOT());
        else assertEq(vault.currentRoot(), h.lastPostRoot());
    }

    function invariant_noReplayNoStaleRoot() public view {
        assertEq(h.replaysAccepted(), 0, "spent nullifier reaccepted");
        assertEq(h.staleAccepted(), 0, "expired root accepted");
        for (uint256 i; i < h.spentCount(); ++i) {
            assertTrue(vault.nullifierSpent(h.spent(i)));
        }
    }

    function afterInvariant() public view {
        assertGt(h.calls(h.deposit.selector), 0, "no deposit");
    }
}
