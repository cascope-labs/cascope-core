import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssetReport, BSC } from "@cascope/core";
import { type Address, getAddress } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AutoScanner } from "../src/autoscan.js";
import { RadarStore } from "../src/db.js";
import { Indexer } from "../src/indexer.js";
import { radarSources } from "../src/sources.js";
import { foundryAvailable, startAnvil } from "./chain.js";

const CHAIN = 31337;
const ok = foundryAvailable();
let chain: Awaited<ReturnType<typeof startAnvil>>;
let CLEAN1: Address;
let HIDDENMINT: Address;
const dir = mkdtempSync(join(tmpdir(), "cascope-radar-"));
let dbN = 0;
const newDb = () => join(dir, `radar-${++dbN}.db`);

beforeAll(async () => {
  if (!ok) return;
  chain = await startAnvil();
  CLEAN1 = await chain.deploy("Clean.sol", "Clean1");
  HIDDENMINT = await chain.deploy("Bad.sol", "HiddenMint");
});
afterAll(() => chain?.stop());

/** Every source points at the emitter, with mainnet decoding (quotes = WBNB, USDT...). */
const sources = () =>
  radarSources(56, {
    flap: chain.emitter,
    fourmeme: chain.emitter,
    "pancake-v2": chain.emitter,
    "pancake-v3": chain.emitter,
    cas20: chain.emitter,
  }).filter((s) => s.id !== "cas20");

async function freshIndexer(path: string, confirmations: number) {
  const store = new RadarStore(path);
  const head = await chain.client.getBlockNumber();
  const idx = new Indexer(chain.client, store, CHAIN, {
    sources: sources(),
    confirmations,
    startBlock: head + 1n,
    chunk: 50,
    headMargin: 0,
  });
  return { store, idx };
}

