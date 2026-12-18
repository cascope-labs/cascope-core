# CAScope API, SDK and CLI

All three return the same **AssetReport v1** (schema: [`schemas/asset-report.v1.json`](../schemas/asset-report.v1.json), generated from `packages/core/src/report.ts` with `pnpm schema`). Everything is read-only: no wallet, no signatures, nothing sent.

## REST API (`packages/api`)

| Endpoint | Returns |
|---|---|
| `GET /v1/scan/:address` | `AssetReport`. Header `x-cache: hit\|miss` |
| `GET /v1/scan/:address?chain=bsc-testnet` | the same on chain 97 (when the server enables it) |
| `GET /v1/health` | `{ ok: true, chains: ["bsc"] }` |

Errors are always `{ "error": { "code", "message" } }`:

| Status | code | When |
|---|---|---|
| 400 | `invalid_address`, `unknown_chain` | bad input |
| 404 | `not_contract` | no code at the address (a wallet, or nothing deployed) |
| 422 | `not_token` | a contract without `totalSupply()` |
| 429 | `rate_limited` | per-IP limit hit (`Retry-After` header) |
| 502 | `rpc` | the chain RPC failed. The RPC URL and stack never leave the server |
| 503 | `busy` | too many scans queued |

Behaviour: results are cached per chain + address (default 60 s). Concurrent requests for the same token share one scan. At most 4 scans run at once, and up to 50 wait in a queue. The address is the only input (no user-supplied RPC URLs).

### Run it

```bash
pnpm api        # dev (tsx), or: pnpm -r build && node packages/api/dist/main.js
```

| Env | Default | Meaning |
|---|---|---|
| `BSC_RPC_URL` | public RPC | mainnet RPC (use a paid one in production) |
| `ENABLE_TESTNET` / `BSC_TESTNET_RPC_URL` | off | also serve `?chain=bsc-testnet` |
| `ETHERSCAN_API_KEY` | none | verified source + creator (improves the reversible-renounce check) |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | bind address. Keep localhost and put a TLS reverse proxy in front |
| `TRUST_PROXY` | off | `1` = take the client IP from the last `X-Forwarded-For` entry (only behind exactly one proxy of your own) |
| `CACHE_TTL_SECONDS` | 60 | |
| `RATE_LIMIT_PER_MINUTE` | 30 | per client IP, all `/v1/*` requests |
| `MAX_CONCURRENT_SCANS` | 4 | |
| `CORS_ORIGIN` | none | e.g. the website origin |

## SDK (`@cascope/sdk`)

```ts
import { CascopeClient, formatReport } from "@cascope/sdk";

const cascope = new CascopeClient({ baseUrl: "https://<your-api>" });
const report = await cascope.scan("0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82");
console.log(report.permissions.filter((p) => p.present === "yes"));
console.log(formatReport(report));
```

Errors throw `CascopeApiError` with `status` and `code` (table above). For a local scan without an API, use `scan()` from `@cascope/core`.

## CLI

```bash
cascope scan <address>                 # local scan against BSC_RPC_URL (public RPC by default)
cascope scan <address> --json          # full AssetReport
cascope scan <address> --api <url>     # through a CAScope API
cascope scan <address> --testnet       # chain 97
cascope scan <address> --no-sim        # skip the trade simulation
cascope doctor                         # check your RPC
```

Exit codes: `0` ok, `2` scan error (bad address, not a token, RPC), `1` usage or other error. Inside this repo: `pnpm scan <address>`.

Timing on the public RPC (2026-12-17, full scan with simulation, including CLI start-up): 1.2–2.2 s for CAKE, USDT, BUSD and two Flap tokens.

## Radar, grouped by token

`GET /v1/radar/tokens?chain=bsc&limit=50&before=<firstId>` returns one row per token, newest first. A launch and its
PancakeSwap pool are `sightings` of the same token. `cursor` continues the list live through the stream.

`GET /v1/radar/stream?chain=bsc&after=<cursor>` is a server-sent event stream. A `token` event carries the whole row
whenever a token is first seen, gets a pool, or finishes its scan. Reconnects resume from `Last-Event-ID`.
At most 200 streams are open at once, 10 per client IP; more get 503.

`WEB_PROXY_SECRET` (16+ characters): requests carrying it in `x-cascope-proxy` are rate-limited by their
`X-Forwarded-For` client IP. Set the same value on the website's server only.

## Name flags

`impersonation`: the name or symbol matches a well-known BNB Chain token (look-alike letters included) at another address.
`hidden_chars`: the name or symbol contains invisible or text-direction characters.
