import { timingSafeEqual } from "node:crypto";
import {
  type AssetReport,
  CHAINS,
  type ChainKey,
  ScanError,
  type ScanOptions,
  parseAddress,
  scan,
} from "@cascope/core";
import type { RadarStore } from "@cascope/indexer";
import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { PublicClient } from "viem";
import { BusyError, RateLimiter, Semaphore, TtlCache, forwardedIp, ipKey } from "./limits.js";

export interface ApiConfig {
  /** One client per chain this API serves. Chains without a client return 400. */
  clients: Partial<Record<ChainKey, PublicClient>>;
  scanOptions?: (chain: ChainKey) => ScanOptions;
  cacheTtlMs?: number;
  rateLimitPerMinute?: number;
  maxConcurrentScans?: number;
  maxQueuedScans?: number;
  /** Use the last X-Forwarded-For entry as the client IP (only behind your own reverse proxy). */
  trustProxy?: boolean;
  /**
   * Shared secret of our own website server. A request carrying it in `x-cascope-proxy` is
   * rate-limited by its X-Forwarded-For client IP instead of the web server's IP.
   */
  proxySecret?: string;
  /** Open /v1/radar/stream connections allowed at once (default 200). */
  maxStreams?: number;
  /** Open streams allowed per client IP (default 10), so one visitor can't take them all. */
  maxStreamsPerIp?: number;
  /** How often a stream checks the database for new tokens (default 1500 ms). */
  streamPollMs?: number;
  corsOrigin?: string;
  /** Injectable for tests. */
  scanFn?: typeof scan;
  /** Radar feed (read-only view of the indexer's database). Absent = /v1/radar returns 404. */
  radar?: RadarStore;
}

type ErrorCode =
  | "invalid_address"
  | "unknown_chain"
  | "not_contract"
  | "not_token"
  | "rpc"
  | "rate_limited"
  | "busy"
  | "not_found"
  | "internal";
const STATUS: Record<ErrorCode, 400 | 404 | 422 | 429 | 500 | 502 | 503> = {
  invalid_address: 400,
  unknown_chain: 400,
  not_contract: 404,
  not_found: 404,
  not_token: 422,
  rate_limited: 429,
  internal: 500,
  rpc: 502,
  busy: 503,
};
const MESSAGES: Partial<Record<ErrorCode, string>> = {
  rpc: "The chain RPC failed or timed out. Try again shortly.",
  busy: "Too many scans in progress. Try again shortly.",
  internal: "Internal error.",
};

const body = (code: ErrorCode, message?: string) => ({
  error: { code, message: message ?? MESSAGES[code] ?? code },
});

