# RPC capabilities (gate G3)

Probed on **2026-12-17** against BSC mainnet, block ~139,947,800. Re-run with `pnpm probe`.

## `https://bsc-rpc.publicnode.com` (free, the default)

| Check | Result | What we use it for |
|---|---|---|
| `eth_chainId` | 56 ✓ | sanity |
| `eth_call` with state override | ✓ | simulator fast path: fund a fake wallet, call the router |
| `eth_simulateV1` | ✓ | multi-call simulation (buy, then sell, in one request) |
| `debug_traceCall` | ✗ not available | revert traces. **Use the anvil fork instead** |
| `eth_getLogs` with `address` (single or array) | ✓ up to **10,000 blocks** per query (50,000 refused: "max block range 10000") | indexer batches |
| `eth_getLogs` **without** `address` | ✗ refused ("specify an address") | chain-wide `OwnershipTransferred` watch. **Not possible on this RPC** |
| anvil `--fork-url` | ✓ (forked state, calls work) | simulator full path, revert reasons, fixtures |

## What this means for the design

- **Simulation:** primary path = `eth_simulateV1` / `eth_call` + state override (fast, no local process). For a revert reason and trace, fall back to an **anvil fork** at the same block. `debug_traceCall` is not required.
- **Indexer:** batch `getLogs` in ≤ 5,000-block windows (half the limit, so there's headroom). BSC makes about 2.2 blocks/s, which is ~38 min per window. Always filter by address (the launch sources, plus the watchlist tokens as an address array).
- **Permission-change alerts** only work for **watched tokens** (an address list). A chain-wide "every ownership change" feed needs a paid/dedicated node. That's v0.2, decided by open question Q5.

## Several endpoints (2026-12-18)

`BSC_RPC_URL` takes one URL or a comma-separated list. Each request goes to the first; when that node fails, rate-limits or does not support the call, it goes to the next. A contract revert is an answer, so it is never retried. Empty = the free list below. If every node fails mid-scan, the scan returns error `rpc` instead of a partial report.

Probed from one server, with the calls a scan and the Radar make:

| Endpoint (free) | `eth_simulateV1`, overrides | `eth_getLogs`, 1,500 blocks | Use |
|---|---|---|---|
| `bsc-rpc.publicnode.com` | ✓ | ✓ | scans and Radar |
| `public-bsc.nownodes.io` | ✓ | ✓ (slower, ~3 s) | backup for both |
| `bsc-dataseed.bnbchain.org`, `bsc-dataseed1.defibit.io` | ✓ (~30 ms) | ✗ | scans |

A scan makes about 30 requests. Free endpoints come without any uptime promise: add a paid URL at the front of the list when traffic grows.

## Testnet

`https://bsc-testnet-rpc.publicnode.com` (chain 97). Used for fixtures (Day 2). Run `pnpm probe` for current results.
