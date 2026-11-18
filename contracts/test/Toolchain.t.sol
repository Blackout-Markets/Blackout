// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Test} from "forge-std/Test.sol";

contract ToolchainToken is ERC20 {
    constructor() ERC20("Toolchain Test Token", "TTT") {
        _mint(msg.sender, 1e18);
    }
}

/// @notice M0 smoke test: pinned solc + OpenZeppelin remappings resolve. T1 contracts land in M1.
contract ToolchainTest is Test {
    using SafeERC20 for ERC20;

    function test_openZeppelinRemappingResolves() public {
        ToolchainToken t = new ToolchainToken();
        ERC20(address(t)).safeTransfer(address(0xBEEF), 1);
        assertEq(t.balanceOf(address(0xBEEF)), 1);
    }
}
