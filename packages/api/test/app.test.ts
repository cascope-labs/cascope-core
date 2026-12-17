import { type AssetReport, scan } from "@cascope/core";
import { http, type Address, type PublicClient, createPublicClient } from "viem";
import { foundry } from "viem/chains";
import { describe, expect, inject, it } from "vitest";
import { createApp } from "../src/app.js";

const fx = inject("anvil");
const client = fx
  ? (createPublicClient({
      chain: foundry,
      cacheTime: 0,
      transport: http(fx.rpcUrl),
    }) as PublicClient)
  : null;
const A = (k: string) => (fx?.addresses[k] ?? "") as Address;
const opts = { explorerApiKey: "", simulate: false } as const;

function app(over: Partial<Parameters<typeof createApp>[0]> = {}) {
  return createApp({ clients: { bsc: client as PublicClient }, scanOptions: () => opts, ...over });
}
const get = (a: ReturnType<typeof createApp>, path: string, ip = "1.1.1.1") =>
  a.request(path, { headers: { "x-forwarded-for": ip } });
const strip = (r: AssetReport) => ({ ...r, scannedAt: "" });

describe.skipIf(!fx)("API on anvil fixtures", () => {
  it("E3 GET /v1/scan returns the same report as scan()", async () => {
    const res = await get(app(), `/v1/scan/${A("HIDDENMINT")}`);
    expect(res.status).toBe(200);
    const viaApi = (await res.json()) as AssetReport;
    const direct = JSON.parse(
      JSON.stringify(await scan(client as PublicClient, A("HIDDENMINT"), opts)),
    ) as AssetReport;
    expect(strip(viaApi)).toEqual(strip(direct));
  });

  it("E4 second request is served from cache, fast", async () => {
    let scans = 0;
    const a = app({
      scanFn: (...args) => {
        scans++;
        return scan(...args);
      },
    });
    const first = await get(a, `/v1/scan/${A("CLEAN1")}`);
    expect(first.headers.get("x-cache")).toBe("miss");
    const t = performance.now();
    const second = await get(a, `/v1/scan/${A("CLEAN1").toLowerCase()}`); // same token, other spelling
    expect(performance.now() - t).toBeLessThan(200);
    expect(second.headers.get("x-cache")).toBe("hit");
    expect(scans).toBe(1);
  });

  it("concurrent requests for one token run one scan", async () => {
    let scans = 0;
    const a = app({
      scanFn: (...args) => {
        scans++;
        return scan(...args);
      },
    });
    const rs = await Promise.all([1, 2, 3, 4].map(() => get(a, `/v1/scan/${A("PAUSABLE")}`)));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(scans).toBe(1);
  });

  it("E5 rate limit returns 429 with Retry-After, per IP", async () => {
    const a = app({ rateLimitPerMinute: 5, trustProxy: true });
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await get(a, "/v1/health", "9.9.9.9")).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429]);
    const r = await get(a, "/v1/health", "9.9.9.9");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await get(a, "/v1/health", "8.8.8.8")).status).toBe(200); // other IP unaffected
  });

  it("without trustProxy, X-Forwarded-For cannot dodge the limit", async () => {
    const a = app({ rateLimitPerMinute: 2 });
    const codes = [];
    for (const ip of ["1.0.0.1", "1.0.0.2", "1.0.0.3"])
      codes.push((await get(a, "/v1/health", ip)).status);
    expect(codes).toEqual([200, 200, 429]);
  });

  it("C8/C7 errors: clean codes and messages", async () => {
    const a = app();
    const bad = await get(a, "/v1/scan/0x123");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({
      error: { code: "invalid_address", message: "Not a valid address (format)." },
    });
    expect((await get(a, `/v1/scan/${A("deployer")}`)).status).toBe(404);
    const chain = await get(a, `/v1/scan/${A("CLEAN1")}?chain=eth`);
    expect(chain.status).toBe(400);
    expect(((await chain.json()) as { error: { code: string } }).error.code).toBe("unknown_chain");
    expect((await get(a, "/nope")).status).toBe(404);
  });

  it("J5 RPC failures don't leak the RPC URL or a stack trace", async () => {
    const secretUrl = "http://127.0.0.1:1/SECRET-RPC-KEY";
    const broken = createPublicClient({
      chain: foundry,
      transport: http(secretUrl, { retryCount: 0, timeout: 2_000 }),
    }) as PublicClient;
    const res = await get(
      createApp({ clients: { bsc: broken }, scanOptions: () => opts }),
      `/v1/scan/${A("CLEAN1")}`,
    );
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("SECRET");
    expect(text).not.toMatch(/at .*\.ts:\d+/);
    expect(JSON.parse(text)).toEqual({
      error: { code: "rpc", message: "The chain RPC failed or timed out. Try again shortly." },
    });
  });

  it("busy: queue full returns 503", async () => {
    const slow = (() => new Promise(() => {})) as unknown as typeof scan; // never resolves
    const a = app({ scanFn: slow, maxConcurrentScans: 1, maxQueuedScans: 0 });
    void get(a, `/v1/scan/${A("CLEAN1")}`);
    await new Promise((r) => setTimeout(r, 20));
    const res = await get(a, `/v1/scan/${A("CLEAN2")}`);
    expect(res.status).toBe(503);
  });
});
