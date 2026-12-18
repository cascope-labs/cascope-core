import { existsSync } from "node:fs";
import { type ChainKey, makeClient } from "@cascope/core";
import { RadarStore } from "@cascope/indexer";
import { serve } from "@hono/node-server";
import type { PublicClient } from "viem";
import { createApp } from "./app.js";

const env = process.env;
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

const clients: Partial<Record<ChainKey, PublicClient>> = {
  bsc: makeClient("bsc", env.BSC_RPC_URL),
};
if (env.ENABLE_TESTNET === "1")
  clients["bsc-testnet"] = makeClient("bsc-testnet", env.BSC_TESTNET_RPC_URL);

// The Radar database is written by the indexer process (pnpm indexer); the API only reads it.
const radarDb = env.RADAR_DB ?? "data/radar.db";
const radar = existsSync(radarDb) ? new RadarStore(radarDb, { readOnly: true }) : undefined;
if (!radar) console.log(`radar: ${radarDb} not found, /v1/radar disabled`);

const app = createApp({
  radar,
  clients,
  scanOptions: () => ({ explorerApiKey: env.ETHERSCAN_API_KEY }),
  cacheTtlMs: num(env.CACHE_TTL_SECONDS, 60) * 1000,
  rateLimitPerMinute: num(env.RATE_LIMIT_PER_MINUTE, 30),
  maxConcurrentScans: num(env.MAX_CONCURRENT_SCANS, 4),
  trustProxy: env.TRUST_PROXY === "1",
  proxySecret:
    env.WEB_PROXY_SECRET && env.WEB_PROXY_SECRET.length >= 16 ? env.WEB_PROXY_SECRET : undefined,
  corsOrigin: env.CORS_ORIGIN,
});

// Bind to localhost by default: put a TLS reverse proxy in front (smoke J3).
const port = num(env.PORT, 8787);
const hostname = env.HOST ?? "127.0.0.1";
serve({ fetch: app.fetch, port, hostname }, () =>
  console.log(
    `cascope api on http://${hostname}:${port}  chains: ${Object.keys(clients).join(", ")}`,
  ),
);
