import { BSC, CAS20_FACTORY, DEX, LAUNCH_SOURCES } from "@cascope/core";
import {
  type AbiEvent,
  type Address,
  type Hex,
  getAddress,
  parseAbiItem,
  toEventSelector,
} from "viem";

export interface Launch {
  token: Address;
  paired?: Address | null;
  pool?: Address | null;
  creator?: Address | null;
  name?: string | null;
  symbol?: string | null;
}

/** One watched contract + event, and how to turn a decoded log into a launch. */
export interface RadarSource {
  id: string;
  address: Address;
  event: AbiEvent;
  topic0: Hex;
  decode: (args: Record<string, unknown>) => Launch | null;
}

/** Quote assets: in a new pool, the *other* token is the new one. */
export function quoteTokens(chainId: 56 | 97): Set<string> {
  const list: string[] =
    chainId === 56
      ? [
          BSC.WBNB,
          "0x55d398326f99059fF775485246999027B3197955", // USDT
          "0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56", // BUSD
          "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", // USDC
          "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", // ETH
          "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c", // BTCB
          "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82", // CAKE
          "0xcE24439F2D9C6a2289F741120FE202248B666666", // U
          "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d", // USD1
        ]
      : [DEX[97].wbnb];
  return new Set(list.map((a) => a.toLowerCase()));
}

const a = (v: unknown): Address | null => (typeof v === "string" ? getAddress(v) : null);
const s = (v: unknown): string | null => (typeof v === "string" ? v.slice(0, 200) : null);

function poolLaunch(quotes: Set<string>, t0: unknown, t1: unknown, pool: unknown): Launch | null {
  const x = a(t0);
  const y = a(t1);
  if (!x || !y) return null;
  const xq = quotes.has(x.toLowerCase());
  const yq = quotes.has(y.toLowerCase());
  if (xq && yq) return null; // quote/quote pool: not a new asset
  const [token, paired] = xq ? [y, x] : [x, y];
  return { token, paired, pool: a(pool) };
}

/** Build sources. `at` overrides contract addresses (tests point every source at an emitter). */
export function radarSources(
  chainId: 56 | 97,
  at: Partial<Record<string, Address>> = {},
): RadarSource[] {
  const quotes = quoteTokens(chainId);
  const ev = (sig: string) => parseAbiItem(sig) as AbiEvent;
  const out: RadarSource[] = [];
  const byId = Object.fromEntries(LAUNCH_SOURCES.map((x) => [x.id, x]));
  const add = (
    id: string,
    address: Address | undefined,
    sig: string,
    decode: RadarSource["decode"],
  ) => {
    if (!address) return;
    const event = ev(sig);
    out.push({ id, address: getAddress(address), event, topic0: toEventSelector(event), decode });
  };
  const mainnet = chainId === 56;
  add(
    "flap",
    at.flap ?? (mainnet ? byId.flap?.address : undefined),
    byId.flap?.event ?? "",
    (x) => ({
      token: a(x.token) as Address,
      creator: a(x.creator),
      name: s(x.name),
      symbol: s(x.symbol),
    }),
  );
  add(
    "fourmeme",
    at.fourmeme ?? (mainnet ? byId.fourmeme?.address : undefined),
    byId.fourmeme?.event ?? "",
    (x) => ({
      token: a(x.token) as Address,
      creator: a(x.creator),
      name: s(x.name),
      symbol: s(x.symbol),
    }),
  );
  add(
    "pancake-v2",
    at["pancake-v2"] ?? (mainnet ? byId["pancake-v2"]?.address : DEX[97].factory),
    // Same topic0 as the factory's ABI; the last parameter is named here because viem returns
    // positional args (an array) when any parameter is unnamed.
    "event PairCreated(address indexed token0, address indexed token1, address pair, uint256 allPairsLength)",
    (x) => poolLaunch(quotes, x.token0, x.token1, x.pair),
  );
  add(
    "pancake-v3",
    at["pancake-v3"] ?? (mainnet ? byId["pancake-v3"]?.address : undefined),
    byId["pancake-v3"]?.event ?? "",
    (x) => poolLaunch(quotes, x.token0, x.token1, x.pool),
  );
  // Native CAS20 tokens (BEP-702). Live on testnet; on mainnet it starts emitting once activated.
  add(
    "cas20",
    at.cas20 ?? CAS20_FACTORY,
    "event CAS20Created(address indexed token, uint8 indexed variant, string name, string symbol, uint8 decimals, bytes extra)",
    (x) => ({ token: a(x.token) as Address, name: s(x.name), symbol: s(x.symbol) }),
  );
  return out.filter((x) => x.event);
}
