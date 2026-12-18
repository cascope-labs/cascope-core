import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROLE_IDS, SCOPE_IDS } from "@cascope/core";
import { type Abi, type Address, encodeFunctionData, getAddress } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Alert, RadarStore, type ScanSummary } from "../src/db.js";
import { TelegramBot, cleanText, formatAlert, redact } from "../src/telegram.js";
import { Watcher, diffSummaries, interpretEvent } from "../src/watch.js";
import { foundryAvailable, startAnvil } from "./chain.js";

const CHAIN = 31337;
const ok = foundryAvailable();
let chain: Awaited<ReturnType<typeof startAnvil>>;
const T: Record<string, Address> = {};
const abiOf = (file: string, name: string) =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, `../../../fixtures/out/${file}/${name}.json`),
      "utf8",
    ),
  ).abi as Abi;
const NEW_OWNER = getAddress("0x00000000000000000000000000000000000b0b01");
const VICTIM = getAddress("0x00000000000000000000000000000000000b0b02");

beforeAll(async () => {
  if (!ok) return;
  chain = await startAnvil();
  T.TAX99 = await chain.deploy("Bad.sol", "Tax99");
  T.BLACKLIST = await chain.deploy("Bad.sol", "Blacklist");
  T.PAUSABLE = await chain.deploy("Bad.sol", "Pausable");
  T.HIDDENMINT = await chain.deploy("Bad.sol", "HiddenMint");
  T.QUIET = await chain.deploy("Clean.sol", "Clean1");
});
afterAll(() => chain?.stop());

describe.skipIf(!ok)("G6 watchlist alerts on anvil", () => {
  it("owner actions on watched tokens become one alert each; failed calls and other tokens do not", async () => {
    const store = new RadarStore(":memory:");
    for (const [k, a] of Object.entries(T)) store.addWatch(CHAIN, a, k, "test");
    const w = new Watcher(chain.client, store, CHAIN, {
      confirmations: 0,
      scanOptions: { explorerApiKey: "", simulate: false },
    });
    expect((await w.tick()).alerts).toBe(0); // baseline: what is already there is not an alert
    expect(store.listWatch(CHAIN).every((x) => x.lastSummary)).toBe(true);

    const send = (to: Address, file: string, name: string, fn: string, args: unknown[]) =>
      chain.wallet.sendTransaction({
        to,
        data: encodeFunctionData({ abi: abiOf(file, name), functionName: fn, args } as never),
        gas: 200_000n,
      });
    const mined = async (h: Promise<`0x${string}`>) =>
      chain.client.waitForTransactionReceipt({ hash: await h });

    await mined(send(T.TAX99 as Address, "Bad.sol", "Tax99", "setFees", [500n, 9900n]));
    await mined(
      send(T.BLACKLIST as Address, "Bad.sol", "Blacklist", "setBlacklist", [VICTIM, true]),
    );
    await mined(send(T.PAUSABLE as Address, "Bad.sol", "Pausable", "pause", []));
    await mined(
      send(T.HIDDENMINT as Address, "Bad.sol", "HiddenMint", "transferOwnership", [NEW_OWNER]),
    );
    // A call that reverts changes nothing: no alert (HiddenMint's owner is no longer us).
    const failed = await mined(
      send(T.HIDDENMINT as Address, "Bad.sol", "HiddenMint", "mint", [VICTIM, 1n]),
    );
    expect(failed.status).toBe("reverted");

    const r = await w.tick();
    const alerts = store.listAlerts(CHAIN).reverse();
    const byToken = (k: string) =>
      alerts.filter((a) => a.token === T[k]).map((a) => [a.kind, a.title]);
    expect(byToken("TAX99")).toEqual([["call_set_fee", "Change buy/sell tax: setFees(500, 9900)"]]);
    expect(byToken("BLACKLIST")).toEqual([
      ["call_blacklist", `Block or freeze addresses: setBlacklist(${VICTIM}, true)`],
    ]);
    expect(byToken("PAUSABLE")).toEqual([["paused", "Token paused"]]);
    expect(byToken("HIDDENMINT")).toEqual([["owner_changed", "Ownership transferred"]]);
    expect(byToken("QUIET")).toEqual([]);
    expect(r.alerts).toBe(4);
    expect(alerts.find((a) => a.kind === "owner_changed")?.detail).toContain(`to ${NEW_OWNER}`);

    // Next tick: nothing new, nothing repeated.
    expect((await w.tick()).alerts).toBe(0);
    expect(store.listAlerts(CHAIN)).toHaveLength(4);
  });
});

