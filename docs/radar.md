# Radar indexer (`packages/indexer`)

Finds new BSC assets as they launch, scans each one, and serves the feed through the API.

```
BSC RPC ──eth_getLogs──▶ Indexer ──▶ SQLite (data/radar.db) ◀── API /v1/radar (read-only)
                            │               ▲
                            └─ queue ─▶ AutoScanner (rate-limited scan())
```

## Sources

| id | Contract | Event | New asset |
|---|---|---|---|
| `flap` | Flap Portal `0xe2cE…9De0` | `TokenCreated` | `token` |
| `fourmeme` | four.meme TokenManager2 `0x5c95…762b` | `TokenCreate` | `token` |
| `pancake-v2` | PancakeSwap V2 factory `0xcA14…0c73` | `PairCreated` | the side that is not a quote asset |
| `pancake-v3` | PancakeSwap V3 factory `0x0BFb…1865` | `PoolCreated` | same |
| `cas20` | CAS20 factory `0xCA5F…0000` | `CAS20Created` | `token` (testnet now, mainnet once activated) |

Quote assets (WBNB, USDT, BUSD, USDC, ETH, BTCB, CAKE, U, USD1): a pool of two quote assets is skipped. All sources are fetched in one `eth_getLogs` per chunk (2,000 blocks; public RPCs reject larger multi-address ranges). On 2026-12-17 mainnet produced about 7 launches a minute (15 min: 31 Flap, 8 four.meme, 50 Pancake V2, 12 Pancake V3). BSC blocks are 0.45 s apart.

## Confirmations and reorgs

Every block up to the **cursor** is final in the database. Each poll (default 2 s) reads up to 2 blocks behind the reported head, because load-balanced public RPCs reject a range that ends past a lagging backend's head:

1. Catch up from the cursor in chunks.
2. Launches at least `CONFIRMATIONS` blocks deep (default 15, about 7 s) are stored as `confirmed`, queued for a scan, and the cursor moves to `head - CONFIRMATIONS`.
3. Newer launches are stored as `pending`. On the next poll they are deleted and read again from the canonical chain, so a reorg replaces them.

Steps 1–3 for a chunk run in **one SQLite transaction**. A crash (`kill -9`) leaves the database at the previous cursor, so the restart re-reads from there: no gaps and no duplicates (rows are unique by transaction hash + log index). `/v1/radar` shows only confirmed items. A reorg deeper than `CONFIRMATIONS` after confirmation is not handled (BSC fast finality makes this very unlikely at 15 blocks).

## Auto-scan

Each confirmed token is scanned once (`scans` table, keyed by chain + token) with full simulation. Limits: `SCAN_CONCURRENCY` (default 2) at once and `SCANS_PER_MINUTE` (default 30) starts per minute, so a token-spam wave only makes the queue longer. A scan left `running` by a crash goes back to the queue on start. The result is a summary (powers, flags, venue, buy/sell result, taxes, one plain line), not the full report: the API scans on demand for that.

## Run

```bash
pnpm indexer                                  # mainnet, public RPC, data/radar.db
CHAIN=bsc-testnet pnpm indexer                # testnet
RADAR_DB=data/radar.db pnpm api               # the API serves /v1/radar from the same file
```

| Env | Default | |
|---|---|---|
| `CHAIN` | `bsc` | or `bsc-testnet` |
| `BSC_RPC_URL` / `BSC_TESTNET_RPC_URL` | public RPC | use a paid RPC for 24/7 |
| `RADAR_DB` | `data/radar.db` | |
| `START_BLOCK` | head − confirmations | only used when the DB has no cursor yet |
| `CONFIRMATIONS` | 15 | |
| `POLL_MS` | 2000 | |
| `LOG_CHUNK` | 2000 | blocks per `eth_getLogs` |
| `SCAN_CONCURRENCY` / `SCANS_PER_MINUTE` | 2 / 30 | |
| `ETHERSCAN_API_KEY` | none | verified source, creator, CAS20 role history |
| `WATCH_TX_SCAN` | `1` | `0` turns off the admin-call detector |
| `WATCH_RESCAN_MINUTES` | 30 | backstop re-scan of every watched token |
| `TELEGRAM_*` | none | see Telegram below |

