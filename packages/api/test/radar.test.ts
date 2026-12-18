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
