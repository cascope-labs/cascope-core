// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FixtureERC20, FixtureOwned} from "./FixtureBase.sol";

/// CLEAN1: fixed supply, no owner, no special functions.
contract Clean1 is FixtureERC20 {
    constructor() {
        _init("CAScope Fixture Clean One", "FXCLN1", 1_000_000_000 ether, msg.sender);
    }
}

/// CLEAN2: Ownable shape, but the owner has no powers and the deploy script renounces it.
contract Clean2 is FixtureERC20, FixtureOwned {
    constructor() {
        _setOwner(msg.sender);
        _init("CAScope Fixture Clean Two", "FXCLN2", 1_000_000_000 ether, msg.sender);
    }
}

/// CLEAN3: fixed supply, holders can burn their OWN tokens only (not an owner power).
contract Clean3 is FixtureERC20 {
    constructor() {
        _init("CAScope Fixture Clean Three", "FXCLN3", 1_000_000_000 ether, msg.sender);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}