Logs never contain the RPC URL (it can carry a key); errors are cleaned of URLs.

## API

- `GET /v1/radar?chain=bsc&source=flap&limit=50&before=<id>`: confirmed launches, newest first, each with its scan status and summary. Page with `nextBefore`. Names and symbols are returned as the token set them: **escape them when rendering**.
- `GET /v1/radar/status?chain=bsc`: cursor, lag in blocks, heartbeat, item and scan-queue counts.

## Tests

`packages/indexer/test` runs on its own anvil chain with `fixtures/src/RadarEmitter.sol`, which emits the same events (same topic0) as the real sources: decoding (G2/G3 shape), restart from the cursor and a crash in the middle of a tick (G1), a reorg replayed with `evm_snapshot`/`evm_revert` (G4), a 200-token burst drained under the rate limit (G5).

## Watchlist and alerts (Day 8)

Watched tokens are checked on **confirmed** blocks only, so an alert is never taken back. Three detectors:

| Detector | Catches | How |
|---|---|---|
| Admin events | ownership transfer/renounce, pause/unpause, proxy upgrade, proxy admin change, roles granted/revoked, CAS20 policy change, CAS20 pause, last admin renounced, supply cap, multiplier | `eth_getLogs` on the watched tokens, admin event topics only |
| Admin calls | changes that emit **no event**: `setFees`, `setBlacklist`, `setMaxTx`, `mint`, … (the scanner's permission table), plus any unrecognised function called by the owner | every transaction in each new block (`getBlock` with transactions) sent to a watched token; only successful ones (receipt checked); arguments decoded |
| Re-scan diff | the result of a change: new active powers, selling now fails, buy/sell tax change ≥ 1 point, owner change, new notes | full `scan()` of the token after any event/call, and every `WATCH_RESCAN_MINUTES` (default 30) as a backstop for changes made through another contract |

A new token on the watchlist gets a baseline scan first: what is already there is not an alert. One action gives one alert: a call whose transaction also emitted an admin event is reported once, and an ownership event is not repeated by the diff.

Manage the list with the CLI or (admins only) the Telegram bot:

```bash
pnpm watch add 0x… "label"            # CHAIN=bsc-testnet for testnet
pnpm watch remove 0x…
pnpm watch list
```

Cost: the transaction scan reads every block in full (about 2 requests a second on mainnet). Turn it off with `WATCH_TX_SCAN=0` (events and re-scans still work). Measured 2026-12-18 on the public RPC with USDT and CAKE watched: the watcher stayed 17 blocks behind the head (15 confirmations + one poll).

## Telegram

| Env | |
|---|---|
| `TELEGRAM_BOT_TOKEN` | from @BotFather. Never logged: every log line passes through `redact()` |
| `TELEGRAM_CHAT_ID` | channel or group that receives alerts (the bot must be a member/admin) |
| `TELEGRAM_ADMIN_IDS` | comma-separated Telegram **user** ids allowed to use `/watch`, `/unwatch`, `/list` |

Messages use HTML mode. Every untrusted string (token name, symbol, label, decoded arguments) is cleaned: control and right-to-left override characters removed, `& < > "` escaped, length capped. The only links are explorer links built from validated addresses and transaction hashes. Link previews are off. Sends are spaced (≥1.1 s); a 429 waits `retry_after`; a failed alert is retried up to 5 times. The bot never asks for a wallet, key or signature.

API: `GET /v1/alerts?chain=bsc&token=0x…&limit=50&before=<id>` and `GET /v1/watch?chain=bsc` (read-only; there is no write endpoint).