describe.skipIf(!ok)("Radar indexer on anvil", () => {
  it("decodes Flap, four.meme and Pancake launches; skips quote/quote pools", async () => {
    const { store, idx } = await freshIndexer(newDb(), 0);
    await idx.tick(); // set the cursor
    const pair = getAddress("0x00000000000000000000000000000000000a0001");
    await chain.emit("flap", [CLEAN1, "Clean <b>One</b>", "CLN"]);
    await chain.emit("four", [HIDDENMINT, "Mint", "MNT"]);
    await chain.emit("pairV2", [BSC.WBNB, CLEAN1, pair]);
    await chain.emit("poolV3", [BSC.WBNB, "0x55d398326f99059fF775485246999027B3197955", pair]);
    await idx.tick();
    const items = store.listItems(CHAIN).reverse();
    expect(items.map((i) => [i.source, i.token, i.status])).toEqual([
      ["flap", CLEAN1, "confirmed"],
      ["fourmeme", HIDDENMINT, "confirmed"],
      ["pancake-v2", CLEAN1, "confirmed"],
    ]);
    expect(items[0]).toMatchObject({ name: "Clean <b>One</b>", symbol: "CLN" });
    expect(items[2]).toMatchObject({ paired: BSC.WBNB, pool: pair });
    // CLEAN1 appears twice but is scanned once
    expect(store.queueDepth(CHAIN).queued).toBe(2);
    store.close();
  });

  it("G1 restarts from the stored cursor: no gaps, no duplicates", async () => {
    const path = newDb();
    let { store, idx } = await freshIndexer(path, 2);
    await idx.tick();
    await chain.emit("flap", [CLEAN1, "A", "A"]);
    await chain.mine(3);
    await idx.tick();
    const cursor1 = store.getCursor(CHAIN);
    store.close(); // process dies here

    await chain.emit("flap", [HIDDENMINT, "B", "B"]); // happens while we are down
    await chain.mine(3);
    store = new RadarStore(path);
    idx = new Indexer(chain.client, store, CHAIN, {
      sources: sources(),
      confirmations: 2,
      chunk: 50,
      headMargin: 0,
    });
    const r = await idx.tick();
    expect(r.cursor).toBeGreaterThan(cursor1 ?? 0n);
    await idx.tick();
    await idx.tick();
    const items = store.listItems(CHAIN);
    expect(items.map((i) => i.name).sort()).toEqual(["A", "B"]);
    expect(items.every((i) => i.status === "confirmed")).toBe(true);
    store.close();
  });

  it("G1 a crash inside a tick writes nothing (one transaction)", async () => {
    const { store, idx } = await freshIndexer(newDb(), 0);
    await idx.tick();
    const before = store.getCursor(CHAIN);
    await chain.emit("flap", [CLEAN1, "X", "X"]);
    await chain.emit("flap", [HIDDENMINT, "Y", "Y"]);
    const real = store.insertItem.bind(store);
    let n = 0;
    store.insertItem = (it, s) => {
      if (++n === 2) throw new Error("simulated crash");
      return real(it, s);
    };
    await expect(idx.tick()).rejects.toThrow("simulated crash");
    expect(store.getCursor(CHAIN)).toBe(before);
    expect(store.listItems(CHAIN, { includePending: true })).toEqual([]);
    store.insertItem = real;
    await idx.tick();
    expect(store.listItems(CHAIN).map((i) => i.name)).toEqual(["Y", "X"]);
    store.close();
  });

  it("G4 reorg: an orphaned launch is dropped, the canonical one is confirmed", async () => {
    const { store, idx } = await freshIndexer(newDb(), 5);
    await idx.tick();
    const snap = await chain.snapshot();
    await chain.emit("flap", [CLEAN1, "Orphan", "ORPH"]);
    await idx.tick();
    const pending = store.listItems(CHAIN, { includePending: true });
    expect(pending.map((i) => [i.name, i.status])).toEqual([["Orphan", "pending"]]);
    expect(store.listItems(CHAIN)).toEqual([]); // not shown as confirmed
    expect(store.queueDepth(CHAIN).queued).toBe(0); // and not scanned yet

    await chain.revert(snap); // reorg: those blocks never happened
    await chain.emit("flap", [HIDDENMINT, "Canonical", "CANON"]);
    await chain.mine(6);
    await idx.tick();
    const all = store.listItems(CHAIN, { includePending: true });
    expect(all.map((i) => [i.name, i.status])).toEqual([["Canonical", "confirmed"]]);
    store.close();
  });

  it("G5 token-spam burst: 200 launches drain at the rate limit without crashing", async () => {
    const { store, idx } = await freshIndexer(newDb(), 0);
    await idx.tick();
    await chain.emit("burst", [200n, 0x5000n]);
    await chain.emit("flap", [HIDDENMINT, "Real", "REAL"]);
    await idx.tick();
    expect(store.counts(CHAIN).confirmed).toBe(201);

    const scanner = new AutoScanner(chain.client, store, CHAIN, {
      concurrency: 4,
      perMinute: 100_000,
      scanOptions: { explorerApiKey: "", simulate: false },
    });
    const t0 = Date.now();
    while (store.queueDepth(CHAIN).queued + scanner.busy > 0 && Date.now() - t0 < 60_000) {
      scanner.pump();
      await new Promise((r) => setTimeout(r, 20));
    }
    const q = store.queueDepth(CHAIN);
    expect(q).toMatchObject({ queued: 0, running: 0, done: 1, error: 200 });
    expect(scanner.stats.maxRunning).toBeLessThanOrEqual(4);
    const real = store.listItems(CHAIN, { limit: 1 })[0];
    expect(real?.scan?.summary).toMatchObject({ standard: "bep20", powers: ["mint"] });
    expect(real?.scan?.summary?.line).toContain("powers: mint");
    const spam = store.listItems(CHAIN, { limit: 2 })[1];
    expect(spam?.scan?.error).toMatch(/^not_contract/);
    store.close();
  });

  it("G5 the scan rate limit holds: no more starts per minute than allowed", async () => {
    const store = new RadarStore(newDb());
    for (let i = 0; i < 50; i++) store.enqueueScan(CHAIN, `0x${i.toString(16).padStart(40, "0")}`);
    let calls = 0;
    const scanner = new AutoScanner(chain.client, store, CHAIN, {
      concurrency: 50,
      perMinute: 10,
      scanFn: async () => {
        calls++;
        return {} as AssetReport;
      },
    });
    for (let i = 0; i < 20; i++) {
      scanner.pump();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(calls).toBe(10);
    expect(store.queueDepth(CHAIN).queued).toBe(40);
    store.close();
  });

  it("a scan left running by a crash is queued again on start", async () => {
    const path = newDb();
    const store = new RadarStore(path);
    store.enqueueScan(CHAIN, CLEAN1);
    expect(store.claimScan(CHAIN)).toBe(CLEAN1);
    store.close();
    const again = new RadarStore(path);
    new AutoScanner(chain.client, again, CHAIN);
    expect(again.queueDepth(CHAIN)).toMatchObject({ queued: 1, running: 0 });
    again.close();
  });
});

describe("radar sources", () => {
  it("every source decodes to named args and keeps the real topic0", async () => {
    const { LAUNCH_SOURCES } = await import("@cascope/core");
    const mine = radarSources(56);
    for (const s of LAUNCH_SOURCES) {
      const m = mine.find((x) => x.id === s.id);
      expect([s.id, m?.topic0]).toEqual([s.id, s.topic0]);
      expect(m?.event.inputs.every((i) => !!i.name)).toBe(true);
    }
  });
});
