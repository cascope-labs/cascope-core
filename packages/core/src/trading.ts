import {
  type Address,
  type Hex,
  type PublicClient,
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  maxUint256,
  parseAbi,
  zeroAddress,
} from "viem";
import { BSC } from "./sources.js";

/** Trades are simulated from this address, funded by a state override. It holds nothing on chain. */
export const SIM_TRADER: Address = getAddress("0x00000000000000000000000000000000ca5c0fe3");
export const SIM_RECEIVER: Address = getAddress("0x00000000000000000000000000000000ca5c0fe4");
const DEADLINE = 2n ** 40n;
const DEAD: Address = "0x000000000000000000000000000000000000dEaD";

export interface DexConfig {
  router: Address;
  factory: Address;
  wbnb: Address;
  usdt?: Address;
  flapPortal?: Address;
}

export const DEX: Record<56 | 97, DexConfig> = {
  56: {
    router: BSC.PANCAKE_V2_ROUTER,
    factory: "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73",
    wbnb: BSC.WBNB,
    usdt: "0x55d398326f99059fF775485246999027B3197955",
    flapPortal: BSC.FLAP_PORTAL,
  },
  97: {
    router: "0xD99D1c33F9fC3444f8101754aBC46c52416550D1",
    factory: "0x6725F303b657a9451d8BA641348b6761A6CC7a17",
    wbnb: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd",
  },
};

const routerAbi = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
]);
const factoryAbi = parseAbi(["function getPair(address, address) view returns (address)"]);
const pairAbi = parseAbi([
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 ts)",
  "function token0() view returns (address)",
]);
const portalAbi = parseAbi([
  "function swapExactInput((address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, bytes permitData) params) payable returns (uint256)",
  "function quoteExactInput((address inputToken, address outputToken, uint256 inputAmount) params) returns (uint256)",
  "function getTokenV8Safe(address token) view returns ((uint8 status, uint256 reserve, uint256 circulatingSupply, uint256 price, uint8 tokenVersion, uint256 r, uint256 h, uint256 k, uint256 dexSupplyThresh, address quoteTokenAddress, bool nativeToQuoteSwapEnabled, bytes32 extensionID, uint256 buyTaxRate, uint256 sellTaxRate, address pool, uint256 progress, uint8 lpFeeProfile, uint8 dexId))",
]);
const errorAbi = parseAbi(["error Error(string)", "error Panic(uint256)"]);

export interface SimStep {
  ok: boolean;
  /** Tax measured against the venue's own quote, in percent (0–100). null = could not measure. */
  taxPct: number | null;
  revert?: string;
}

export interface TradingInfo {
  venue: "pancake-v2" | "flap-curve" | "none";
  /** Why trading could not be simulated, when venue is "none" or a step was skipped. */
  note?: string;
  pair?: Address;
  path?: Address[];
  amountInWei?: string;
  buy?: SimStep & { tokensOut?: string };
  sell?: SimStep & { quoteOut?: string; directTransferRevert?: string };
  transfer?: SimStep;
  /**
   * Buy, then immediately sell 90% of the tokens (10% went to the transfer test).
   * lossPct = share of the BNB value that did not come back: DEX/curve fees + taxes + price impact.
   */
  /** The buy tax left only dust, so a sell could not be tested. `sell` is absent. */
  sellUntested?: boolean;
  roundTrip?: { inWei: string; outWei: string; lossPct: number };
  /** Flap curve tokens declare their tax on the Portal (percent). */
  statedTax?: { buyPct: number; sellPct: number };
  flapProgressPct?: number;
  source: ("sim" | "rpc")[];
}

export interface LiquidityInfo {
  pair: Address;
  quoteToken: Address;
  quoteReserve: string;
  tokenReserve: string;
  /** Total pool value (both sides) in USD, null when no USD price is available. */
  liquidityUsd: number | null;
  lpBurnedPct: number;
}

interface SimCall {
  from?: Address;
  to: Address;
  data: Hex;
  value?: bigint;
}
interface SimResult {
  status: Hex;
  returnData: Hex;
  error?: { message?: string; data?: Hex };
}

