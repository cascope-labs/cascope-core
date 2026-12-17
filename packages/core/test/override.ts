import { http, type Address, type Hex, type PublicClient, createPublicClient, custom } from "viem";
import type { Chain } from "viem";

/** storage overrides: token -> slot -> 32-byte value */
export type StorageOverrides = Record<Address, Record<Hex, Hex>>;

type StateOverride = Record<string, { stateDiff?: Record<string, Hex>; [k: string]: unknown }>;

function merge(base: StateOverride | undefined, ov: StorageOverrides): StateOverride {
  const out: StateOverride = { ...(base ?? {}) };
  for (const [addr, slots] of Object.entries(ov)) {
    const key = Object.keys(out).find((k) => k.toLowerCase() === addr.toLowerCase()) ?? addr;
    const cur = out[key] ?? {};
    out[key] = { ...cur, stateDiff: { ...slots, ...(cur.stateDiff ?? {}) } };
  }
  return out;
}

/**
 * Test-only client: every read sees `overrides` as if they were chain state (eth_call,
 * eth_estimateGas, eth_simulateV1, eth_getStorageAt). Lets us turn a real CAS20 token into
 * any configuration (allowlist, paused, roles) without sending a transaction.
 */
export function overrideClient(chain: Chain, rpcUrl: string, overrides: StorageOverrides) {
  const upstream = http(rpcUrl)({ chain, retryCount: 2 });
  const lookup = (addr: string, slot: string): Hex | undefined => {
    const a = Object.keys(overrides).find((k) => k.toLowerCase() === addr.toLowerCase());
    if (!a) return undefined;
    const slots = overrides[a as Address] ?? {};
    const s = Object.keys(slots).find((k) => BigInt(k) === BigInt(slot));
    return s ? slots[s as Hex] : undefined;
  };
  return createPublicClient({
    chain,
    cacheTime: 0,
    transport: custom({
      async request({ method, params }: { method: string; params?: unknown[] }) {
        const p = [...(params ?? [])];
        if (method === "eth_call" || method === "eth_estimateGas") {
          p[1] = p[1] ?? "latest";
          p[2] = merge(p[2] as StateOverride | undefined, overrides);
        } else if (method === "eth_simulateV1") {
          const opts = p[0] as { blockStateCalls: { stateOverrides?: StateOverride }[] };
          const [first, ...rest] = opts.blockStateCalls;
          if (first)
            p[0] = {
              ...opts,
              blockStateCalls: [
                { ...first, stateOverrides: merge(first.stateOverrides, overrides) },
                ...rest,
              ],
            };
        } else if (method === "eth_getStorageAt") {
          const v = lookup(p[0] as string, p[1] as string);
          if (v) return v;
        }
        return upstream.request({ method, params: p } as never);
      },
    }),
  }) as PublicClient;
}