export function createApp(cfg: ApiConfig): Hono {
  const app = new Hono();
  const cache = new TtlCache<AssetReport>(cfg.cacheTtlMs ?? 60_000);
  const limiter = new RateLimiter(cfg.rateLimitPerMinute ?? 30);
  const sem = new Semaphore(cfg.maxConcurrentScans ?? 4, cfg.maxQueuedScans ?? 50);
  const inflight = new Map<string, Promise<AssetReport>>();
  const scanFn = cfg.scanFn ?? scan;
  const chains = Object.keys(cfg.clients) as ChainKey[];
  const secret = cfg.proxySecret ? Buffer.from(cfg.proxySecret) : null;
  const fromOurProxy = (h: string | undefined) => {
    if (!secret || !h) return false;
    const b = Buffer.from(h);
    return b.length === secret.length && timingSafeEqual(b, secret);
  };
  let streams = 0;
  const streamsByIp = new Map<string, number>();
  const clientKey = (c: Context) => {
    const trusted = cfg.trustProxy || fromOurProxy(c.req.header("x-cascope-proxy"));
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
    return ipKey(
      (trusted ? forwardedIp(c.req.header("x-forwarded-for")) : null) ??
        env?.incoming?.socket?.remoteAddress ??
        "unknown",
    );
  };
  // Status needs the chain head: one RPC call per few seconds, however many people ask.
  const heads = new TtlCache<Promise<bigint | null>>(5_000);

  app.use("*", async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("cache-control", "no-store");
    if (cfg.corsOrigin) c.header("access-control-allow-origin", cfg.corsOrigin);
  });

  app.use("/v1/*", async (c, next) => {
    const wait = limiter.take(clientKey(c));
    if (wait > 0) {
      c.header("retry-after", String(wait));
      return c.json(body("rate_limited", `Rate limit reached. Retry in ${wait}s.`), 429);
    }
    await next();
  });

  app.get("/v1/health", (c) => c.json({ ok: true, chains }));

  app.get("/v1/scan/:address", async (c) => {
    const chain = (c.req.query("chain") ?? "bsc") as ChainKey;
    const client = cfg.clients[chain];
    if (!client)
      return c.json(body("unknown_chain", `Unknown chain. Use one of: ${chains.join(", ")}.`), 400);
    const parsed = parseAddress(c.req.param("address"));
    if (!parsed.ok)
      return c.json(body("invalid_address", `Not a valid address (${parsed.reason}).`), 400);

    const key = `${chain}:${parsed.address}`;
    const hit = cache.get(key);
    if (hit) {
      c.header("x-cache", "hit");
      return c.json(hit);
    }
    try {
      let p = inflight.get(key);
      if (!p) {
        p = sem
          .run(() => scanFn(client, parsed.address, cfg.scanOptions?.(chain) ?? {}))
          .finally(() => inflight.delete(key));
        inflight.set(key, p);
      }
      const report = await p;
      cache.set(key, report);
      c.header("x-cache", "miss");
      return c.json(report);
    } catch (e) {
      if (e instanceof BusyError) return c.json(body("busy"), 503);
      if (e instanceof ScanError) {
        // RPC errors can contain the RPC URL (with its key): never pass them through.
        return e.code === "rpc"
          ? c.json(body("rpc"), 502)
          : c.json(body(e.code, e.message), STATUS[e.code]);
      }
      // Unknown failures are almost always the RPC (timeouts, HTTP errors). Log server-side only.
      console.error("[scan]", key, e instanceof Error ? e.message.slice(0, 300) : e);
      return c.json(body("rpc"), 502);
    }
  });

  const radarChain = (q: string | undefined) => {
    const key = (q ?? "bsc") as ChainKey;
    return key in CHAINS ? CHAINS[key].id : null;
  };

  app.get("/v1/radar", (c) => {
    if (!cfg.radar)
      return c.json(body("not_found", "The Radar is not enabled on this server."), 404);
    const chainId = radarChain(c.req.query("chain"));
    if (chainId === null) return c.json(body("unknown_chain", "Unknown chain."), 400);
    const limit = Number(c.req.query("limit") ?? 50);
    const before = Number(c.req.query("before") ?? 0);
    const source = c.req.query("source");
    if (
      !Number.isInteger(limit) ||
      !Number.isInteger(before) ||
      (source && !/^[a-z0-9-]{1,20}$/.test(source))
    )
      return c.json(
        body("invalid_address", "Bad query: limit/before must be integers, source a source id."),
        400,
      );
    const items = cfg.radar.listItems(chainId, { limit, before: before || undefined, source });
    return c.json({ items, nextBefore: items.length ? items[items.length - 1]?.id : null });
  });

  app.get("/v1/radar/tokens", (c) => {
    if (!cfg.radar)
      return c.json(body("not_found", "The Radar is not enabled on this server."), 404);
    const chainId = radarChain(c.req.query("chain"));
    if (chainId === null) return c.json(body("unknown_chain", "Unknown chain."), 400);
    const limit = Number(c.req.query("limit") ?? 50);
    const before = Number(c.req.query("before") ?? 0);
    if (!Number.isInteger(limit) || !Number.isInteger(before))
      return c.json(body("invalid_address", "Bad query: limit/before must be integers."), 400);
    const tokens = cfg.radar.listTokens(chainId, { limit, before: before || undefined });
    return c.json({
      tokens,
      nextBefore: tokens.length ? tokens[tokens.length - 1]?.firstId : null,
      // Pass to /v1/radar/stream?after= to continue live from this page without gaps.
      cursor: cfg.radar.maxConfirmedId(chainId),
    });
  });

  /**
   * Server-sent events: `token` events carry a full RadarToken whenever a token is first seen,
   * gets another pool, or finishes its scan. Event ids are cursors, so a reconnecting browser
   * (Last-Event-ID) misses nothing. Comments every 15 s keep proxies from closing idle streams.
   */
  app.get("/v1/radar/stream", (c) => {
    const radar = cfg.radar;
    if (!radar) return c.json(body("not_found", "The Radar is not enabled on this server."), 404);
    const chainId = radarChain(c.req.query("chain"));
    if (chainId === null) return c.json(body("unknown_chain", "Unknown chain."), 400);
    const ip = clientKey(c);
    if (
      streams >= (cfg.maxStreams ?? 200) ||
      (streamsByIp.get(ip) ?? 0) >= (cfg.maxStreamsPerIp ?? 10)
    )
      return c.json(body("busy", "Too many open streams. Close one or try again shortly."), 503);

    // Cursor "<item id>.<scan finish ms>", from Last-Event-ID or ?after= (an item id).
    const raw = c.req.header("last-event-id") ?? c.req.query("after") ?? "";
    const m = /^(\d{1,15})(?:\.(\d{1,15}))?$/.exec(raw);
    const newest = radar.maxConfirmedId(chainId);
    let after = m ? Math.min(Number(m[1]), newest) : newest;
    // Scan results from a long disconnect are not replayed (their tokens reload with the page).
    const floor = Date.now() - 10 * 60_000;
    let scansSince = new Date(Math.max(m?.[2] ? Number(m[2]) : Date.now(), floor)).toISOString();
    const pollMs = cfg.streamPollMs ?? 1500;

    c.header("x-accel-buffering", "no");
    return streamSSE(c, async (stream) => {
      streams++;
      streamsByIp.set(ip, (streamsByIp.get(ip) ?? 0) + 1);
      let open = true;
      stream.onAbort(() => {
        open = false;
      });
      try {
        await stream.writeSSE({ event: "ready", data: JSON.stringify({ after }), retry: 3000 });
        let quietSince = Date.now();
        while (open) {
          const changed = new Map<string, unknown>();
          const done = radar.scansFinishedSince(chainId, scansSince);
          for (const t of done.tokens) changed.set(t.token, t);
          scansSince = done.until;
          for (const t of radar.tokensAfter(chainId, after)) {
            after = Math.max(after, t.lastId);
            changed.set(t.token, t);
          }
          const id = `${after}.${Date.parse(scansSince)}`;
          for (const t of changed.values()) {
            await stream.writeSSE({ event: "token", id, data: JSON.stringify(t) });
          }
          if (changed.size) quietSince = Date.now();
          else if (Date.now() - quietSince > 15_000) {
            await stream.write(": keepalive\n\n");
            quietSince = Date.now();
          }
          await stream.sleep(pollMs);
        }
      } finally {
        streams--;
        const left = (streamsByIp.get(ip) ?? 1) - 1;
        if (left > 0) streamsByIp.set(ip, left);
        else streamsByIp.delete(ip);
      }
    });
  });

  app.get("/v1/radar/status", async (c) => {
    if (!cfg.radar)
      return c.json(body("not_found", "The Radar is not enabled on this server."), 404);
    const chainId = radarChain(c.req.query("chain"));
    if (chainId === null) return c.json(body("unknown_chain", "Unknown chain."), 400);
    const chainKey = (Object.keys(CHAINS) as ChainKey[]).find((k) => CHAINS[k].id === chainId);
    const client = chainKey ? cfg.clients[chainKey] : undefined;
    const cursor = cfg.radar.getCursor(chainId);
    let headP = heads.get(String(chainId));
    if (!headP) {
      headP = client ? client.getBlockNumber().catch(() => null) : Promise.resolve(null);
      heads.set(String(chainId), headP);
    }
    const head = await headP;
    return c.json({
      chainId,
      cursor: cursor?.toString() ?? null,
      lagBlocks: head !== null && cursor !== null ? Number(head - cursor) : null,
      heartbeat: cfg.radar.getMeta(`heartbeat:${chainId}`),
      items: cfg.radar.counts(chainId),
      scans: cfg.radar.queueDepth(chainId),
    });
  });

  app.get("/v1/alerts", (c) => {
    if (!cfg.radar)
      return c.json(body("not_found", "The Radar is not enabled on this server."), 404);
    const chainId = radarChain(c.req.query("chain"));
    if (chainId === null) return c.json(body("unknown_chain", "Unknown chain."), 400);
    const limit = Number(c.req.query("limit") ?? 50);
    const before = Number(c.req.query("before") ?? 0);
    const tokenQ = c.req.query("token");
    const token = tokenQ ? parseAddress(tokenQ) : null;
    if (!Number.isInteger(limit) || !Number.isInteger(before) || (token && !token.ok))
      return c.json(
        body("invalid_address", "Bad query: limit/before must be integers, token an address."),
        400,
      );
    const alerts = cfg.radar.listAlerts(chainId, {
      limit,
      before: before || undefined,
      token: token?.ok ? token.address : undefined,
    });
    return c.json({ alerts, nextBefore: alerts.length ? alerts[alerts.length - 1]?.id : null });
  });

  app.get("/v1/watch", (c) => {
    if (!cfg.radar)
      return c.json(body("not_found", "The Radar is not enabled on this server."), 404);
    const chainId = radarChain(c.req.query("chain"));
    if (chainId === null) return c.json(body("unknown_chain", "Unknown chain."), 400);
    return c.json({ watched: cfg.radar.listWatch(chainId) });
  });

  app.notFound((c) => c.json(body("not_found", "No such endpoint."), 404));
  app.onError((e, c) => {
    console.error("[api]", e instanceof Error ? e.message.slice(0, 300) : e);
    return c.json(body("internal"), 500);
  });
  return app;
}