/** One eth_simulateV1 block. The trader gets 10 BNB via a state override. */
async function simulate(
  client: PublicClient,
  calls: SimCall[],
  blockNumber: bigint,
): Promise<SimResult[]> {
  const r = (await client.request({
    method: "eth_simulateV1" as never,
    params: [
      {
        blockStateCalls: [
          {
            stateOverrides: { [SIM_TRADER]: { balance: "0x8ac7230489e80000" } },
            calls: calls.map((c) => ({
              from: c.from ?? SIM_TRADER,
              to: c.to,
              data: c.data,
              ...(c.value ? { value: `0x${c.value.toString(16)}` } : {}),
            })),
          },
        ],
      },
      `0x${blockNumber.toString(16)}`,
    ] as never,
  })) as unknown as { calls: SimResult[] }[];
  return r[0]?.calls ?? [];
}

export function revertReason(r: SimResult | undefined): string {
  if (!r) return "no result";
  const data = r.error?.data ?? (r.returnData !== "0x" ? r.returnData : undefined);
  if (data && data !== "0x") {
    try {
      const d = decodeErrorResult({ abi: errorAbi, data });
      return d.errorName === "Error" ? String(d.args[0]) : `panic ${String(d.args[0])}`;
    } catch {
      return `custom error ${data.slice(0, 10)}`;
    }
  }
  return r.error?.message?.replace(/^execution reverted:?\s*/, "") || "reverted without a reason";
}

const ok = (r: SimResult | undefined) => r?.status === "0x1";
const u256 = (r: SimResult | undefined) =>
  r && ok(r) && r.returnData.length >= 66 ? BigInt(r.returnData.slice(0, 66)) : 0n;
const pct = (num: bigint, den: bigint): number | null => {
  if (den === 0n) return null;
  if (num >= den) return 0;
  return Math.round(Number(((den - num) * 1_000_000n) / den)) / 10_000;
};
/** Loss on a buy-then-sell of 90% of the tokens, scaled back to 100%. */
const roundTrip = (inWei: bigint, outWei: bigint) => {
  const fair = (inWei * 9n) / 10n;
  return { inWei: inWei.toString(), outWei: outWei.toString(), lossPct: pct(outWei, fair) ?? 0 };
};
const bal = (token: Address, who: Address): SimCall => ({
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [who] }),
});
const approve = (token: Address, spender: Address): SimCall => ({
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] }),
});
const xfer = (token: Address, to: Address, amount: bigint): SimCall => ({
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
});

/** Find the PancakeSwap V2 pool to trade through: TOKEN/WBNB first, else TOKEN/USDT (routed from WBNB). */
export async function findPancakePair(
  client: PublicClient,
  dex: DexConfig,
  token: Address,
  blockNumber: bigint,
): Promise<{ pair: Address; quote: Address; path: Address[] } | null> {
  for (const quote of [dex.wbnb, dex.usdt].filter((q): q is Address => !!q)) {
    const pair = await client.readContract({
      address: dex.factory,
      abi: factoryAbi,
      functionName: "getPair",
      args: [token, quote],
      blockNumber,
    });
    if (pair !== zeroAddress)
      return {
        pair,
        quote,
        path: quote === dex.wbnb ? [dex.wbnb, token] : [dex.wbnb, quote, token],
      };
  }
  return null;
}

/**
 * Buy -> transfer -> sell round trip through PancakeSwap V2, simulated with eth_simulateV1.
 * Taxes are measured against getAmountsOut, so the DEX's own 0.25% fee is not counted as tax.
 */
