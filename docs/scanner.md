# How the scanner works

`scan(client, address)` in `@cascope/core`. It is read-only and only uses `eth_call`, `eth_simulateV1`, `eth_getCode` and `eth_getStorageAt`. Nothing is ever sent.

| Step | How | Limits |
|---|---|---|
| Basics | `name/symbol/decimals/totalSupply` via `eth_call`. No `totalSupply()` → `not_token` | non-standard tokens (bytes32 names) show `null` |
| Standard | CAS20 if the address has the `0xCA52…` prefix and its code is `0xef` (see `cas20-research`). Otherwise BEP-20 | CAS20 roles/policies come in the CAS20 module |
| Proxy | EIP-1167 clone pattern in bytecode; EIP-1967 implementation / admin / beacon slots; UUPS via `proxiableUUID()` | custom proxies with their own slots are not detected |
| Ownership | `owner()` then `getOwner()`. Owner type: EOA (no code), Safe (`getThreshold`), timelock (`getMinDelay`/`delay`), else contract. `0x0` and `0x…dEaD` count as renounced | — |
| Functions | Selectors from `PUSH4`/`PUSH3` in the dispatcher, from the proxy **and** the implementation code, matched against `signatures.ts` | obfuscated dispatchers can hide functions, so we say "not detected", never "absent" |
| Who can call | For each matched function, `eth_call` with harmless dummy args from the owner and from an unrelated address → `owner` / `anyone` / `restricted` / `nobody_now` | args we can't guess show as `restricted`. Results are for this block only |
| Reversible renounce | If `owner()` reads zero: for each unrecognised function and each candidate insider (creator, earlier owners), `eth_simulateV1` runs [call it, then `owner()`]. A non-zero owner afterwards = reversible | needs a candidate address (explorer key or hint). Only zero-argument functions are tried |
| Verified source / creator | Etherscan v2 API (`ETHERSCAN_API_KEY`) | without a key: `null` (unknown), never `false` |

## Trading simulation (`trading.ts`)

Read-only: one or two `eth_simulateV1` blocks. A throwaway address (`SIM_TRADER`) gets 10 BNB through a **state override**, then:

1. **Buy** 0.01 BNB worth (at most 5% of the pool's BNB side, so price impact doesn't dominate).
2. **Transfer** 10% of the tokens to a second address. This measures the transfer tax and catches blacklists and pauses.
3. **Sell** the remaining 90% back to WBNB.

| Venue | When | Tax measured how |
|---|---|---|
| `flap-curve` | Flap `getTokenV8Safe(token).status == 1` (still on the bonding curve) | the Portal's quote already includes tax, so we report the **stated tax** from the Portal plus the round-trip loss |
| `pancake-v2` | a TOKEN/WBNB pool (else TOKEN/USDT, routed from WBNB) | against `getAmountsOut`, so PancakeSwap's 0.25% fee is not counted as tax |
| `none` | no pool, empty pool, or RPC without `eth_simulateV1` | — (`note` says why) |

When a sell fails, the router hides the token's own reason (`TransferHelper: TRANSFER_FROM_FAILED`). A third simulation sends the tokens straight into the pair, and the token's real revert reason (e.g. `TRANSFER_FAILED`) goes into `sell.directTransferRevert`.

`roundTrip.lossPct` is the plain-language number: how much of 0.01 BNB does **not** come back after buying and selling immediately (fees + taxes + price impact).

Also reported: pool liquidity in USD (priced through the WBNB/USDT pool), the share of LP tokens burned, and the share of supply held by known addresses (owner, creator, pool, Flap curve, burn addresses). Top-holder lists come with the indexer (Day 7).

**Not covered yet:** PancakeSwap V3-only tokens, four.meme bonding-curve trades (we report `none`), LP locks in locker contracts.

Fork tests (`trading.fork.test.ts`, run with `BSC_RPC_URL` set) cover smoke D1–D6 against the fixtures on a local BSC mainnet fork, including a check that no transaction is ever sent.

Every detector is covered by a fixture in `fixtures/` (see its README) and a test in `packages/core/test/scan.anvil.test.ts`.

## Spot check on mainnet (2026-12-17)

| Token | Result | Correct? |
|---|---|---|
| USDT `0x55d3…7955` | owner EOA can `mint(uint256)` | ✓ (Binance-Peg USDT is mintable by its owner) |
| CAKE `0x0E09…cE82` | owner (MasterChef contract) can mint | ✓ |
| BUSD `0xe9e7…7D56` | owner EOA can `mint(uint256)` | ✓ |
| WBNB `0xbb4C…095c` | no owner, no powers | ✓ |
| fresh Flap token | minimal clone of the Flap tax implementation, owner = Flap Portal, no powers found | ✓ |
| fresh four.meme token | minimal clone, owner = four.meme manager, no powers found | ✓ |

Day 4 spot check: CAKE round trip 0.5% loss (the DEX fee), $13.6M pool; fresh Flap curve tokens route through the Portal, with stated 3% and 10% taxes and 7.8% / 20.8% round-trip loss.

Try it: `pnpm scan <address>` (add `--json` for the full report, `--testnet` for chain 97).
