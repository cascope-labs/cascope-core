# cascope-core

**See beyond the token.** The engine behind CAScope: it reads what a BNB Chain token *can do* (owner powers, proxy upgrades, mint, pause, blacklist, fee changes, and the CAS20 issuer roles) and simulates buys, sells and transfers before anyone signs.

> 🚧 Early development (Day 1 of the MVP). Nothing here is ready for production use.

## Packages

| Package | What |
|---|---|
| `@cascope/core` | `scan()`: ownership, proxy, permissions with access probes, reversible-renounce check, trade simulation (Flap curve + PancakeSwap V2), liquidity, known holders. See [docs/scanner.md](docs/scanner.md) |
| `@cascope/api` | REST API with cache, per-IP rate limit and a scan queue. See [docs/api.md](docs/api.md) |
| `@cascope/sdk` | API client, report formatter and the `cascope` CLI |
| `@cascope/cas20` | planned (research in [`cas20-research`](https://github.com/cascope-labs/cas20-research)) |
| `@cascope/indexer` | Radar: new tokens from Flap, four.meme, PancakeSwap V2/V3 and CAS20, reorg-safe, auto-scanned, served at `/v1/radar`. See [docs/radar.md](docs/radar.md) |
| `fixtures/` | Foundry fixture tokens (8 bad + 3 clean) used to test the scanner. See [fixtures/README.md](fixtures/README.md) |

Report format: [`schemas/asset-report.v1.json`](schemas/asset-report.v1.json).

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

Requires Node 22, pnpm 12, and [Foundry](https://book.getfoundry.sh/) (`anvil`) for simulation.

## What a scan is not

A scan shows what code and roles **allow**, not what an owner will do. "Not detected" never means "safe". See [docs](docs/) for how each check works and its limits.

## License

MIT