async function simulatePancake(
  client: PublicClient,
  dex: DexConfig,
  token: Address,
  route: { pair: Address; path: Address[] },
  amountIn: bigint,
  blockNumber: bigint,
): Promise<TradingInfo> {
  const buyPath = route.path;
  const sellPath = [...buyPath].reverse();
  const buy: SimCall = {
    to: dex.router,
    value: amountIn,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "swapExactETHForTokensSupportingFeeOnTransferTokens",
      args: [0n, buyPath, SIM_TRADER, DEADLINE],
    }),
  };
  const quoteBuy: SimCall = {
    to: dex.router,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "getAmountsOut",
      args: [amountIn, buyPath],
    }),
  };
  const lastOut = (r: SimResult | undefined) => {
    if (!ok(r) || !r) return 0n;
    const a = decodeFunctionResult({
      abi: routerAbi,
      functionName: "getAmountsOut",
      data: r.returnData,
    }) as readonly bigint[];
    return a[a.length - 1] ?? 0n;
  };

  // Phase A: how many tokens does the buy give?
  const a = await simulate(client, [quoteBuy, buy, bal(token, SIM_TRADER)], blockNumber);
  const info: TradingInfo = {
    venue: "pancake-v2",
    pair: route.pair,
    path: buyPath,
    amountInWei: amountIn.toString(),
    source: ["sim"],
  };
  const expected = lastOut(a[0]);
  const got = u256(a[2]);
  info.buy = {
    ok: ok(a[1]) && got > 0n,
    taxPct: ok(a[1]) ? pct(got, expected) : null,
    tokensOut: got.toString(),
  };
  if (!ok(a[1])) {
    info.buy.revert = revertReason(a[1]);
    return info;
  }
  if (got === 0n) {
    info.buy.revert = "buy succeeded but no tokens arrived";
    return info;
  }

  // Phase B: transfer 10% to another wallet, then sell the rest.
  const sendAmt = got / 10n;
  const sellAmt = got - sendAmt;
  const quoteSell: SimCall = {
    to: dex.router,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "getAmountsOut",
      args: [sellAmt, sellPath],
    }),
  };
  const sell: SimCall = {
    to: dex.router,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "swapExactTokensForTokensSupportingFeeOnTransferTokens",
      args: [sellAmt, 0n, sellPath, SIM_TRADER, DEADLINE],
    }),
  };
  const b = await simulate(
    client,
    [
      buy,
      xfer(token, SIM_RECEIVER, sendAmt),
      bal(token, SIM_RECEIVER),
      approve(token, dex.router),
      quoteSell,
      sell,
      bal(dex.wbnb, SIM_TRADER),
    ],
    blockNumber,
  );
  const received = u256(b[2]);
  info.transfer = {
    ok: ok(b[1]),
    taxPct: ok(b[1]) ? pct(received, sendAmt) : null,
    ...(ok(b[1]) ? {} : { revert: revertReason(b[1]) }),
  };
  const expectedSell = lastOut(b[4]);
  const out = u256(b[6]);
  // The router hides the token's own reason. Ask the token directly: transfer into the pair.
  const direct = ok(b[5])
    ? undefined
    : (await simulate(client, [buy, xfer(token, route.pair, sellAmt)], blockNumber))[1];
  // The buy tax took (nearly) everything. The pool refuses to swap dust of any token, which proves
  // nothing; only the token itself refusing the transfer still counts as a failed sell.
  if (!ok(b[5]) && expectedSell === 0n && (info.buy.taxPct ?? 0) >= 99 && ok(direct)) {
    if (sendAmt === 0n) info.transfer = undefined;
    info.sellUntested = true;
    info.note = "The buy tax left too little to test selling.";
    return info;
  }
  info.sell = {
    ok: ok(b[5]),
    taxPct: ok(b[5]) ? pct(out, expectedSell) : null,
    quoteOut: out.toString(),
  };
  // Sold through WBNB (or WBNB via USDT), so `out` is in BNB terms.
  if (ok(b[5])) info.roundTrip = roundTrip(amountIn, out);
  if (!ok(b[5])) {
    info.sell.revert = revertReason(b[5]);
    if (!ok(direct)) info.sell.directTransferRevert = revertReason(direct);
  }
  return info;
}

