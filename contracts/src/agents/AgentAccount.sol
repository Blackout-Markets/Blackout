// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Account} from "@openzeppelin/contracts/account/Account.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/ERC4337Utils.sol";
import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title AgentAccount
/// @notice ERC-4337 smart account owned by a root key, with scoped session keys for agents (brief §11.1).
///         An agent never holds the root key. It can only call (target, selector) pairs the owner granted, inside a
///         time window, moving at most `perCall` / `daily` of each granted token, and only to granted targets.
///         Native value is never allowed for sessions. There is no withdraw permission to grant: a session cannot
///         send any token or ETH to an address that is not a granted contract.
/// @dev Two entry paths, same policy:
///      - ERC-4337: the session signs the userOp (signature = 0x01 ‖ sig65) and callData must be `executeAsSession`
///        naming that same agent. Validation returns the session window as validAfter/validUntil.
///      - Direct: the agent EOA calls `executeAsSession(itself, ...)` and pays its own gas (local demo, no bundler).
///      Policy is enforced in `executeAsSession`, not in validation, so it holds on both paths.
///      Revocation bumps the agent's epoch, which orphans every permission and spend counter of the old grant.
contract AgentAccount is Account, ReentrancyGuardTransient {
    struct Call {
        address target;
        bytes4 selector;
    }

    /// @dev Amounts are in the token's own units. A granted token can be approved/transferred only to a granted target.
    struct Limit {
        address token;
        uint128 perCall;
        uint128 daily;
    }

    struct Session {
        uint48 validAfter;
        uint48 validUntil;
        uint64 epoch;
        bytes32 policyHash; // hash of the offchain AgentPolicy this grant was derived from
    }

    struct Spend {
        uint128 perCall;
        uint128 daily;
        uint128 spent;
        uint32 day;
        bool granted;
    }

    bytes4 private constant APPROVE = 0x095ea7b3; // approve(address,uint256)
    bytes4 private constant TRANSFER = 0xa9059cbb; // transfer(address,uint256)
    bytes4 private constant TRANSFER_FROM = 0x23b872dd; // transferFrom(address,address,uint256)
    bytes4 private constant INCREASE_ALLOWANCE = 0x39509351; // increaseAllowance(address,uint256)

    IEntryPoint private immutable _entryPoint;
    address public immutable owner;

    mapping(address agent => Session) public sessions;
    mapping(bytes32 key => bool) private _callAllowed; // keccak(agent, epoch, target, selector)
    mapping(bytes32 key => bool) private _targetGranted; // keccak(agent, epoch, target)
    mapping(bytes32 key => Spend) private _spend; // keccak(agent, epoch, token)

    event SessionGranted(
        address indexed agent, uint64 epoch, bytes32 indexed policyHash, uint48 validAfter, uint48 validUntil
    );
    event SessionRevoked(address indexed agent, uint64 epoch);
    event SessionExecuted(address indexed agent, bytes32 indexed policyHash, address indexed target, bytes4 selector);

    error NotOwner();
    error NotAgent();
    error BadWindow();
    error SessionInactive();
    error CallNotAllowed(address target, bytes4 selector);
    error ValueNotAllowed();
    error TokenNotGranted(address token);
    error RecipientNotGranted(address to);
    error OverPerCall(uint256 amount, uint256 cap);
    error OverDaily(uint256 total, uint256 cap);
    error CallFailed(bytes reason);

    constructor(IEntryPoint entryPoint_, address owner_) {
        _entryPoint = entryPoint_;
        owner = owner_;
    }

    function entryPoint() public view override returns (IEntryPoint) {
        return _entryPoint;
    }

    modifier onlyOwnerAuthority() {
        // via the entry point only owner-signed ops can reach anything except executeAsSession (see _validateUserOp)
        if (msg.sender != owner && msg.sender != address(this) && msg.sender != address(_entryPoint)) {
            revert NotOwner();
        }
        _;
    }

    // ── owner ──

    function execute(address target, uint256 value, bytes calldata data)
        external
        onlyOwnerAuthority
        nonReentrant
        returns (bytes memory)
    {
        return _call(target, value, data);
    }

    function grantSession(
        address agent,
        uint48 validAfter,
        uint48 validUntil,
        bytes32 policyHash,
        Call[] calldata calls,
        Limit[] calldata limits
    ) external onlyOwnerAuthority {
        if (agent == address(0) || agent == owner || validUntil <= validAfter || validUntil <= block.timestamp) {
            revert BadWindow();
        }
        uint64 epoch = sessions[agent].epoch + 1;
        sessions[agent] = Session(validAfter, validUntil, epoch, policyHash);
        for (uint256 i; i < calls.length; ++i) {
            // a session that can call the account itself could grant itself more; never allow it
            if (calls[i].target == address(this)) revert CallNotAllowed(address(this), calls[i].selector);
            _callAllowed[keccak256(abi.encode(agent, epoch, calls[i].target, calls[i].selector))] = true;
            _targetGranted[keccak256(abi.encode(agent, epoch, calls[i].target))] = true;
        }
        for (uint256 i; i < limits.length; ++i) {
            Limit calldata l = limits[i];
            _spend[keccak256(abi.encode(agent, epoch, l.token))] = Spend(l.perCall, l.daily, 0, 0, true);
        }
        emit SessionGranted(agent, epoch, policyHash, validAfter, validUntil);
    }

    function revokeSession(address agent) external onlyOwnerAuthority {
        Session storage s = sessions[agent];
        uint64 epoch = s.epoch + 1;
        sessions[agent] = Session(0, 0, epoch, bytes32(0));
        emit SessionRevoked(agent, epoch);
    }

    // ── agent ──

    function executeAsSession(address agent, address target, uint256 value, bytes calldata data)
        external
        nonReentrant
        returns (bytes memory)
    {
        if (msg.sender != agent && msg.sender != address(_entryPoint)) revert NotAgent();
        Session memory s = sessions[agent];
        if (s.validUntil == 0 || block.timestamp < s.validAfter || block.timestamp > s.validUntil) {
            revert SessionInactive();
        }
        if (value != 0) revert ValueNotAllowed();
        bytes4 sel = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        if (!_callAllowed[keccak256(abi.encode(agent, s.epoch, target, sel))]) revert CallNotAllowed(target, sel);
        _checkTokenMove(agent, s.epoch, target, sel, data);
        emit SessionExecuted(agent, s.policyHash, target, sel);
        return _call(target, 0, data);
    }

    /// @notice What a session may still spend of `token` today, for UIs and the offchain policy engine.
    function remainingToday(address agent, address token) external view returns (uint256 perCall, uint256 daily) {
        Spend memory sp = _spend[keccak256(abi.encode(agent, sessions[agent].epoch, token))];
        if (!sp.granted) return (0, 0);
        // slither-disable-next-line incorrect-equality (day bucket id, not a balance)
        uint256 spent = sp.day == _today() ? sp.spent : 0;
        return (sp.perCall, sp.daily > spent ? sp.daily - spent : 0);
    }

    function isCallAllowed(address agent, address target, bytes4 selector) external view returns (bool) {
        return _callAllowed[keccak256(abi.encode(agent, sessions[agent].epoch, target, selector))];
    }

    // ── 4337 ──

    function _validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, bytes calldata signature)
        internal
        view
        override
        returns (uint256)
    {
        if (signature.length == 65) {
            return _rawSignatureValidation(userOpHash, signature)
                ? ERC4337Utils.SIG_VALIDATION_SUCCESS
                : ERC4337Utils.SIG_VALIDATION_FAILED;
        }
        if (signature.length != 66 || signature[0] != 0x01) return ERC4337Utils.SIG_VALIDATION_FAILED;
        bytes calldata cd = userOp.callData;
        if (cd.length < 36 || bytes4(cd[:4]) != this.executeAsSession.selector) {
            return ERC4337Utils.SIG_VALIDATION_FAILED;
        }
        address agent = abi.decode(cd[4:36], (address));
        // slither-disable-next-line unused-return (err is checked; the third value is the bad-s detail)
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(userOpHash, signature[1:]);
        Session memory s = sessions[agent];
        if (err != ECDSA.RecoverError.NoError || signer != agent || s.validUntil == 0) {
            return ERC4337Utils.SIG_VALIDATION_FAILED;
        }
        // Reject ops that execution would revert anyway. Gas for a reverted op is still charged to this account,
        // so without this a leaked session key could drain the account's ETH deposit with failing ops.
        if (!_sessionOpAllowed(agent, s.epoch, cd)) return ERC4337Utils.SIG_VALIDATION_FAILED;
        return ERC4337Utils.packValidationData(true, s.validAfter, s.validUntil);
    }

    function _rawSignatureValidation(bytes32 hash, bytes calldata signature) internal view override returns (bool) {
        // slither-disable-next-line unused-return (err is checked; the third value is the bad-s detail)
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        return err == ECDSA.RecoverError.NoError && signer == owner;
    }

    // ── internals ──

    /// @dev callData = executeAsSession(agent, target, value, data). Reads only this account's storage (ERC-7562).
    function _sessionOpAllowed(address agent, uint64 epoch, bytes calldata cd) private view returns (bool) {
        if (cd.length < 164) return false;
        (, address target, uint256 value) = abi.decode(cd[4:100], (address, address, uint256));
        if (value != 0) return false;
        (bool ok, bytes calldata data) = _innerData(cd);
        if (!ok) return false;
        bytes4 sel = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        if (!_callAllowed[keccak256(abi.encode(agent, epoch, target, sel))]) return false;
        return _withinCaps(agent, epoch, target, sel, data);
    }

    function _innerData(bytes calldata cd) private pure returns (bool, bytes calldata data) {
        uint256 off = 4 + uint256(bytes32(cd[100:132]));
        if (off + 32 > cd.length) return (false, cd[0:0]);
        uint256 len = uint256(bytes32(cd[off:off + 32]));
        if (off + 32 + len > cd.length) return (false, cd[0:0]);
        return (true, cd[off + 32:off + 32 + len]);
    }

    function _withinCaps(address agent, uint64 epoch, address token, bytes4 sel, bytes calldata data)
        private
        view
        returns (bool)
    {
        (bool isMove, address to, uint256 amount) = _tokenMoveOf(sel, data);
        if (!isMove) return true;
        Spend memory sp = _spend[keccak256(abi.encode(agent, epoch, token))];
        if (!sp.granted || !_targetGranted[keccak256(abi.encode(agent, epoch, to))] || amount > sp.perCall) {
            return false;
        }
        // slither-disable-next-line incorrect-equality (day bucket id, not a balance)
        return (sp.day == _today() ? sp.spent : 0) + amount <= sp.daily;
    }

    function _tokenMoveOf(bytes4 sel, bytes calldata data) private pure returns (bool, address to, uint256 amount) {
        if (data.length < 4) return (false, address(0), 0);
        if (sel == APPROVE || sel == TRANSFER || sel == INCREASE_ALLOWANCE) {
            (to, amount) = abi.decode(data[4:], (address, uint256));
        } else if (sel == TRANSFER_FROM) {
            (, to, amount) = abi.decode(data[4:], (address, address, uint256));
        } else {
            return (false, address(0), 0);
        }
        return (true, to, amount);
    }

    /// @dev Any ERC-20 movement selector is checked against the session's token grants, whatever the target is.
    function _checkTokenMove(address agent, uint64 epoch, address target, bytes4 sel, bytes calldata data) private {
        (bool isMove, address to, uint256 amount) = _tokenMoveOf(sel, data);
        if (!isMove) return;
        Spend storage sp = _spend[keccak256(abi.encode(agent, epoch, target))];
        if (!sp.granted) revert TokenNotGranted(target);
        if (!_targetGranted[keccak256(abi.encode(agent, epoch, to))]) revert RecipientNotGranted(to);
        if (amount > sp.perCall) revert OverPerCall(amount, sp.perCall);
        uint32 today = _today();
        // slither-disable-next-line incorrect-equality (day bucket id, not a balance)
        uint256 total = (sp.day == today ? sp.spent : 0) + amount;
        if (total > sp.daily) revert OverDaily(total, sp.daily);
        sp.day = today;
        sp.spent = uint128(total);
    }

    function _call(address target, uint256 value, bytes calldata data) private returns (bytes memory ret) {
        bool ok;
        // slither-disable-next-line arbitrary-send-eth (owner-only; sessions are forced to value 0)
        (ok, ret) = target.call{value: value}(data);
        if (!ok) revert CallFailed(ret);
    }

    function _today() private view returns (uint32) {
        return uint32(block.timestamp / 1 days);
    }
}
