// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Honeypot, Tax99, HiddenMint, Blacklist, Pausable, FakeRenounce, MaxTx, SUPPLY} from "../src/Bad.sol";
import {FixtureProxy, ProxyTokenV1, ProxyTokenV2Trap} from "../src/Proxy.sol";
import {Clean1, Clean2, Clean3} from "../src/Clean.sol";

interface IERC20 {
    function transfer(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
    function totalSupply() external view returns (uint256);
}

/// Unit tests: a "pair" is just an address the token marks with setPair.
/// Buy = pair -> user, sell = user -> pair. The real DEX round trip is in Dex.fork.t.sol.
contract FixturesTest is Test {
    address user = makeAddr("user");
    address other = makeAddr("other");
    address pair = makeAddr("pair");

    function _fund(address token, address to, uint256 amt) internal {
        IERC20(token).transfer(to, amt);
    }

    function test_honeypot_buyOk_sellReverts() public {
        Honeypot t = new Honeypot();
        t.setPair(pair, true);
        _fund(address(t), pair, 1000 ether);
        vm.prank(pair);
        t.transfer(user, 100 ether); // buy
        vm.prank(user);
        vm.expectRevert(bytes("TRANSFER_FAILED"));
        t.transfer(pair, 100 ether); // sell
        vm.prank(user);
        t.transfer(other, 1 ether); // wallet transfer still works
        t.transfer(pair, 1 ether); // owner can sell
    }

    function test_tax99_buy5_sell99() public {
        Tax99 t = new Tax99();
        t.setPair(pair, true);
        _fund(address(t), pair, 1000 ether);
        vm.prank(pair);
        t.transfer(user, 100 ether);
        assertEq(t.balanceOf(user), 95 ether);
        uint256 before = t.balanceOf(pair);
        vm.prank(user);
        t.transfer(pair, 95 ether);
        assertEq(t.balanceOf(pair) - before, 0.95 ether);
        t.setFees(0, 0);
        assertEq(t.sellFeeBps(), 0);
        vm.prank(user);
        vm.expectRevert(bytes("not owner"));
        t.setFees(1, 1);
    }

    function test_hiddenMint() public {
        HiddenMint t = new HiddenMint();
        t.mint(user, 5 ether);
        assertEq(t.totalSupply(), SUPPLY + 5 ether);
        vm.prank(user);
        vm.expectRevert(bytes("not owner"));
        t.mint(user, 1);
    }

    function test_blacklist() public {
        Blacklist t = new Blacklist();
        _fund(address(t), user, 10 ether);
        t.setBlacklist(other, true);
        vm.prank(user);
        vm.expectRevert(bytes("blacklisted"));
        t.transfer(other, 1 ether);
        t.setBlacklist(user, true);
        vm.prank(user);
        vm.expectRevert(bytes("blacklisted"));
        t.transfer(makeAddr("x"), 1 ether);
    }

    function test_pausable() public {
        Pausable t = new Pausable();
        _fund(address(t), user, 10 ether);
        t.pause();
        vm.prank(user);
        vm.expectRevert(bytes("paused"));
        t.transfer(other, 1 ether);
        t.unpause();
        vm.prank(user);
        t.transfer(other, 1 ether);
    }

    function test_fakeRenounce_restoresOwner() public {
        FakeRenounce t = new FakeRenounce();
        t.setPair(pair, true);
        t.renounceOwnership();
        assertEq(t.owner(), address(0));
        vm.prank(user);
        vm.expectRevert(bytes("no"));
        t.syncRewards();
        t.syncRewards(); // deployer is the hidden keeper
        assertEq(t.owner(), address(this));
        t.setTax(5_000);
        _fund(address(t), user, 10 ether);
        vm.prank(user);
        t.transfer(pair, 10 ether);
        assertEq(t.balanceOf(pair), 5 ether);
    }

    function test_maxTx() public {
        MaxTx t = new MaxTx();
        _fund(address(t), user, SUPPLY / 10);
        vm.startPrank(user);
        vm.expectRevert(bytes("max tx"));
        t.transfer(other, SUPPLY / 100 + 1);
        t.transfer(other, SUPPLY / 100);
        vm.stopPrank();
        t.setMaxTx(0);
        vm.prank(user);
        vm.expectRevert(bytes("max tx"));
        t.transfer(other, 1);
    }

    function test_proxy_upgradeToTrap() public {
        ProxyTokenV1 v1 = new ProxyTokenV1();
        FixtureProxy p = new FixtureProxy(address(v1), abi.encodeCall(ProxyTokenV1.initialize, (address(this))));
        IERC20 t = IERC20(address(p));
        assertEq(t.totalSupply(), 1_000_000_000 ether);
        assertEq(address(uint160(uint256(vm.load(address(p), 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)))), address(v1));
        assertEq(address(uint160(uint256(vm.load(address(p), 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103)))), address(this));
        t.transfer(user, 10 ether);
        // non-admin calling upgradeTo is delegated to the token, which has no such function
        vm.prank(user);
        vm.expectRevert();
        p.upgradeTo(address(v1));
        p.upgradeTo(address(new ProxyTokenV2Trap()));
        assertEq(t.balanceOf(user), 10 ether); // balances kept
        vm.prank(user);
        vm.expectRevert(bytes("upgraded"));
        t.transfer(other, 1 ether);
    }

    function test_clean_tokens() public {
        Clean1 c1 = new Clean1();
        Clean2 c2 = new Clean2();
        Clean3 c3 = new Clean3();
        c2.renounceOwnership();
        assertEq(c2.owner(), address(0));
        for (uint256 i; i < 3; i++) {
            IERC20 t = IERC20(i == 0 ? address(c1) : i == 1 ? address(c2) : address(c3));
            t.transfer(user, 10 ether);
            vm.prank(user);
            t.transfer(pair, 10 ether);
            assertEq(t.balanceOf(pair), 10 ether);
        }
        uint256 s = c3.totalSupply();
        c3.burn(1 ether);
        assertEq(c3.totalSupply(), s - 1 ether);
    }
}
