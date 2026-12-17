import type { AddressInfo } from "node:net";
import { createApp } from "@cascope/api";
import type { AssetReport } from "@cascope/core";
import { serve } from "@hono/node-server";
import { http, type Address, type PublicClient, createPublicClient } from "viem";
import { foundry } from "viem/chains";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { main } from "../src/cli.js";
import { CascopeApiError, CascopeClient } from "../src/client.js";
import { formatReport } from "../src/format.js";

const fx = inject("anvil");
const A = (k: string) => (fx?.addresses[k] ?? "") as Address;
let baseUrl = "";
let server: ReturnType<typeof serve> | undefined;

beforeAll(async () => {
  if (!fx) return;
  const client = createPublicClient({
    chain: foundry,
    cacheTime: 0,
    transport: http(fx.rpcUrl),
  }) as PublicClient;
  const app = createApp({
    clients: { bsc: client },
    scanOptions: () => ({ explorerApiKey: "", simulate: false }),
  });
  await new Promise<void>((ok) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => {
      baseUrl = `http://127.0.0.1:${info.port}`;
      ok();
    });
  });
});
afterAll(() => {
  server?.close();
});

/** Runs the CLI in-process and captures stdout/stderr. */
async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (s) => out.push(String(s)),
    (s) => err.push(String(s)),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const strip = (r: AssetReport) => ({ ...r, scannedAt: "" });

describe.skipIf(!fx)("SDK + CLI", () => {
  it("client.scan returns a report over HTTP", async () => {
    const r = await new CascopeClient({ baseUrl: `${baseUrl}/` }).scan(A("BLACKLIST"));
    expect(r.basics.symbol).toBe("FXBLOCK");
    expect(r.permissions.find((p) => p.id === "blacklist")?.callableBy).toBe("owner");
  });

  it("client errors carry the API's code", async () => {
    const c = new CascopeClient({ baseUrl });
    await expect(c.scan("0x123")).rejects.toMatchObject({ status: 400, code: "invalid_address" });
    await expect(c.scan(A("deployer"))).rejects.toBeInstanceOf(CascopeApiError);
    expect(await c.health()).toEqual({ ok: true, chains: ["bsc"] });
  });

  it("E3 CLI --json gives the same report locally and through --api", async () => {
    process.env.BSC_RPC_URL = fx?.rpcUrl;
    const local = await cli(["scan", A("TAX99"), "--json", "--no-sim"]);
    const viaApi = await cli(["scan", A("TAX99"), "--json", "--api", baseUrl]);
    expect([local.code, viaApi.code]).toEqual([0, 0]);
    expect(strip(JSON.parse(viaApi.out))).toEqual(strip(JSON.parse(local.out)));
  });

  it("CLI text output shows powers with evidence and the limits", async () => {
    const r = await cli(["scan", A("HIDDENMINT"), "--api", baseUrl]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Create new tokens  [owner");
    expect(r.out).toContain("function mint(address,uint256) found in bytecode");
    expect(r.out).toContain("not what the owner will do");
    expect(r.out).not.toMatch(/\bsafe\b/i);
  });

  it("CLI exit codes: 2 for scan errors, 1 for usage", async () => {
    expect((await cli(["scan", "0x123", "--api", baseUrl])).code).toBe(2);
    expect((await cli(["scan", "0x123", "--api", baseUrl])).err).toContain("invalid_address");
    expect((await cli(["frobnicate"])).code).toBe(1);
    expect((await cli(["--version"])).out).toBe("0.0.1");
  });

  it("formatReport never prints a SAFE verdict for clean tokens", async () => {
    const r = await new CascopeClient({ baseUrl }).scan(A("CLEAN1"));
    const text = formatReport(r);
    expect(text).toContain("special powers: none detected");
    expect(text).not.toMatch(/\bsafe\b/i);
  });
});
