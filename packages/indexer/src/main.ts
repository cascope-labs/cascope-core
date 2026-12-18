import { CHAINS, type ChainKey, makeClient } from "@cascope/core";
import { AutoScanner } from "./autoscan.js";
import { RadarStore } from "./db.js";
import { Indexer, safeError } from "./indexer.js";
import { radarSources } from "./sources.js";
import { TelegramBot, redact } from "./telegram.js";
import { Watcher } from "./watch.js";

const env = process.env;
const chain = (env.CHAIN ?? "bsc") as ChainKey;
if (!(chain in CHAINS)) throw new Error(`CHAIN must be bsc or bsc-testnet, got ${chain}`);
const chainId = CHAINS[chain].id as 56 | 97;
const rpc = chain === "bsc" ? env.BSC_RPC_URL : env.BSC_TESTNET_RPC_URL;
const num = (v: string | undefined, d: number) => (v ? Number(v) : d);
const tgToken = env.TELEGRAM_BOT_TOKEN ?? "";
const log = (m: string) =>
  console.log(`${new Date().toISOString()} [radar ${chain}] ${redact(m, tgToken)}`);

const store = new RadarStore(env.RADAR_DB ?? "data/radar.db");
const client = makeClient(chain, rpc);
const indexer = new Indexer(client, store, chainId, {
  sources: radarSources(chainId),
  confirmations: num(env.CONFIRMATIONS, 15),
  startBlock: env.START_BLOCK ? BigInt(env.START_BLOCK) : undefined,
  chunk: num(env.LOG_CHUNK, 2000),
  log,
});
const scanner = new AutoScanner(client, store, chainId, {
  concurrency: num(env.SCAN_CONCURRENCY, 2),
  perMinute: num(env.SCANS_PER_MINUTE, 30),
  scanOptions: { explorerApiKey: env.ETHERSCAN_API_KEY },
  log,
});

const watcher = new Watcher(client, store, chainId, {
  confirmations: num(env.CONFIRMATIONS, 15),
  txScan: env.WATCH_TX_SCAN !== "0",
  rescanMs: num(env.WATCH_RESCAN_MINUTES, 30) * 60_000,
  scanOptions: { explorerApiKey: env.ETHERSCAN_API_KEY },
  log,
});
const bot =
  tgToken && env.TELEGRAM_CHAT_ID
    ? new TelegramBot(store, {
        token: tgToken,
        chatId: env.TELEGRAM_CHAT_ID,
        adminIds: (env.TELEGRAM_ADMIN_IDS ?? "").split(",").filter(Boolean),
        log,
      })
    : null;
if (!bot)
  log("telegram: TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set, alerts stay in the database");

const ctl = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    log(`${sig}: stopping`);
    ctl.abort();
  });
process.on("unhandledRejection", (e) => log(`unhandled: ${safeError(e)}`));

// Never log the RPC URL (it can carry an API key).
log(
  `start: ${rpc ? "custom RPC" : "public RPC"}, db ${env.RADAR_DB ?? "data/radar.db"}, cursor ${store.getCursor(chainId) ?? "none"}`,
);
const status = setInterval(
  () => {
    const q = store.queueDepth(chainId);
    store.setMeta(`heartbeat:${chainId}`, new Date().toISOString());
    log(
      `queue ${q.queued} queued, ${q.running} running, ${q.done} done, ${q.error} errors; rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`,
    );
  },
  num(env.STATUS_EVERY_MS, 60_000),
);
await Promise.all([
  indexer.run(ctl.signal, num(env.POLL_MS, 2000)),
  scanner.run(ctl.signal),
  watcher.run(ctl.signal, num(env.POLL_MS, 2000)),
  bot?.run(ctl.signal),
]);
clearInterval(status);
store.close(); // every write is already committed; scans still running are re-queued on start
log("stopped");
// Open HTTP keep-alive sockets and in-flight scans would keep Node alive: exit explicitly.
process.exit(0);
