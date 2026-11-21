// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev Test-only tokens. Never deployed outside local/test networks.
contract MockToken is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Takes 1% on every transfer: must be rejected by ExactTransfer.
contract FeeToken is MockToken {
    constructor() MockToken("Fee", "FEE", 18) {}

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0xdead), fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}

/// @dev Can freeze an account, like a compliance-controlled token: frozen accounts cannot receive.
contract FreezableToken is MockToken {
    mapping(address => bool) public frozen;

    constructor() MockToken("Freezable", "FRZ", 18) {}

    function setFrozen(address a, bool f) external {
        frozen[a] = f;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!frozen[to], "frozen");
        super._update(from, to, value);
    }
}
