// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICondition} from "../interfaces/ICondition.sol";
import {IPriceFeed} from "../interfaces/IPriceFeed.sol";
import {ProofRegistry} from "./ProofRegistry.sol";

/// @title PriceLimitCondition
/// @notice Private price limit (brief §10.3, M4c prototype): "oracle price <= committed limit" (buy) or ">=" (sell)
///         without the limit ever appearing onchain. The agreement commits to
///         params = abi.encode(address feed, bytes32 commitment, uint8 side, bytes32 context, uint32 maxAge)
///         where commitment = Poseidon2(DOM_LIMIT, side, limit, context, salt) (circuits/price_limit).
/// @dev Flow: the limit holder proves the predicate for a specific oracle answer, submits the proof to the
///      ProofRegistry (type blackout.proof.price-limit.v1, public inputs [commitment, side, price, context]), then
///      anyone calls `bind(publicInputs, feed, roundId)`. bind checks that the proven price IS the feed's answer for
///      that round and that the round is fresh, and records the round's timestamp. isMet holds while that
///      observation is younger than maxAge, so a settlement can only use a price the oracle actually reported
///      recently. Semantics: the limit was crossed at a recent oracle observation, not that it holds at this block.
///      Leakage: the proven price is public, so the limit is bounded by it (buy: limit >= price). Nothing else is.
contract PriceLimitCondition is ICondition {
    bytes32 public constant PRICE_LIMIT = keccak256("blackout.proof.price-limit.v1");

    ProofRegistry public immutable registry;

    struct Observation {
        bytes32 proofId;
        uint64 observedAt; // updatedAt of the oracle round the proof matched
    }

    mapping(bytes32 key => Observation) public observations;

    event PriceLimitBound(
        bytes32 indexed key, bytes32 indexed proofId, address indexed feed, uint80 roundId, uint64 at
    );

    error NotAValidPriceLimitProof();
    error PriceMismatch();
    error StaleRound();
    error NotNewer();

    constructor(ProofRegistry registry_) {
        registry = registry_;
    }

    function keyOf(address feed, bytes32 commitment, uint8 side, bytes32 context) public pure returns (bytes32) {
        return keccak256(abi.encode(feed, commitment, side, context));
    }

    /// @param publicInputs the proof's public inputs [commitment, side, price, context], as submitted.
    /// @param maxAge the freshness bound the agreement uses; a round older than this cannot be bound.
    function bind(bytes32[] calldata publicInputs, IPriceFeed feed, uint80 roundId, uint32 maxAge)
        external
        returns (bytes32 key)
    {
        if (publicInputs.length != 4 || uint256(publicInputs[1]) > 1) revert NotAValidPriceLimitProof();
        bytes32 proofId = registry.proofIdOf(PRICE_LIMIT, registry.publicSignalsHashOf(publicInputs));
        if (!registry.isValid(proofId)) revert NotAValidPriceLimitProof();

        // slither-disable-next-line unused-return (only answer and updatedAt are used; round id is caller-chosen and bound to the proof)
        (, int256 answer,, uint256 updatedAt,) = feed.getRoundData(roundId);
        if (answer <= 0 || uint256(answer) != uint256(publicInputs[2])) revert PriceMismatch();
        if (updatedAt == 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > maxAge) revert StaleRound();

        key = keyOf(address(feed), publicInputs[0], uint8(uint256(publicInputs[1])), publicInputs[3]);
        // Only ever move forward in time, so a binding cannot be swapped for an older observation.
        if (updatedAt <= observations[key].observedAt) revert NotNewer();
        observations[key] = Observation(proofId, uint64(updatedAt));
        emit PriceLimitBound(key, proofId, address(feed), roundId, uint64(updatedAt));
    }

    function isMet(bytes32, bytes calldata params) external view returns (bool) {
        (address feed, bytes32 commitment, uint8 side, bytes32 context, uint32 maxAge) =
            abi.decode(params, (address, bytes32, uint8, bytes32, uint32));
        Observation memory o = observations[keyOf(feed, commitment, side, context)];
        return o.observedAt != 0 && block.timestamp - o.observedAt <= maxAge && registry.isValid(o.proofId);
    }
}
