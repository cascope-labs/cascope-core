// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FixtureERC20} from "./FixtureBase.sol";

/// PROXY: EIP-1967 proxy. The admin can swap the implementation at any time.
/// Admin calls are handled by the proxy; everyone else is delegated (transparent pattern).
contract FixtureProxy {
    bytes32 internal constant IMPL_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 internal constant ADMIN_SLOT = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103;

    event Upgraded(address indexed implementation);
    event AdminChanged(address previousAdmin, address newAdmin);

    constructor(address impl, bytes memory initData) {
        _set(ADMIN_SLOT, msg.sender);
        emit AdminChanged(address(0), msg.sender);
        _upgrade(impl);
        if (initData.length > 0) {
            (bool ok,) = impl.delegatecall(initData);
            require(ok, "init");
        }
    }

    function upgradeTo(address impl) external {
        if (msg.sender != _get(ADMIN_SLOT)) _delegate();
        _upgrade(impl);
    }

    function _upgrade(address impl) internal {
        require(impl.code.length > 0, "impl");
        _set(IMPL_SLOT, impl);
        emit Upgraded(impl);
    }

    function _get(bytes32 s) internal view returns (address a) {
        assembly {
            a := sload(s)
        }
    }

    function _set(bytes32 s, address a) internal {
        assembly {
            sstore(s, a)
        }
    }

    function _delegate() internal {
        address impl = _get(IMPL_SLOT);
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), impl, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }

    fallback() external payable {
        _delegate();
    }

    receive() external payable {
        _delegate();
    }
}

/// V1 implementation: a plain token.
contract ProxyTokenV1 is FixtureERC20 {
    bool private _initialized;

    function initialize(address to) external {
        require(!_initialized, "initialized");
        _initialized = true;
        _init("CAScope Fixture Proxy", "FXPROXY", 1_000_000_000 ether, to);
    }
}

/// V2 implementation the admin can switch to: every transfer reverts (balances are kept).
contract ProxyTokenV2Trap is FixtureERC20 {
    bool private _initialized; // keeps the V1 storage layout

    function _transfer(address, address, uint256) internal pure override {
        revert("upgraded");
    }
}
