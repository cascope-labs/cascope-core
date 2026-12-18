import { RadarStore } from "@cascope/indexer";
import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

const fakeClient = { getBlockNumber: async () => 1_000n } as unknown as PublicClient;

function seeded() {
  const store = new RadarStore(":memory:");
  const add = (i: number, source: string, status: "pending" | "confirmed") =>
    store.insertItem(
      {
        chainId: 56,
        source,
        token: `0x${(0xa000 + i).toString(16).padStart(40, "0")}`,
        paired: null,
        pool: null,
        creator: null,
        name: `<img src=x onerror=alert(${i})>`,
        symbol: `T${i}`,
        blockNumber: BigInt(900 + i),
        blockHash: "0x01",
        txHash: `0x${i.toString(16).padStart(64, "0")}`,
        logIndex: 0,
      },
      status,
    );
  for (let i = 1; i <= 5; i++) add(i, i % 2 ? "flap" : "fourmeme", "confirmed");
  add(6, "flap", "pending");
  store.setCursor(56, 990n);
  store.enqueueScan(56, `0x${(0xa001).toString(16).padStart(40, "0")}`);
  store.claimScan(56);
  store.finishScan(56, `0x${(0xa001).toString(16).padStart(40, "0")}`, {
    summary: {
      standard: "bep20",
      name: "One",
      symbol: "ONE",
      powers: ["mint"],
      flags: ["powers"],
      venue: "flap-curve",
      buyOk: true,
      sellOk: true,
      buyTaxPct: 3,
      sellTaxPct: 3,
      line: "tax 3/3% · powers: mint",
    },
  });
  return store;
}

describe("/v1/radar", () => {
  const app = createApp({
    clients: { bsc: fakeClient },
    radar: seeded(),
    rateLimitPerMinute: 1000,
  });

  it("lists confirmed items newest first, with scan summaries, and pages", async () => {
    const r = await app.request("/v1/radar?limit=3");
    expect(r.status).toBe(200);
    const j = (await r.json()) as {
      items: { symbol: string; status: string; scan: unknown }[];
      nextBefore: number;
    };
    expect(j.items.map((i) => i.symbol)).toEqual(["T5", "T4", "T3"]); // pending T6 hidden
    const p2 = (await (await app.request(`/v1/radar?limit=3&before=${j.nextBefore}`)).json()) as {
      items: { symbol: string; scan: { summary: { line: string } } | null }[];
    };
    expect(p2.items.map((i) => i.symbol)).toEqual(["T2", "T1"]);
    expect(p2.items[1]?.scan?.summary.line).toBe("tax 3/3% · powers: mint");
  });

  it("filters by source and returns names as plain JSON data", async () => {
    const r = await app.request("/v1/radar?source=fourmeme");
    const j = (await r.json()) as { items: { source: string; name: string }[] };
    expect(j.items.every((i) => i.source === "fourmeme")).toBe(true);
    expect(r.headers.get("content-type")).toMatch(/application\/json/);
    expect(j.items[0]?.name).toBe("<img src=x onerror=alert(4)>"); // escaping is the renderer's job
  });

  it("rejects bad queries", async () => {
    expect((await app.request("/v1/radar?limit=abc")).status).toBe(400);
    expect((await app.request("/v1/radar?source=x';drop")).status).toBe(400);
    expect((await app.request("/v1/radar?chain=eth")).status).toBe(400);
  });

  it("status shows lag, counts and the scan queue", async () => {
    const j = await (await app.request("/v1/radar/status")).json();
    expect(j).toMatchObject({
      chainId: 56,
      cursor: "990",
      lagBlocks: 10,
      items: { confirmed: 5, pending: 1 },
      scans: { done: 1, queued: 0 },
    });
  });

  it("404 when the radar is not enabled", async () => {
    const off = createApp({ clients: { bsc: fakeClient } });
    expect((await off.request("/v1/radar")).status).toBe(404);
  });
});

