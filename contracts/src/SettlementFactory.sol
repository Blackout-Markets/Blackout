// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SettlementRegistry} from "./SettlementRegistry.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SettlementFactory
/// @notice Entry point that assigns deterministic settlement ids, validates assets and condition modules,
///         and emits the canonical creation event (brief §7.1).
/// @dev The owner (a Safe on mainnet) curates three lists: settlement modules, accepted assets and condition
///      modules. None of them gives the owner any path to escrowed funds: modules hold their own custody, and an
///      id's module of record is fixed in the registry at creation. Delisting only blocks NEW settlements.
contract SettlementFactory is Ownable2Step {
    /// @notice No protocol fee in T1. Kept as a constant so integrators can read it.
    uint16 public constant FEE_BPS = 0;

    SettlementRegistry public immutable registry;

    mapping(address => bool) public isModule;
    mapping(address => bool) public isAsset;
    mapping(address => bool) public isCondition;
    mapping(address => uint256) public nonces;

    event SettlementCreated(bytes32 indexed settlementId, address indexed creator, bytes32 indexed termsHash);
    event ModuleSet(address indexed module, bool allowed);
    event AssetSet(address indexed asset, bool allowed);
    event ConditionSet(address indexed condition, bool allowed);

    error NotModule();
    error AssetNotAllowed(address asset);
    error ZeroAddress();

    constructor(address owner_) Ownable(owner_) {
        registry = new SettlementRegistry(address(this));
    }

    // ── curation (owner) ─────────────────────────────────────────

    function setModule(address module, bool allowed) external onlyOwner {
        if (module == address(0)) revert ZeroAddress();
        isModule[module] = allowed;
        emit ModuleSet(module, allowed);
    }

    function setAsset(address asset, bool allowed) external onlyOwner {
        if (asset == address(0)) revert ZeroAddress();
        isAsset[asset] = allowed;
        emit AssetSet(asset, allowed);
    }

    function setCondition(address condition, bool allowed) external onlyOwner {
        if (condition == address(0)) revert ZeroAddress();
        isCondition[condition] = allowed;
        emit ConditionSet(condition, allowed);
    }

    // ── creation (modules) ───────────────────────────────────────

    /// @notice Predicts the id the next `create` for (module, creator, termsHash) will return.
    function predictId(address module, address creator, bytes32 termsHash) external view returns (bytes32) {
        return _id(module, creator, termsHash, nonces[creator]);
    }

    /// @notice Called by a settlement module when a user opens a settlement.
    /// @param creator the user who opened it (the module authenticates them; never tx.origin)
    /// @param termsHash commitment to the full terms; plaintext terms are never emitted
    /// @param assets every ERC-20 the settlement will move
    function create(address creator, bytes32 termsHash, address[] calldata assets) external returns (bytes32 id) {
        if (!isModule[msg.sender]) revert NotModule();
        for (uint256 i; i < assets.length; ++i) {
            if (!isAsset[assets[i]]) revert AssetNotAllowed(assets[i]);
        }
        id = _id(msg.sender, creator, termsHash, nonces[creator]++);
        registry.register(id, msg.sender);
        emit SettlementCreated(id, creator, termsHash);
    }

    function _id(address module, address creator, bytes32 termsHash, uint256 nonce) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), module, creator, termsHash, nonce));
    }
}
