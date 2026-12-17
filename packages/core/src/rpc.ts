import { http, type Address, type PublicClient, createPublicClient, numberToHex } from "viem";
import { CHAINS, type ChainKey } from "./chains.js";
import { BSC } from "./sources.js";

export function makeClient(chain: ChainKey, rpcUrl?: string): PublicClient {
  const cfg = CHAINS[chain];
  return createPublicClient({
    chain: cfg.viemChain,
    // Never reuse a cached block number: a scan must reflect the latest state.
    cacheTime: 0,
    transport: http(rpcUrl ?? cfg.defaultRpc, { timeout: 20_000, retryCount: 1 }),
  }) as PublicClient;
}

export type ProbeStatus = "ok" | "unsupported" | "error";
export interface ProbeResult {
  check: string;
  status: ProbeStatus;
  detail: string;
  required: boolean;
}

/** Raw JSON-RPC call so unsupported methods come back as data, not exceptions. */
async function raw(
  url: string,
  method: string,
  params: unknown[],
): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  return (await res.json()) as { result?: unknown; error?: { code: number; message: string } };
}

const DEAD: Address = "0x000000000000000000000000000000000000dEaD";

/**
 * Probe what an RPC endpoint supports (gate G3). Required checks block the scanner;
 * optional ones only change which code path the simulator and indexer use.
 */
export async function probeRpc(
  chain: ChainKey,
  url: string = CHAINS[chain].defaultRpc,
): Promise<ProbeResult[]> {
  const out: ProbeResult[] = [];
  const add = (check: string, required: boolean, status: ProbeStatus, detail: string) =>
    out.push({ check, required, status, detail });
  const fail = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

  let head = 0n;
  try {
    const r = await raw(url, "eth_chainId", []);
    const id = Number(r.result);
    add(
      "chain id",
      true,
      id === CHAINS[chain].id ? "ok" : "error",
      `got ${id}, want ${CHAINS[chain].id}`,
    );
    const b = await raw(url, "eth_blockNumber", []);
    head = BigInt(b.result as string);
    add("block number", true, "ok", head.toString());
  } catch (e) {
    add("reachable", true, "error", fail(e));
    return out;
  }

  // eth_call with a state override: the simulator's fast path (fund a fake wallet).
  if (chain === "bsc") {
    try {
      const data = `0x70a08231${DEAD.slice(2).toLowerCase().padStart(64, "0")}`;
      const r = await raw(url, "eth_call", [
        { to: BSC.WBNB, data },
        "latest",
        { [DEAD]: { balance: "0x1" } },
      ]);
      add(
        "eth_call state override",
        true,
        r.error ? "unsupported" : "ok",
        r.error?.message ?? "supported",
      );
    } catch (e) {
      add("eth_call state override", true, "error", fail(e));
    }
  }

  for (const [method, params] of [
    ["eth_simulateV1", [{ blockStateCalls: [{ calls: [{ to: DEAD, data: "0x" }] }] }, "latest"]],
    ["debug_traceCall", [{ to: DEAD, data: "0x" }, "latest", { tracer: "callTracer" }]],
  ] as const) {
    try {
      const r = await raw(url, method, params as unknown as unknown[]);
      add(
        method,
        false,
        r.error ? "unsupported" : "ok",
        r.error?.message.slice(0, 120) ?? "supported",
      );
    } catch (e) {
      add(method, false, "error", fail(e));
    }
  }

  // getLogs range limit with an address filter (indexer batch size).
  const addr = chain === "bsc" ? BSC.FLAP_PORTAL : DEAD;
  let maxOk = 0;
  for (const span of [2_000, 5_000, 10_000, 50_000]) {
    const r = await raw(url, "eth_getLogs", [
      {
        address: addr,
        fromBlock: numberToHex(head - BigInt(span)),
        toBlock: numberToHex(head),
        topics: [numberToHex(0n, { size: 32 })],
      },
    ]).catch(() => ({ error: { code: 0, message: "network" } }));
    if (r.error) break;
    maxOk = span;
  }
  add(
    "eth_getLogs block range (with address)",
    true,
    maxOk >= 2_000 ? "ok" : "error",
    `max tested range that worked: ${maxOk}`,
  );

  // getLogs without an address: needed only for a chain-wide event watch.
  const r = await raw(url, "eth_getLogs", [
    { fromBlock: numberToHex(head - 10n), toBlock: numberToHex(head) },
  ]).catch(() => ({ error: { code: 0, message: "network" } }));
  add(
    "eth_getLogs without address",
    false,
    r.error ? "unsupported" : "ok",
    r.error?.message.slice(0, 120) ?? "supported",
  );

  return out;
}
