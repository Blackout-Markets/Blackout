// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICondition} from "../interfaces/ICondition.sol";
import {IPriceFeed} from "../interfaces/IPriceFeed.sol";

/// @title PriceTriggerCondition
/// @notice Public price trigger: met once a Chainlink-style feed reports a price at or beyond a threshold.
///         params = abi.encode(address feed, uint8 direction, int256 threshold, uint32 maxAge, uint64 notBefore)
///         direction 0 = "rises to": answer >= threshold; 1 = "falls to": answer <= threshold.
/// @dev Two ways to be met:
///      - live: the feed's latest round is a crossing, is at most `maxAge` old and was reported at or after
///        `notBefore`;
///      - latched: anyone called `trigger` with a round that was such a crossing when it was fresh. The latch is
///        keyed by (agreementId, keccak256(params)) and is final, so a release that was allowed by a real oracle
///        observation is not lost when the price moves back before someone finalizes.
///      `notBefore` (normally the creation time) stops a crossing that predates the agreement from counting, so an
///      agreement id that could be predicted cannot be pre-triggered with an old round. The condition trusts the
///      feed the agreement names; both parties see that address in the terms they sign.
contract PriceTriggerCondition is ICondition {
    mapping(bytes32 => mapping(bytes32 => uint64)) public triggeredAt;

    event Triggered(bytes32 indexed agreementId, bytes32 indexed paramsHash, uint80 roundId, int256 answer);

    error NotCrossed();
    error AlreadyTriggered();

    /// @notice Latch the trigger for `agreementId` with round `roundId` of the feed named in `params`.
    function trigger(bytes32 agreementId, bytes calldata params, uint80 roundId) external {
        bytes32 h = keccak256(params);
        if (triggeredAt[agreementId][h] != 0) revert AlreadyTriggered();
        (address feed, uint8 direction, int256 threshold, uint32 maxAge, uint64 notBefore) = _decode(params);
        // slither-disable-next-line unused-return (only answer and updatedAt are used)
        (, int256 answer,, uint256 updatedAt,) = IPriceFeed(feed).getRoundData(roundId);
        if (!_crossing(answer, updatedAt, direction, threshold, maxAge, notBefore)) revert NotCrossed();
        triggeredAt[agreementId][h] = uint64(updatedAt);
        emit Triggered(agreementId, h, roundId, answer);
    }

    function isMet(bytes32 agreementId, bytes calldata params) external view returns (bool) {
        if (triggeredAt[agreementId][keccak256(params)] != 0) return true;
        (address feed, uint8 direction, int256 threshold, uint32 maxAge, uint64 notBefore) = _decode(params);
        // slither-disable-next-line unused-return (only answer and updatedAt are used)
        try IPriceFeed(feed).latestRoundData() returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80) {
            return _crossing(answer, updatedAt, direction, threshold, maxAge, notBefore);
        } catch {
            return false;
        }
    }

    function _decode(bytes calldata params)
        private
        pure
        returns (address feed, uint8 direction, int256 threshold, uint32 maxAge, uint64 notBefore)
    {
        (feed, direction, threshold, maxAge, notBefore) = abi.decode(params, (address, uint8, int256, uint32, uint64));
    }

    /// @dev A round counts only when it is a positive answer reported in [notBefore, now] and at most maxAge old.
    function _crossing(
        int256 answer,
        uint256 updatedAt,
        uint8 direction,
        int256 threshold,
        uint32 maxAge,
        uint64 notBefore
    ) private view returns (bool) {
        if (answer <= 0 || updatedAt == 0 || updatedAt < notBefore || updatedAt > block.timestamp) {
            return false;
        }
        if (block.timestamp - updatedAt > maxAge) return false;
        if (direction == 0) return answer >= threshold;
        if (direction == 1) return answer <= threshold;
        return false;
    }
}
