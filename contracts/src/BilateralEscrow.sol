// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementFactory} from "./SettlementFactory.sol";
import {ISettlementRegistry, Status} from "./interfaces/ISettlementRegistry.sol";
import {ExactTransfer} from "./libraries/ExactTransfer.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title BilateralEscrow
/// @notice Two-sided escrow for a Stock Token ↔ USDG (or any allowlisted ERC-20 pair) trade. The second deposit
///         settles both legs in the same transaction; past the deadline, anyone can return each deposit to its owner
///         (brief §7.2, flows A and B).
/// @dev Storage keeps only a commitment to the terms. Every call re-supplies the terms and is checked against it,
///      so state is minimal and events carry no plaintext. Note that calldata is public: T1 is transparent
///      settlement. Privacy of terms arrives with T2/T3.
///      There is no owner and no function that moves tokens anywhere except to the two parties of a deal.
contract BilateralEscrow is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using ExactTransfer for IERC20;

    struct Terms {
        address buyer; // pays `payAmount` of `payToken` (e.g. USDG)
        address seller; // delivers `deliverAmount` of `deliverToken` (e.g. a Stock Token)
        address payToken;
        uint256 payAmount;
        address deliverToken;
        uint256 deliverAmount;
        uint64 deadline; // last second at which funding is accepted
        bytes32 salt; // lets the same parties open identical deals
    }

    struct Deal {
        bytes32 termsHash;
        bool buyerFunded;
        bool sellerFunded;
        bool closed;
    }

    SettlementFactory public immutable factory;
    ISettlementRegistry public immutable registry;

    mapping(bytes32 => Deal) public deals;
    /// @notice Deposits that could not be pushed back on cancel / refund (e.g. the party is frozen by the token).
    mapping(address token => mapping(address party => uint256)) public owed;

    event Funded(bytes32 indexed settlementId, address indexed party);
    /// @notice Proof receipt for a completed atomic settlement. Commits to the terms; reveals none of them.
    event SettlementReceipt(bytes32 indexed settlementId, bytes32 indexed termsHash, bytes32 receiptHash);
    event Refunded(bytes32 indexed settlementId);
    event Cancelled(bytes32 indexed settlementId, address indexed by);
    event Owed(address indexed token, address indexed party, uint256 amount);
    event Claimed(address indexed token, address indexed party, address to, uint256 amount);

    error InvalidTerms();
    error NotParty();
    error TermsMismatch();
    error DealClosed();
    error AlreadyFunded();
    error PastDeadline();
    error NotExpired();
    error NothingOwed();

    constructor(SettlementFactory factory_) {
        factory = factory_;
        registry = factory_.registry();
    }

    function hashTerms(Terms calldata t) public pure returns (bytes32) {
        return keccak256(abi.encode(t));
    }

    /// @notice Open a deal. Either party may open it; the counterparty sees it by id and funds against the terms.
    function create(Terms calldata t) public returns (bytes32 id) {
        if (msg.sender != t.buyer && msg.sender != t.seller) revert NotParty();
        if (
            t.buyer == address(0) || t.seller == address(0) || t.buyer == t.seller || t.payToken == t.deliverToken
                || t.payAmount == 0 || t.deliverAmount == 0 || t.deadline <= block.timestamp
        ) revert InvalidTerms();

        bytes32 th = hashTerms(t);
        address[] memory assets = new address[](2);
        assets[0] = t.payToken;
        assets[1] = t.deliverToken;
        id = factory.create(msg.sender, th, assets);
        deals[id].termsHash = th;
    }

    /// @notice Open a deal and fund the caller's side in one transaction.
    function createAndFund(Terms calldata t) external returns (bytes32 id) {
        // slither-disable-next-line reentrancy-no-eth (factory and registry are our immutable contracts)
        id = create(t);
        fund(id, t);
    }

    /// @notice Deposit the caller's leg. If the other leg is already in, both legs settle atomically.
    function fund(bytes32 id, Terms calldata t) public nonReentrant {
        Deal storage d = _load(id, t);
        if (block.timestamp > t.deadline) revert PastDeadline();

        bool isBuyer = msg.sender == t.buyer;
        if (!isBuyer && msg.sender != t.seller) revert NotParty();

        // effects
        if (isBuyer) {
            if (d.buyerFunded) revert AlreadyFunded();
            d.buyerFunded = true;
        } else {
            if (d.sellerFunded) revert AlreadyFunded();
            d.sellerFunded = true;
        }
        bool complete = d.buyerFunded && d.sellerFunded;
        if (complete) d.closed = true;

        // interactions
        if (isBuyer) IERC20(t.payToken).pullExact(msg.sender, t.payAmount);
        else IERC20(t.deliverToken).pullExact(msg.sender, t.deliverAmount);
        emit Funded(id, msg.sender);

        if (!complete) {
            registry.setStatus(id, Status.PartiallyFunded);
            return;
        }
        registry.setStatus(id, Status.Funded);
        registry.setStatus(id, Status.Settled);
        IERC20(t.payToken).safeTransfer(t.seller, t.payAmount);
        IERC20(t.deliverToken).safeTransfer(t.buyer, t.deliverAmount);
        emit SettlementReceipt(id, d.termsHash, keccak256(abi.encode(id, d.termsHash, block.chainid, block.timestamp)));
    }

    /// @notice Either party may call off a deal that is not fully funded yet. Any deposit goes back to its owner.
    function cancel(bytes32 id, Terms calldata t) external nonReentrant {
        Deal storage d = _load(id, t);
        if (msg.sender != t.buyer && msg.sender != t.seller) revert NotParty();
        if (block.timestamp > t.deadline) revert PastDeadline(); // after the deadline use refund()
        d.closed = true;
        registry.setStatus(id, Status.Cancelled);
        _returnDeposits(d, t);
        emit Cancelled(id, msg.sender);
    }

    /// @notice After the deadline, anyone may return each deposit to whoever made it (flow B).
    function refund(bytes32 id, Terms calldata t) external nonReentrant {
        Deal storage d = _load(id, t);
        if (block.timestamp <= t.deadline) revert NotExpired();
        d.closed = true;
        registry.setStatus(id, Status.Expired);
        registry.setStatus(id, Status.Refunded);
        _returnDeposits(d, t);
        emit Refunded(id);
    }

    function _load(bytes32 id, Terms calldata t) private view returns (Deal storage d) {
        d = deals[id];
        if (d.termsHash == bytes32(0) || d.termsHash != hashTerms(t)) revert TermsMismatch();
        if (d.closed) revert DealClosed();
    }

    /// @notice Withdraw a deposit that could not be returned directly, to any address the party chooses.
    function claim(address token, address to) external nonReentrant {
        uint256 amount = owed[token][msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[token][msg.sender] = 0;
        IERC20(token).safeTransfer(to, amount);
        emit Claimed(token, msg.sender, to, amount);
    }

    /// One party's failed return (a token that freezes or blocklists it) must not lock the other party's deposit,
    /// so each leg falls back to a claimable balance instead of reverting the exit (INTERNAL_AUDIT BO-03).
    function _returnDeposits(Deal storage d, Terms calldata t) private {
        if (d.buyerFunded) _return(t.payToken, t.buyer, t.payAmount);
        if (d.sellerFunded) _return(t.deliverToken, t.seller, t.deliverAmount);
    }

    function _return(address token, address to, uint256 amount) private {
        if (IERC20(token).trySafeTransfer(to, amount)) return;
        owed[token][to] += amount;
        emit Owed(token, to, amount);
    }
}
