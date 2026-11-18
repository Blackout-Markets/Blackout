// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ISettlementRegistry, Status} from "./interfaces/ISettlementRegistry.sol";

/// @title SettlementRegistry
/// @notice Canonical status of every BLACKOUT settlement. Other agreements read it as a condition,
///         which is what makes chained settlement possible (brief §7.4, flow D).
/// @dev Only the factory may register an id; afterwards only the module of record may move its status,
///      and only along the transition table below. Holds no funds and has no admin.
contract SettlementRegistry is ISettlementRegistry {
    address public immutable factory;

    mapping(bytes32 => Status) private _status;
    mapping(bytes32 => address) private _module;

    error NotFactory();
    error NotModule();
    error AlreadyRegistered();
    error BadTransition(Status from, Status to);

    constructor(address factory_) {
        factory = factory_;
    }

    function statusOf(bytes32 id) external view returns (Status) {
        return _status[id];
    }

    function moduleOf(bytes32 id) external view returns (address) {
        return _module[id];
    }

    function isFinal(bytes32 id) external view returns (bool) {
        return _status[id] == Status.Settled;
    }

    function register(bytes32 id, address module) external {
        if (msg.sender != factory) revert NotFactory();
        if (_status[id] != Status.None) revert AlreadyRegistered();
        _module[id] = module;
        _status[id] = Status.Created;
        emit StatusChanged(id, Status.None, Status.Created);
    }

    function setStatus(bytes32 id, Status to) external {
        if (msg.sender != _module[id]) revert NotModule();
        Status from = _status[id];
        if (!_allowed(from, to)) revert BadTransition(from, to);
        _status[id] = to;
        emit StatusChanged(id, from, to);
    }

    /// @dev Deterministic state machine. Terminal: Settled, Refunded, Cancelled, Invalidated.
    function _allowed(Status from, Status to) private pure returns (bool) {
        if (from == Status.Created) {
            return to == Status.PartiallyFunded || to == Status.Funded || to == Status.Expired || to == Status.Cancelled
                || to == Status.Invalidated;
        }
        if (from == Status.PartiallyFunded) {
            return to == Status.Funded || to == Status.Expired || to == Status.Cancelled;
        }
        if (from == Status.Funded) return to == Status.Settled || to == Status.Expired;
        if (from == Status.Expired) return to == Status.Refunded;
        return false;
    }
}
