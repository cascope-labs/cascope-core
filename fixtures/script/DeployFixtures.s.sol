// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {FixtureSetup, IPancakeRouter} from "./FixtureSetup.sol";

/// Usage (testnet):
///   forge script script/DeployFixtures.s.sol --rpc-url bsc_testnet --account cascope-testnet --broadcast
/// Writes addresses.testnet.json (chain 97) or addresses.anvil.json (any other chain id, e.g. a fork).
contract DeployFixtures is Script, FixtureSetup {
    function run() external {
        uint256 liq = vm.envOr("FIXTURE_LIQ_WEI", uint256(0.004 ether));
        uint256 forkOf = vm.envOr("FORK_OF_CHAIN", block.chainid);
        // NO_DEX=true: plain anvil without PancakeSwap (scanner tests). Otherwise needs a BSC (fork) chain.
        IPancakeRouter router = vm.envOr("NO_DEX", false) ? IPancakeRouter(address(0)) : IPancakeRouter(_router(forkOf));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        Deployed memory d = _deployAll(router, liq, deployer);
        vm.stopBroadcast();

        string memory k = "fx";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "deployer", deployer);
        vm.serializeAddress(k, "router", address(router));
        vm.serializeAddress(k, "HONEYPOT", d.honeypot);
        vm.serializeAddress(k, "TAX99", d.tax99);
        vm.serializeAddress(k, "HIDDENMINT", d.hiddenMint);
        vm.serializeAddress(k, "BLACKLIST", d.blacklist);
        vm.serializeAddress(k, "PAUSABLE", d.pausable);
        vm.serializeAddress(k, "FAKERENOUNCE", d.fakeRenounce);
        vm.serializeAddress(k, "MAXTX", d.maxTx);
        vm.serializeAddress(k, "PROXY", d.proxy);
        vm.serializeAddress(k, "PROXY_IMPL_V1", d.proxyImplV1);
        vm.serializeAddress(k, "PROXY_IMPL_V2_TRAP", d.proxyImplV2Trap);
        vm.serializeAddress(k, "CLEAN1", d.clean1);
        vm.serializeAddress(k, "CLEAN2", d.clean2);
        vm.serializeAddress(k, "CLEAN3", d.clean3);
        vm.serializeAddress(k, "IMPOSTOR", d.impostor);
        string memory json = vm.serializeAddress(k, "FREEZER", d.freezer);
        // ADDRESSES_FILE: test runs write their own file, so suites can run side by side.
        string memory file =
            vm.envOr("ADDRESSES_FILE", string(block.chainid == 97 ? "./addresses.testnet.json" : "./addresses.anvil.json"));
        vm.writeJson(json, file);
        console.log("wrote", file);
    }
}