/** Same round trip on the Flap bonding curve (tokens that have not graduated to a DEX yet). */
async function simulateFlap(
  client: PublicClient,
  portal: Address,
  token: Address,
  st: {
    quoteTokenAddress: Address;
    nativeToQuoteSwapEnabled: boolean;
    buyTaxRate: bigint;
    sellTaxRate: bigint;
    progress: bigint;
  },
  amountIn: bigint,
  blockNumber: bigint,
): Promise<TradingInfo> {
  const info: TradingInfo = {
    venue: "flap-curve",
    amountInWei: amountIn.toString(),
    statedTax: { buyPct: Number(st.buyTaxRate) / 100, sellPct: Number(st.sellTaxRate) / 100 },
    flapProgressPct: Math.round(Number((st.progress * 10_000n) / 10n ** 18n)) / 100,
    source: ["rpc", "sim"],
  };
  if (st.quoteTokenAddress !== zeroAddress && !st.nativeToQuoteSwapEnabled) {
    info.note = `curve is priced in ${st.quoteTokenAddress}, not BNB; trade simulation skipped`;
    return info;
  }
  const swap = (input: Address, output: Address, amount: bigint, value?: bigint): SimCall => ({
    to: portal,
    value,
    data: encodeFunctionData({
      abi: portalAbi,
      functionName: "swapExactInput",
      args: [
        {
          inputToken: input,
          outputToken: output,
          inputAmount: amount,
          minOutputAmount: 0n,
          permitData: "0x",
        },
      ],
    }),
  });
  const quote = (input: Address, output: Address, amount: bigint): SimCall => ({
    to: portal,
    data: encodeFunctionData({
      abi: portalAbi,
      functionName: "quoteExactInput",
      args: [{ inputToken: input, outputToken: output, inputAmount: amount }],
    }),
  });
  const buy = swap(zeroAddress, token, amountIn, amountIn);
  const a = await simulate(
    client,
    [quote(zeroAddress, token, amountIn), buy, bal(token, SIM_TRADER)],
    blockNumber,
  );
  const got = u256(a[2]);
  // The Portal's quote already includes the token tax, so a measured tax would read 0. Use statedTax + roundTrip.
  info.buy = { ok: ok(a[1]) && got > 0n, taxPct: null, tokensOut: got.toString() };
  if (!ok(a[1]) || got === 0n) {
    info.buy.revert = ok(a[1]) ? "buy succeeded but no tokens arrived" : revertReason(a[1]);
    return info;
  }
  const sendAmt = got / 10n;
  const sellAmt = got - sendAmt;
  const b = await simulate(
    client,
    [
      buy,
      xfer(token, SIM_RECEIVER, sendAmt),
      bal(token, SIM_RECEIVER),
      approve(token, portal),
      quote(token, zeroAddress, sellAmt),
      swap(token, zeroAddress, sellAmt),
    ],
    blockNumber,
  );
  info.transfer = {
    ok: ok(b[1]),
    taxPct: ok(b[1]) ? pct(u256(b[2]), sendAmt) : null,
    ...(ok(b[1]) ? {} : { revert: revertReason(b[1]) }),
  };
  const out = u256(b[5]);
  info.sell = { ok: ok(b[5]), taxPct: null, quoteOut: out.toString() };
  if (ok(b[5])) info.roundTrip = roundTrip(amountIn, out);
  if (!ok(b[5])) info.sell.revert = revertReason(b[5]);
  return info;
}

export interface TradingOptions {
  /** Which chain's DEX addresses to use (default: the client's chain; use 56 for a mainnet fork). */
  dexChainId?: 56 | 97;
  /** BNB per simulated buy (default 0.01 BNB, smaller for thin pools). */
  amountInWei?: bigint;
}

