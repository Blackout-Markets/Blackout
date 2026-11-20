// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Deploy-script helper: is `a` a real contract (e.g. a Safe), not an EOA?
/// @dev An EIP-7702-delegated EOA has code `0xef0100 || delegate` (23 bytes), so `code.length != 0` alone would accept
///      a single private key as "Safe". Such accounts are treated as EOAs.
library Accounts {
    function isContract(address a) internal view returns (bool) {
        bytes memory c = a.code;
        if (c.length == 0) return false;
        return !(c.length == 23 && c[0] == 0xef && c[1] == 0x01 && c[2] == 0x00);
    }
}
