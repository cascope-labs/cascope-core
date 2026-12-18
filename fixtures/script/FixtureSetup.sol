// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Honeypot, Tax99, HiddenMint, Blacklist, Pausable, FakeRenounce, MaxTx, Impostor, Freezer} from "../src/Bad.sol";
import {FixtureProxy, ProxyTokenV1, ProxyTokenV2Trap} from "../src/Proxy.sol";
import {Clean1, Clean2, Clean3} from "../src/Clean.sol";

interface IPancakeRouter {
    function factory() external view returns (address);
    function WETH() external view returns (address);
    function addLiquidityETH(address token, uint256 amountTokenDesired, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline)
        external
        payable
        returns (uint256, uint256, uint256);
    function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable;
    function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external;
}

interface IPancakeFactory {
    function getPair(address, address) external view returns (address);
}

interface IFixtureToken {
    function approve(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
    function setPair(address, bool) external;
    function renounceOwnership() external;
}

/// Deploys every fixture, seeds a PancakeSwap V2 BNB pair for each, marks pairs,
/// and renounces where the fixture expects it. Shared by the script and the fork test.
abstract contract FixtureSetup {
    struct Deployed {
        address honeypot;
        address tax99;
        address hiddenMint;
        address blacklist;
        address pausable;
        address fakeRenounce;
        address maxTx;
        address proxy;
        address proxyImplV1;
        address proxyImplV2Trap;
        address clean1;
        address clean2;
        address clean3;
        address impostor;
        address freezer;
    }

    function _router(uint256 chainId) internal pure returns (address) {
        if (chainId == 56) return 0x10ED43C718714eb63d5aA57B78B54704E256024E;
        if (chainId == 97) return 0xD99D1c33F9fC3444f8101754aBC46c52416550D1;
        revert("unsupported chain");
    }

    /// @param router PancakeSwap V2 router, or address(0) to skip liquidity (plain local chain).
    /// @param liqWei BNB added as liquidity per token.
    /// @param lp     who receives the LP tokens.
    function _deployAll(IPancakeRouter router, uint256 liqWei, address lp) internal returns (Deployed memory d) {
        d.honeypot = address(new Honeypot());
        d.tax99 = address(new Tax99());
        d.hiddenMint = address(new HiddenMint());
        d.blacklist = address(new Blacklist());
        d.pausable = address(new Pausable());
        d.fakeRenounce = address(new FakeRenounce());
        d.maxTx = address(new MaxTx());
        d.proxyImplV1 = address(new ProxyTokenV1());
        d.proxyImplV2Trap = address(new ProxyTokenV2Trap());
        d.proxy = address(new FixtureProxy(d.proxyImplV1, abi.encodeCall(ProxyTokenV1.initialize, (lp))));
        d.clean1 = address(new Clean1());
        d.clean2 = address(new Clean2());
        d.clean3 = address(new Clean3());
        d.impostor = address(new Impostor());
        d.freezer = address(new Freezer());

        address[13] memory all = [
            d.honeypot, d.tax99, d.hiddenMint, d.blacklist, d.pausable, d.fakeRenounce, d.maxTx,
            d.proxy, d.clean1, d.clean2, d.clean3, d.impostor, address(0)
        ];
        if (address(router) != address(0)) _addLiquidity(d, all, router, liqWei, lp);
        // Renounce: FakeRenounce looks renounced (but can be restored), Clean2 really is.
        IFixtureToken(d.fakeRenounce).renounceOwnership();
        IFixtureToken(d.clean2).renounceOwnership();
    }

    /// Seeds a PancakeSwap V2 BNB pair per token and marks pairs on the tokens that need them.
    function _addLiquidity(Deployed memory d, address[13] memory all, IPancakeRouter router, uint256 liqWei, address lp) internal {
        IPancakeFactory factory = IPancakeFactory(router.factory());
        address wbnb = router.WETH();
        for (uint256 i; i < 11; i++) {
            IFixtureToken t = IFixtureToken(all[i]);
            uint256 amt = t.balanceOf(lp) / 2;
            t.approve(address(router), amt);
            router.addLiquidityETH{value: liqWei}(all[i], amt, 0, 0, lp, block.timestamp + 600);
        }
        // Tokens that tax or block sells need to know their pair.
        IFixtureToken(d.honeypot).setPair(factory.getPair(d.honeypot, wbnb), true);
        IFixtureToken(d.tax99).setPair(factory.getPair(d.tax99, wbnb), true);
        IFixtureToken(d.fakeRenounce).setPair(factory.getPair(d.fakeRenounce, wbnb), true);
    }
}