/** Simulate buy, wallet transfer and sell for a token. Read-only: nothing is ever sent. */
export async function simulateTrading(
  client: PublicClient,
  token: Address,
  chainId: number,
  blockNumber: bigint,
  opts: TradingOptions = {},
): Promise<{ trading: TradingInfo; liquidity: LiquidityInfo | null }> {
  const dexId = opts.dexChainId ?? (chainId === 97 ? 97 : chainId === 56 ? 56 : undefined);
  if (!dexId)
    return {
      trading: { venue: "none", note: `no DEX configured for chain ${chainId}`, source: [] },
      liquidity: null,
    };
  const dex = DEX[dexId];
  // Trades are priced in WBNB: "buying" it with itself would always fail and look like a finding.
  if (token.toLowerCase() === dex.wbnb.toLowerCase())
    return {
      trading: {
        venue: "none",
        note: "this is wrapped BNB, the coin other tokens are traded against",
        source: [],
      },
      liquidity: null,
    };
  let amountIn = opts.amountInWei ?? 10n ** 16n;

  try {
    // Flap tokens still on the bonding curve trade through the Portal, not PancakeSwap.
    if (dex.flapPortal) {
      const st = await client
        .readContract({
          address: dex.flapPortal,
          abi: portalAbi,
          functionName: "getTokenV8Safe",
          args: [token],
          blockNumber,
        })
        .catch(() => null);
      if (st && st.status === 1)
        return {
          trading: await simulateFlap(client, dex.flapPortal, token, st, amountIn, blockNumber),
          liquidity: null,
        };
    }

    const route = await findPancakePair(client, dex, token, blockNumber);
    if (!route)
      return {
        trading: {
          venue: "none",
          note: "no PancakeSwap V2 pool with WBNB or USDT found",
          source: ["rpc"],
        },
        liquidity: null,
      };
    const liquidity = await readLiquidity(client, dex, token, route.pair, route.quote, blockNumber);
    // Keep the buy small relative to the pool so price impact doesn't dominate.
    if (route.quote === dex.wbnb) {
      const cap = BigInt(liquidity.quoteReserve) / 20n;
      if (cap > 0n && cap < amountIn) amountIn = cap;
    }
    if (BigInt(liquidity.quoteReserve) === 0n)
      return {
        trading: {
          venue: "none",
          pair: route.pair,
          note: "pool exists but is empty",
          source: ["rpc"],
        },
        liquidity,
      };
    return {
      trading: await simulatePancake(client, dex, token, route, amountIn, blockNumber),
      liquidity,
    };
  } catch (e) {
    const msg = String(e);
    // shortMessage is viem's one-line summary; the full text has URLs and call dumps.
    const short = String((e as { shortMessage?: string })?.shortMessage ?? msg)
      .split("\n")[0]
      ?.replace(/https?:\/\/\S+/g, "<rpc>")
      .slice(0, 140);
    const note = /simulateV1|not (exist|supported)|-32601/.test(msg)
      ? "RPC does not support eth_simulateV1"
      : /returned no data/.test(msg)
        ? "no PancakeSwap V2 factory or Flap Portal found on this chain"
        : `simulation failed: ${short}`;
    return { trading: { venue: "none", note, source: [] }, liquidity: null };
  }
}

async function readLiquidity(
  client: PublicClient,
  dex: DexConfig,
  token: Address,
  pair: Address,
  quote: Address,
  blockNumber: bigint,
): Promise<LiquidityInfo> {
  const read = <T>(p: Promise<T>) => p;
  const [[r0, r1], token0, lpSupply, lpDead, lpZero] = await Promise.all([
    read(
      client.readContract({
        address: pair,
        abi: pairAbi,
        functionName: "getReserves",
        blockNumber,
      }),
    ),
    read(client.readContract({ address: pair, abi: pairAbi, functionName: "token0", blockNumber })),
    read(
      client.readContract({
        address: pair,
        abi: erc20Abi,
        functionName: "totalSupply",
        blockNumber,
      }),
    ),
    read(
      client.readContract({
        address: pair,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [DEAD],
        blockNumber,
      }),
    ),
    read(
      client.readContract({
        address: pair,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [zeroAddress],
        blockNumber,
      }),
    ),
  ]);
  const tokenIs0 = token0.toLowerCase() === token.toLowerCase();
  const quoteReserve = tokenIs0 ? r1 : r0;
  const tokenReserve = tokenIs0 ? r0 : r1;
  let liquidityUsd: number | null = null;
  if (dex.usdt) {
    if (quote === dex.usdt) liquidityUsd = (2 * Number(quoteReserve)) / 1e18;
    else {
      const bnbUsd = await client
        .readContract({
          address: dex.router,
          abi: routerAbi,
          functionName: "getAmountsOut",
          args: [10n ** 18n, [dex.wbnb, dex.usdt]],
          blockNumber,
        })
        .then((a) => Number(a[1] ?? 0n) / 1e18)
        .catch(() => null);
      if (bnbUsd !== null)
        liquidityUsd = Math.round(((2 * Number(quoteReserve)) / 1e18) * bnbUsd * 100) / 100;
    }
  }
  return {
    pair,
    quoteToken: quote,
    quoteReserve: quoteReserve.toString(),
    tokenReserve: tokenReserve.toString(),
    liquidityUsd,
    lpBurnedPct:
      lpSupply === 0n ? 0 : Math.round(Number(((lpDead + lpZero) * 10_000n) / lpSupply)) / 100,
  };
}
