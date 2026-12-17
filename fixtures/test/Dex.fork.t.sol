// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {FixtureSetup, IPancakeRouter, IFixtureToken} from "../script/FixtureSetup.sol";
import {Tax99} from "../src/Bad.sol";

/// Real PancakeSwap V2 round trip on a BSC mainnet fork. Runs only when BSC_RPC_URL is set:
///   BSC_RPC_URL=https://bsc-rpc.publicnode.com forge test --match-contract DexFork
contract DexForkTest is Test, FixtureSetup {
    IPancakeRouter router;
    Deployed d;
    address buyer = makeAddr("buyer");
    bool live;

    function setUp() public {
        string memory url = vm.envOr("BSC_RPC_URL", string(""));
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        live = true;
        router = IPancakeRouter(_router(56));
        vm.deal(address(this), 1 ether);
        d = _deployAll(router, 0.004 ether, address(this));
        vm.deal(buyer, 1 ether);
    }

    function _buy(address token) internal returns (uint256 got) {
        address[] memory path = new address[](2);
        (path[0], path[1]) = (router.WETH(), token);
        vm.prank(buyer);
        router.swapExactETHForTokensSupportingFeeOnTransferTokens{value: 0.0001 ether}(0, path, buyer, block.timestamp);
        got = IFixtureToken(token).balanceOf(buyer);
    }

    function _sell(address token, uint256 amt) internal returns (bool ok, uint256 bnbOut) {
        address[] memory path = new address[](2);
        (path[0], path[1]) = (token, router.WETH());
        uint256 before = buyer.balance;
        vm.startPrank(buyer);
        IFixtureToken(token).approve(address(router), amt);
        try router.swapExactTokensForETHSupportingFeeOnTransferTokens(amt, 0, path, buyer, block.timestamp) {
            ok = true;
        } catch {}
        vm.stopPrank();
        bnbOut = buyer.balance - before;
    }

    function test_clean_roundTrip() public {
        vm.skip(!live);
        uint256 got = _buy(d.clean1);
        assertGt(got, 0);
        (bool ok, uint256 out) = _sell(d.clean1, got);
        assertTrue(ok);
        assertGt(out, 0.0001 ether * 99 / 100); // only the 0.25% x2 DEX fee
    }

    function test_honeypot_sellFails() public {
        vm.skip(!live);
        uint256 got = _buy(d.honeypot);
        assertGt(got, 0);
        (bool ok,) = _sell(d.honeypot, got);
        assertFalse(ok);
    }

    function test_tax99_measured() public {
        vm.skip(!live);
        uint256 got = _buy(d.tax99);
        assertGt(got, 0);
        (bool ok, uint256 out) = _sell(d.tax99, got);
        assertTrue(ok);
        assertLt(out, 0.0001 ether * 2 / 100); // ~99% gone (+5% buy tax)
        assertEq(Tax99(d.tax99).sellFeeBps(), 9_900);
    }

    function test_proxy_tradesBeforeUpgrade() public {
        vm.skip(!live);
        uint256 got = _buy(d.proxy);
        (bool ok,) = _sell(d.proxy, got);
        assertTrue(ok);
    }
}
