// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "./SettlementFactory.sol";
import {ICondition} from "./interfaces/ICondition.sol";
import {ISettlementRegistry, Status} from "./interfaces/ISettlementRegistry.sol";
import {ExactTransfer} from "./libraries/ExactTransfer.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title AgreementEngine
/// @notice Conditional payments built from composable condition modules (brief §7.3, flows C and D).
///         The payer locks value at creation. Before the deadline anyone may finalize once every condition holds,
///         which pays the payee. After the deadline, anyone may return the value to the payer.
/// @dev Conditions are external modules allowlisted in the factory. They are read with STATICCALL; a reverting
///      condition counts as unmet, so it can delay payment but never trap funds: refund() needs no condition.
contract AgreementEngine is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using ExactTransfer for IERC20;

    uint256 public constant MAX_CONDITIONS = 16;

    struct Condition {
        ICondition module;
        bytes params;
    }

    struct Agreement {
        address payer;
        address payee;
        address asset;
        uint256 amount;
        uint64 deadline; // last second at which the agreement may finalize
        bytes32 salt;
        Condition[] conditions; // all must hold (AND). Compose OR/k-of-n inside a module.
    }

    struct Record {
        bytes32 termsHash;
        bool closed;
    }

    SettlementFactory public immutable factory;
    ISettlementRegistry public immutable registry;

    mapping(bytes32 => Record) public records;

    event Finalized(bytes32 indexed settlementId, address indexed by);
    event SettlementReceipt(bytes32 indexed settlementId, bytes32 indexed termsHash, bytes32 receiptHash);
    event Refunded(bytes32 indexed settlementId);

    error InvalidAgreement();
    error NotPayer();
    error ConditionNotAllowed(address module);
    error TermsMismatch();
    error Closed();
    error PastDeadline();
    error NotExpired();
    error ConditionUnmet(uint256 index);

    constructor(SettlementFactory factory_) {
        factory = factory_;
        registry = factory_.registry();
    }

    function hashAgreement(Agreement calldata a) public pure returns (bytes32) {
        return keccak256(abi.encode(a));
    }

    /// @notice Payer opens the agreement and commits the value in the same call.
    function create(Agreement calldata a) external nonReentrant returns (bytes32 id) {
        if (msg.sender != a.payer) revert NotPayer();
        uint256 n = a.conditions.length;
        if (
            a.payee == address(0) || a.payee == a.payer || a.amount == 0 || a.deadline <= block.timestamp || n == 0
                || n > MAX_CONDITIONS
        ) revert InvalidAgreement();
        for (uint256 i; i < n; ++i) {
            address m = address(a.conditions[i].module);
            if (!factory.isCondition(m)) revert ConditionNotAllowed(m);
        }

        bytes32 th = hashAgreement(a);
        address[] memory assets = new address[](1);
        assets[0] = a.asset;
        id = factory.create(msg.sender, th, assets);
        records[id].termsHash = th;
        registry.setStatus(id, Status.Funded);
        IERC20(a.asset).pullExact(msg.sender, a.amount);
    }

    /// @notice True when every condition holds right now.
    function conditionsMet(bytes32 id, Agreement calldata a) public view returns (bool ok, uint256 firstUnmet) {
        for (uint256 i; i < a.conditions.length; ++i) {
            if (!_check(id, a.conditions[i])) return (false, i);
        }
        return (true, type(uint256).max);
    }

    /// @notice Anyone may finalize once all conditions hold, on or before the deadline. Pays the payee.
    function finalize(bytes32 id, Agreement calldata a) external nonReentrant {
        Record storage r = _load(id, a);
        if (block.timestamp > a.deadline) revert PastDeadline();
        (bool ok, uint256 idx) = conditionsMet(id, a);
        if (!ok) revert ConditionUnmet(idx);

        r.closed = true;
        registry.setStatus(id, Status.Settled);
        IERC20(a.asset).safeTransfer(a.payee, a.amount);
        emit Finalized(id, msg.sender);
        emit SettlementReceipt(id, r.termsHash, keccak256(abi.encode(id, r.termsHash, block.chainid, block.timestamp)));
    }

    /// @notice After the deadline anyone may return the committed value to the payer.
    function refund(bytes32 id, Agreement calldata a) external nonReentrant {
        Record storage r = _load(id, a);
        if (block.timestamp <= a.deadline) revert NotExpired();
        r.closed = true;
        registry.setStatus(id, Status.Expired);
        registry.setStatus(id, Status.Refunded);
        IERC20(a.asset).safeTransfer(a.payer, a.amount);
        emit Refunded(id);
    }

    function _load(bytes32 id, Agreement calldata a) private view returns (Record storage r) {
        r = records[id];
        if (r.termsHash == bytes32(0) || r.termsHash != hashAgreement(a)) revert TermsMismatch();
        if (r.closed) revert Closed();
    }

    function _check(bytes32 id, Condition calldata c) private view returns (bool) {
        try c.module.isMet(id, c.params) returns (bool met) {
            return met;
        } catch {
            return false;
        }
    }
}