describe("alert wording", () => {
  it("interprets CAS20 and proxy events", () => {
    expect(
      interpretEvent("RoleGranted", {
        role: ROLE_IDS.seize,
        account: "0x00000000000000000000000000000000000a1002",
        sender: "0x00000000000000000000000000000000000a1003",
      }),
    ).toMatchObject({
      kind: "role_granted",
      severity: "high",
      title: "SEIZE_ROLE granted to 0x0000…1002",
    });
    expect(
      interpretEvent("PolicyUpdated", {
        scope: SCOPE_IDS.transfer_receiver,
        previousPolicyId: 0n,
        newPolicyId: 0x0100000000000001n,
      })?.title,
    ).toBe("TRANSFER_RECEIVER_POLICY changed: always allow → always block");
    expect(interpretEvent("Paused", { caller: "0x1", features: [0, 3] })?.title).toBe(
      "Paused: transfer, seize",
    );
    expect(interpretEvent("Upgraded", { implementation: "0x2" })?.severity).toBe("high");
  });

  it("diffs scans: new powers, sell failing, tax jumps", () => {
    const s = (x: Partial<ScanSummary>): ScanSummary => ({
      standard: "bep20",
      name: "T",
      symbol: "T",
      powers: [],
      flags: [],
      venue: "pancake-v2",
      buyOk: true,
      sellOk: true,
      buyTaxPct: 5,
      sellTaxPct: 5,
      owner: "0x1",
      line: "",
      ...x,
    });
    const d = diffSummaries(s({}), s({ powers: ["mint"], sellOk: false, sellTaxPct: 99 }));
    expect(d.map((x) => x.title)).toEqual([
      "New active power(s): mint",
      "Selling now fails",
      "Sell tax 5% → 99%",
    ]);
    expect(diffSummaries(s({}), s({}))).toEqual([]);
  });
});

