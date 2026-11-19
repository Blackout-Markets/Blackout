// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IPriceFeed} from "../../src/interfaces/IPriceFeed.sol";

/// @dev Test-only Chainlink-style feed: anyone can push a round. Never deployed outside local/test networks.
contract MockPriceFeed is IPriceFeed {
    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    uint8 public immutable decimals;
    uint80 public latestRound;
    mapping(uint80 => Round) internal _rounds;

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }

    function push(int256 answer) external returns (uint80 roundId) {
        roundId = ++latestRound;
        _rounds[roundId] = Round(answer, block.timestamp);
    }

    function getRoundData(uint80 roundId) public view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = _rounds[roundId];
        require(r.updatedAt != 0, "no round");
        return (roundId, r.answer, r.updatedAt, r.updatedAt, roundId);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(latestRound);
    }
}
