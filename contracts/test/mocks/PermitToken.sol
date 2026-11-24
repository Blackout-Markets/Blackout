// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @dev Test-only EIP-2612 token (same permit shape as the Robinhood Chain Stock Tokens). Never deployed outside
///      local/test networks.
contract PermitToken is ERC20Permit {
    constructor(string memory n, string memory s) ERC20(n, s) ERC20Permit(n) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