describe("/v1/alerts and /v1/watch", () => {
  const store = new RadarStore(":memory:");
  const token = "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82";
  store.addWatch(56, token, "CAKE", "test");
  for (let i = 0; i < 3; i++)
    store.insertAlert({
      chainId: 56,
      token,
      kind: "owner_changed",
      severity: "high",
      title: `alert ${i}`,
      detail: ["x"],
      blockNumber: BigInt(i),
      txHash: `0x${i.toString(16).padStart(64, "0")}`,
      logIndex: 0,
    });
  const app = createApp({ clients: { bsc: fakeClient }, radar: store, rateLimitPerMinute: 1000 });

  it("lists alerts newest first, by token, with paging", async () => {
    const j = (await (
      await app.request(`/v1/alerts?token=${token.toLowerCase()}&limit=2`)
    ).json()) as {
      alerts: { title: string; label: string }[];
      nextBefore: number;
    };
    expect(j.alerts.map((a) => a.title)).toEqual(["alert 2", "alert 1"]);
    expect(j.alerts[0]?.label).toBe("CAKE");
    const p2 = (await (await app.request(`/v1/alerts?before=${j.nextBefore}`)).json()) as {
      alerts: unknown[];
    };
    expect(p2.alerts).toHaveLength(1);
    expect((await app.request("/v1/alerts?token=nope")).status).toBe(400);
  });

  it("lists the watchlist (read-only: there is no write endpoint)", async () => {
    const j = (await (await app.request("/v1/watch")).json()) as { watched: { token: string }[] };
    expect(j.watched.map((w) => w.token)).toEqual([token]);
    expect((await app.request("/v1/watch", { method: "POST" })).status).toBe(404);
  });
});

