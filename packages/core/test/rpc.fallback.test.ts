import { type IncomingMessage, type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isRpcFailure, makeClient, rpcUrls } from "../src/rpc.js";
import { scan } from "../src/scan.js";

type Reply = { status?: number; result?: unknown; error?: { code: number; message: string } };
const TOKEN = "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82";

/** Fake RPC node: `answer` decides per method. */
async function node(answer: (method: string) => Reply) {
  const calls: string[] = [];
  const srv: Server = createServer(async (req: IncomingMessage, res) => {
    let b = "";
    for await (const c of req) b += c;
    const { id, method } = JSON.parse(b) as { id: number; method: string };
    calls.push(method);
    const r = answer(method);
    res.writeHead(r.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: r.result, error: r.error }));
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, calls, srv };
}

describe("RPC fallback", () => {
  let bad: Awaited<ReturnType<typeof node>>;
  let good: Awaited<ReturnType<typeof node>>;
  let flaky: Awaited<ReturnType<typeof node>>;
  beforeAll(async () => {
    bad = await node(() => ({ status: 429 }));
    good = await node((m) =>
      m === "eth_call"
        ? { error: { code: 3, message: "execution reverted: nope" } }
        : { result: "0x38" },
    );
    flaky = await node((m) =>
      m === "eth_getCode"
        ? { result: "0x6001" }
        : m === "eth_call"
          ? { error: { code: -32000, message: "header not found" } }
          : { result: "0x38" },
    );
  });
  afterAll(() => {
    for (const n of [bad, good, flaky]) n.srv.close();
  });

  it("moves to the next node when one fails", async () => {
    expect(await makeClient("bsc", `${bad.url}, ${good.url}`).getChainId()).toBe(56);
    expect(bad.calls.length).toBe(1);
  });

  it("takes a revert as the answer and does not ask another node", async () => {
    const before = bad.calls.length;
    const e = await makeClient("bsc", `${good.url},${bad.url}`)
      .call({ to: TOKEN, data: "0x" })
      .catch((x) => x);
    expect(isRpcFailure(e)).toBe(false);
    expect(bad.calls.length).toBe(before);
  });

  it("a scan fails with code rpc when the node fails, instead of reporting a finding", async () => {
    await expect(scan(makeClient("bsc", flaky.url), TOKEN)).rejects.toMatchObject({ code: "rpc" });
    await expect(scan(makeClient("bsc", good.url), TOKEN)).rejects.toMatchObject({
      code: "not_token", // reverts are findings
    });
  });

  it("uses the free endpoints when nothing is set", () => {
    expect(rpcUrls("bsc", " ").length).toBeGreaterThan(1);
    expect(rpcUrls("bsc", "https://a, https://b")).toEqual(["https://a", "https://b"]);
  });
});
