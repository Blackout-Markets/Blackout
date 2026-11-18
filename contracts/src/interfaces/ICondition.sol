// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice A composable agreement condition (brief §7.3).
/// @dev `isMet` must be a pure function of chain state: no side effects, no reliance on msg.sender.
///      Stateful conditions (attestations, approvals, objections) record their state through their own
///      functions, keyed by `agreementId`, and only read it here.
interface ICondition {
    function isMet(bytes32 agreementId, bytes calldata params) external view returns (bool);
}
