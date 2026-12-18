import { readFileSync } from "node:fs";
import {
  http,
  type Address,
  type PublicClient,
  createPublicClient,
  createWalletClient,
  custom,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { describe, expect, inject, it } from "vitest";
import type { AssetReport } from "../src/report.js";
import { scan } from "../src/scan.js";
import { SIM_RECEIVER, SIM_TRADER } from "../src/trading.js";
import { expectValidReport } from "./schema.js";

// Runs only when BSC_RPC_URL is set: a local anvil fork of BSC mainnet with the fixtures and real PancakeSwap pools.
const fx = inject("fork");
const methods: string[] = [];
const transport = fx ? http(fx.rpcUrl) : null;
const client = fx
  ? (createPublicClient({
      chain: bsc,
      cacheTime: 0,
      // Record every JSON-RPC method the scanner uses (smoke D5).
      transport: custom({
        async request(args) {
          methods.push(args.method);
          return (transport as ReturnType<typeof http>)({ chain: bsc }).request(args);
        },
      }),
    }) as PublicClient)
  : null;
const A = (k: string) => (fx?.addresses[k] ?? "") as Address;
const owner = fx
  ? createWalletClient({
      chain: bsc,
      transport: http(fx.rpcUrl),
      account: privateKeyToAccount(
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      ),
    })
  : null;
const ownerAbi = parseAbi([
  "function setBlacklist(address,bool)",
  "function isBlacklisted(address) view returns (bool)",
  "function pause()",
  "function unpause()",
]);

/** writeContract returns once sent; wait until it is mined so the next scan sees it. */
const mined = async (h: Promise<`0x${string}`> | undefined) =>
  client?.waitForTransactionReceipt({ hash: (await h) as `0x${string}` });

const run = async (key: string): Promise<AssetReport> =>
  expectValidReport(await scan(client as PublicClient, A(key), { explorerApiKey: "" }));

describe.skipIf(!fx)("trading simulation on a BSC mainnet fork", () => {
  it("D1 CLEAN1: buy, transfer and sell work, no tax", async () => {
    const r = await run("CLEAN1");
    expect(r.trading).toMatchObject({
      venue: "pancake-v2",
      buy: { ok: true },
      sell: { ok: true },
      transfer: { ok: true, taxPct: 0 },
    });
    expect(r.trading?.buy?.taxPct).toBeLessThan(0.5);
    expect(r.trading?.sell?.taxPct).toBeLessThan(0.5);
    expect(r.trading?.roundTrip?.lossPct).toBeLessThan(15); // thin fixture pool: mostly price impact + 0.25% x2
    expect(r.liquidity).toMatchObject({
      quoteToken: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
      quoteReserve: (4n * 10n ** 15n).toString(),
    });
    expect(r.liquidity?.liquidityUsd).toBeGreaterThan(0);
    expect(r.flags.map((f) => f.code)).not.toContain("sell_fails");
  });

  it("D2 HONEYPOT: buy works, sell fails with the token's own reason", async () => {
    const r = await run("HONEYPOT");
    expect(r.trading?.buy?.ok).toBe(true);
    expect(r.trading?.sell?.ok).toBe(false);
    expect(r.trading?.sell?.directTransferRevert).toBe("TRANSFER_FAILED");
    expect(r.flags.find((f) => f.code === "sell_fails")?.text).toContain("TRANSFER_FAILED");
  });

  it("D3 TAX99: buy tax ~5%, sell tax ~99%", async () => {
    const r = await run("TAX99");
    expect(r.trading?.buy?.taxPct).toBeCloseTo(5, 0);
    expect(Math.abs((r.trading?.sell?.taxPct ?? 0) - 99)).toBeLessThan(0.5);
    expect(r.flags.map((f) => f.code)).toEqual(expect.arrayContaining(["sell_tax"]));
  });

  it("D4 transfer blocked by blacklist; everything blocked when paused", async () => {
    const h = await owner?.writeContract({
      address: A("BLACKLIST"),
      abi: ownerAbi,
      functionName: "setBlacklist",
      args: [SIM_RECEIVER, true],
    });
    const rc = await client?.waitForTransactionReceipt({ hash: h as `0x${string}` });
    expect(rc?.status).toBe("success");
    expect(
      await client?.readContract({
        address: A("BLACKLIST"),
        abi: ownerAbi,
        functionName: "isBlacklisted",
        args: [SIM_RECEIVER],
      }),
    ).toBe(true);
    const b = await run("BLACKLIST");
    expect(b.trading?.transfer).toMatchObject({ ok: false, revert: "blacklisted" });
    expect(b.trading?.sell?.ok).toBe(true);

    await mined(
      owner?.writeContract({ address: A("PAUSABLE"), abi: ownerAbi, functionName: "pause" }),
    );
    const p = await run("PAUSABLE");
    expect(p.trading?.buy?.ok).toBe(false);
    expect(p.flags.map((f) => f.code)).toContain("buy_fails");
    await mined(
      owner?.writeContract({ address: A("PAUSABLE"), abi: ownerAbi, functionName: "unpause" }),
    );
  });

  it("D5 simulation never sends anything", async () => {
    const before = await client?.getTransactionCount({ address: SIM_TRADER });
    methods.length = 0;
    await run("TAX99");
    expect(methods).not.toContain("eth_sendRawTransaction");
    expect(methods).not.toContain("eth_sendTransaction");
    expect(methods).toContain("eth_simulateV1");
    expect(await client?.getTransactionCount({ address: SIM_TRADER })).toBe(before);
    expect(await client?.getBalance({ address: SIM_TRADER })).toBe(0n);
  });

  it("100% buy tax (old SafeMoon): the tax is flagged, selling dust is not called a honeypot", async () => {
    const r = expectValidReport(
      await scan(client as PublicClient, "0x8076C74C5e3F5852037F31Ff0093Eeb8c8ADd8D3", {
        explorerApiKey: "",
      }),
    );
    expect(r.trading?.sellUntested).toBe(true);
    expect(r.trading?.sell).toBeUndefined();
    expect(r.trading?.buy?.taxPct).toBeGreaterThan(99);
    const codes = r.flags.map((f) => f.code);
    expect(codes).toContain("buy_tax");
    expect(codes).toContain("sell_untested");
    expect(codes).not.toContain("sell_fails");
  });

  it("100% buy tax on a token that also blocks selling: still reported as a failed sell", async () => {
    const { deployedBytecode } = JSON.parse(
      readFileSync(new URL("../../../fixtures/out/Bad.sol/DustTrap.json", import.meta.url), "utf8"),
    ) as { deployedBytecode: { object: string } };
    const rpc = client as unknown as {
      request(a: { method: string; params: unknown[] }): Promise<string>;
    };
    const snapshot = await rpc.request({ method: "evm_snapshot", params: [] });
    await rpc.request({
      method: "anvil_setCode",
      params: [A("HONEYPOT"), deployedBytecode.object],
    });
    try {
      const r = await run("HONEYPOT");
      expect(r.trading?.buy?.taxPct).toBeGreaterThan(99);
      expect(r.trading?.sell).toMatchObject({ ok: false, directTransferRevert: "TRANSFER_FAILED" });
      const codes = r.flags.map((f) => f.code);
      expect(codes).toContain("sell_fails");
      expect(codes).not.toContain("sell_untested");
    } finally {
      await rpc.request({ method: "evm_revert", params: [snapshot] });
    }
  });

  it("WBNB itself: trading is skipped with a reason, not flagged as failing", async () => {
    const r = await scan(client as PublicClient, "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c");
    expect(r.trading).toMatchObject({ venue: "none" });
    expect(r.flags.map((f) => f.code)).not.toContain("buy_fails");
  });

  it("D6 token without a pool: trading skipped with a reason", async () => {
    // The proxy's V1 implementation is a token contract that was never given a pool.
    const r = await run("PROXY_IMPL_V1");
    expect(r.trading).toMatchObject({ venue: "none" });
    expect(r.trading?.note).toMatch(/no PancakeSwap V2 pool/);
    expect(r.flags.map((f) => f.code)).toContain("no_trading_sim");
  });

  it("holders: deployer (owner) and pool shares are reported", async () => {
    const r = await run("HIDDENMINT");
    const roles = Object.fromEntries((r.holders ?? []).map((h) => [h.role, h.pct]));
    expect(roles.owner).toBeCloseTo(50, 0);
    expect(roles.pool).toBeCloseTo(50, 0);
  });
});
