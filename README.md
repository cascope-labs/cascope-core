# cascope-core

**See beyond the token.** The engine behind CAScope: it reads what a BNB Chain token *can do* (owner powers, proxy upgrades, mint, pause, blacklist, fee changes, and the CAS20 issuer roles) and simulates buys, sells and transfers before anyone signs.

> Early version. The report format is v1; package APIs can still change. Not audited.

```bash
git clone https://github.com/cascope-labs/cascope-core.git && cd cascope-core
pnpm install && pnpm build
pnpm cascope scan 0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82
```

It does: read owner powers with evidence, test who can call them, simulate a buy, transfer and sell, read CAS20 roles and policies, follow new launches, and alert when a watched token's permissions change.

It does not: send transactions, ask for a wallet, give a "safe" verdict, or audit code.

## Packages

| Package | What |
|---|---|
| `@cascope/core` | `scan()`: ownership, proxy, permissions with access probes, reversible-renounce check, trade simulation (Flap curve + PancakeSwap V2), liquidity, known holders. See [docs/scanner.md](docs/scanner.md) |
| `@cascope/api` | REST API with cache, per-IP rate limit and a scan queue. See [docs/api.md](docs/api.md) |
| `@cascope/sdk` | API client, report formatter and the `cascope` CLI. Not on npm yet. See [its README](packages/sdk/README.md) |
| `@cascope/indexer` | Radar: new tokens from Flap, four.meme, PancakeSwap V2/V3 and CAS20, reorg-safe, auto-scanned, served at `/v1/radar`. Also the watchlist, alerts and Telegram bot. See [docs/radar.md](docs/radar.md) |
| `fixtures/` | Foundry fixture tokens (9 bad + 3 clean) used to test the scanner. See [fixtures/README.md](fixtures/README.md) |

Report format: [`schemas/asset-report.v1.json`](schemas/asset-report.v1.json). Detection table: [`schemas/detectors.v1.json`](schemas/detectors.v1.json). Both are generated with `pnpm schema`.

## Develop

```bash
pnpm install
pnpm test        # unit tests
pnpm lint        # biome
pnpm probe       # probe your RPC (set BSC_RPC_URL) and local tools
pnpm scan 0x…    # scan a token (add --json for the full report)
pnpm api         # run the API on 127.0.0.1:8787
pnpm indexer     # run the Radar indexer (writes data/radar.db)
```

Requires Node 22 and pnpm 12. [Foundry](https://book.getfoundry.sh/) is only needed for the full test suite; scans use the RPC alone. Settings are environment variables, listed in [.env.example](.env.example).

## What a scan is not

A scan shows what code and roles **allow**, not what an owner will do. "Not detected" never means "safe". See [docs](docs/) for how each check works and its limits.

## License

MIT