describe("/v1/radar/tokens and /v1/radar/stream", () => {
  const T = (n: number) => `0x${(0xb000 + n).toString(16).padStart(40, "0")}`;
  const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
  let log = 0;
  const add = (
    n: number,
    source: string,
    pool = false,
    status: "confirmed" | "pending" = "confirmed",
  ) =>
    store.insertItem(
      {
        chainId: 56,
        source,
        token: T(n),
        paired: pool ? WBNB : null,
        pool: pool ? T(900 + n) : null,
        creator: pool ? null : T(800),
        name: pool ? null : `Token ${n}`,
        symbol: pool ? null : `TK${n}`,
        blockNumber: BigInt(100 + n),
        blockHash: "0x01",
        txHash: `0x${(++log).toString(16).padStart(64, "0")}`,
        logIndex: 0,
      },
      status,
    );
  const store = new RadarStore(":memory:");
  add(1, "flap");
  add(1, "pancake-v2", true); // Flap launch graduates: same token, now with a pool
  add(2, "fourmeme");
  add(3, "pancake-v3", true); // pool only, no launch event
  add(4, "flap", false, "pending");
  const app = createApp({
    clients: { bsc: fakeClient },
    radar: store,
    rateLimitPerMinute: 1000,
    streamPollMs: 20,
  });

  type Tok = {
    token: string;
    symbol: string | null;
    sightings: { source: string }[];
    scan: unknown;
  };

  it("groups a launch and its pool into one token, newest first, and pages", async () => {
    const j = (await (await app.request("/v1/radar/tokens?limit=2")).json()) as {
      tokens: Tok[];
      nextBefore: number;
      cursor: number;
    };
    expect(j.tokens.map((t) => t.token)).toEqual([T(3), T(2)]);
    expect(j.cursor).toBe(store.maxConfirmedId(56));
    const p2 = (await (await app.request(`/v1/radar/tokens?before=${j.nextBefore}`)).json()) as {
      tokens: Tok[];
    };
    expect(p2.tokens).toHaveLength(1);
    expect(p2.tokens[0]?.symbol).toBe("TK1");
    expect(p2.tokens[0]?.sightings.map((s) => s.source)).toEqual(["flap", "pancake-v2"]);
  });

  /** Read SSE events until `n` token events arrive (or 3 s pass), then hang up. */
  async function events(res: Response, n: number) {
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const dec = new TextDecoder();
    let buf = "";
    const out: { event: string; id?: string; data: unknown }[] = [];
    const deadline = Date.now() + 3000;
    while (out.filter((e) => e.event === "token").length < n && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      let i = buf.indexOf("\n\n");
      while (i >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const f = Object.fromEntries(
          block
            .split("\n")
            .filter((l) => l && !l.startsWith(":"))
            .map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]),
        );
        if (f.event) out.push({ event: f.event, id: f.id, data: JSON.parse(f.data ?? "null") });
        i = buf.indexOf("\n\n");
      }
    }
    await reader.cancel();
    return out;
  }

  it("streams new tokens, pool additions and finished scans; reconnect resumes from Last-Event-ID", async () => {
    const res = await app.request("/v1/radar/stream");
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    setTimeout(() => {
      add(5, "flap");
      add(2, "pancake-v2", true); // four.meme token gets its pool
      store.enqueueScan(56, T(3));
      store.claimScan(56);
      store.finishScan(56, T(3), { error: "rpc timeout" });
    }, 60);
    const got = await events(res, 3);
    expect(got[0]?.event).toBe("ready");
    const toks = got.filter((e) => e.event === "token").map((e) => e.data as Tok);
    expect(toks.map((t) => t.token).sort()).toEqual([T(2), T(3), T(5)].sort());
    expect(toks.find((t) => t.token === T(2))?.sightings).toHaveLength(2);
    expect(toks.find((t) => t.token === T(3))?.scan).toMatchObject({ status: "error" });

    // Missed while disconnected: delivered on reconnect with the last event id.
    const lastId = got.filter((e) => e.id).at(-1)?.id as string;
    add(6, "fourmeme");
    const again = await events(
      await app.request("/v1/radar/stream", { headers: { "last-event-id": lastId } }),
      1,
    );
    const resumed = again.filter((e) => e.event === "token").map((e) => (e.data as Tok).token);
    expect(resumed).toEqual([T(6)]);
  });

  it("caps open streams", async () => {
    const one = createApp({
      clients: { bsc: fakeClient },
      radar: store,
      maxStreams: 1,
      streamPollMs: 20,
    });
    const first = await one.request("/v1/radar/stream");
    const reader = (first.body as ReadableStream).getReader();
    await reader.read(); // stream is open once the first event is written
    expect((await one.request("/v1/radar/stream")).status).toBe(503);
    await reader.cancel();
  });

  it("caps streams per client, so one visitor can't take every slot", async () => {
    const secret = "s3cret-s3cret-s3cret";
    const a = createApp({
      clients: { bsc: fakeClient },
      radar: store,
      maxStreamsPerIp: 1,
      streamPollMs: 20,
      proxySecret: secret,
    });
    const get = (xff: string) =>
      a.request("/v1/radar/stream", {
        headers: { "x-cascope-proxy": secret, "x-forwarded-for": xff },
      });
    const r1 = ((await get("1.1.1.1")).body as ReadableStream).getReader();
    await r1.read();
    expect((await get("9.9.9.9, 1.1.1.1")).status).toBe(503); // faked first entry is ignored
    const other = await get("2.2.2.2");
    expect(other.status).toBe(200);
    await other.body?.cancel();
    await r1.cancel();
    await new Promise((r) => setTimeout(r, 80));
    const again = await get("1.1.1.1"); // slot is freed
    expect(again.status).toBe(200);
    await again.body?.cancel();
  });
});

describe("rate limit behind our own web server", () => {
  const app = createApp({
    clients: { bsc: fakeClient },
    rateLimitPerMinute: 1,
    proxySecret: "s3cret-s3cret-s3cret",
  });
  const req = (ip: string, secret?: string) =>
    app.request("/v1/health", {
      headers: { "x-forwarded-for": ip, ...(secret ? { "x-cascope-proxy": secret } : {}) },
    });

  it("limits each visitor separately only when the proxy secret matches", async () => {
    expect((await req("1.1.1.1", "s3cret-s3cret-s3cret")).status).toBe(200);
    expect((await req("2.2.2.2", "s3cret-s3cret-s3cret")).status).toBe(200);
    expect((await req("1.1.1.1", "s3cret-s3cret-s3cret")).status).toBe(429);
    // Without (or with a wrong) secret, X-Forwarded-For is ignored: all share one bucket.
    expect((await req("3.3.3.3", "wrong")).status).toBe(200);
    expect((await req("4.4.4.4")).status).toBe(429);
  });
});
