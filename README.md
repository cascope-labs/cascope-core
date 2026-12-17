# cascope-core

**See beyond the token.** The engine behind CAScope: it reads what a BNB Chain token *can do* (owner powers, proxy upgrades, mint, pause, blacklist, fee changes, and the CAS20 issuer roles) and simulates buys, sells and transfers before anyone signs.

> 🚧 Early development (Day 1 of the MVP). Nothing here is ready for production use.

## Packages

| Package | Status |
|---|---|
| `@cascope/core` | chain config, address validation, launch sources, RPC probe |
| `fixtures/` | Foundry fixture tokens (8 bad + 3 clean) used to test the scanner. See [fixtures/README.md](fixtures/README.md) |
| `@cascope/simulator` | planned |
| `@cascope/cas20` | planned (research in [`cas20-research`](https://github.com/cascope-labs/cas20-research)) |
| `@cascope/indexer` | planned |
| `@cascope/api` | planned |

## Develop

```bash
pnpm install
pnpm test        # unit tests
pnpm lint        # biome
pnpm probe       # probe your RPC (set BSC_RPC_URL) and local tools
```

Requires Node 18.18+ (20+ recommended), pnpm 12, and [Foundry](https://book.getfoundry.sh/) (`anvil`) for simulation.

## What a scan is not

A scan shows what code and roles **allow**, not what an owner will do. "Not detected" never means "safe". See [docs](docs/) for how each check works and its limits.

## License

MIT