describe("G7/G8 Telegram", () => {
  const nasty = '<a href="https://evil.example">claim</a> *bold* _x_ [y](z) 🚀\u202Egnp.exe';
  const alert: Alert = {
    id: 1,
    chainId: 56,
    token: "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82",
    kind: "owner_changed",
    severity: "high",
    title: `Ownership transferred ${nasty}`,
    detail: [`to ${nasty}`],
    blockNumber: "1",
    txHash: `0x${"ab".repeat(32)}`,
    logIndex: 0,
    createdAt: "",
    label: nasty,
    symbol: null,
  };

  it("escapes untrusted text: no injected tags or links, bidi tricks removed, emoji kept", () => {
    const html = formatAlert(alert);
    expect(html).not.toContain('evil.example">');
    expect(html).not.toMatch(/<a href="https:\/\/evil/);
    expect(html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;claim&lt;/a&gt;");
    expect(html).not.toContain("\u202E");
    expect(html).toContain("🚀");
    // the only links are explorer links we built
    expect([...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "https://bscscan.com/token/0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82",
      `https://bscscan.com/tx/0x${"ab".repeat(32)}`,
    ]);
    expect(cleanText("x".repeat(100)).length).toBe(64);
  });

  function fakeTelegram(opts: { failFirst?: "429" | "network" } = {}) {
    const sent: { method: string; body: Record<string, unknown> }[] = [];
    let calls = 0;
    const fetchImpl = (async (url: string, init: { body: string }) => {
      calls++;
      if (opts.failFirst === "network" && calls === 1)
        throw new Error(`connect ECONNREFUSED ${url}`);
      if (opts.failFirst === "429" && calls === 1)
        return new Response(JSON.stringify({ ok: false, parameters: { retry_after: 0 } }), {
          status: 429,
        });
      const method = String(url).split("/").pop() as string;
      sent.push({ method, body: JSON.parse(init.body) });
      const result = method === "getUpdates" ? [] : { message_id: calls };
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    }) as unknown as typeof fetch;
    return { sent, fetchImpl };
  }

  const TOKEN = "123456:SECRET-bot-token";

  it("delivers each alert once, HTML mode, previews off", async () => {
    const store = new RadarStore(":memory:");
    store.addWatch(56, alert.token, nasty, "test");
    store.insertAlert({ ...alert, blockNumber: 1n });
    const tg = fakeTelegram();
    const bot = new TelegramBot(store, {
      token: TOKEN,
      chatId: "-100",
      fetchImpl: tg.fetchImpl,
      minIntervalMs: 0,
    });
    expect(await bot.deliver()).toBe(1);
    expect(await bot.deliver()).toBe(0);
    expect(tg.sent[0]?.body).toMatchObject({
      chat_id: "-100",
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    expect(String(tg.sent[0]?.body.text)).not.toMatch(/<a href="https:\/\/evil/);
  });

  it("G8 the bot token never reaches the logs; failed sends are retried", async () => {
    const store = new RadarStore(":memory:");
    store.insertAlert({ ...alert, blockNumber: 1n });
    const logs: string[] = [];
    const tg = fakeTelegram({ failFirst: "network" });
    const bot = new TelegramBot(store, {
      token: TOKEN,
      chatId: "-100",
      fetchImpl: tg.fetchImpl,
      minIntervalMs: 0,
      log: (m) => logs.push(m),
    });
    expect(await bot.deliver()).toBe(0);
    expect(logs.join("\n")).toContain("<bot-token>");
    expect(logs.join("\n")).not.toContain("SECRET");
    expect(await bot.deliver()).toBe(1); // retried
    expect(redact(`https://api.telegram.org/bot${TOKEN}/x`, TOKEN)).toBe(
      "https://api.telegram.org/bot<bot-token>/x",
    );
  });

  it("429 from Telegram: waits and retries later", async () => {
    const store = new RadarStore(":memory:");
    store.insertAlert({ ...alert, blockNumber: 1n });
    const tg = fakeTelegram({ failFirst: "429" });
    const bot = new TelegramBot(store, {
      token: TOKEN,
      chatId: "-100",
      fetchImpl: tg.fetchImpl,
      minIntervalMs: 0,
    });
    expect(await bot.deliver()).toBe(0);
    expect(await bot.deliver()).toBe(1);
  });

  it("only admins can change the watchlist", async () => {
    const store = new RadarStore(":memory:");
    const bot = new TelegramBot(store, { token: TOKEN, chatId: "-100", adminIds: ["42"] });
    expect(await bot.handle(`/watch ${alert.token} CAKE`, "7")).toMatch(/Only the CAScope team/);
    expect(store.listWatch(56)).toEqual([]);
    expect(
      await bot.handle(`/watch ${alert.token.toLowerCase()} testnet <b>x</b>`, "42"),
    ).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(store.listWatch(97).map((w) => [w.token, w.label])).toEqual([[alert.token, "<b>x</b>"]]);
    expect(await bot.handle("/watch nonsense", "42")).toMatch(/Usage/);
    expect(await bot.handle(`/unwatch ${alert.token} testnet`, "42")).toBe("Removed.");
    expect(await bot.handle("hello", "42")).toBeNull();
  });
});
