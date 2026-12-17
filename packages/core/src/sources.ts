import { type Address, type Hex, toEventSelector } from "viem";

/**
 * On-chain sources of new BSC assets watched by the Radar (gate G6).
 * Addresses and event topics were checked against BSC mainnet on 2026-12-17:
 * each contract has code and emitted the listed event in recent blocks.
 * See docs/sources.md.
 */
export interface LaunchSource {
  id: "flap" | "fourmeme" | "pancake-v2" | "pancake-v3";
  label: string;
  chainId: 56;
  address: Address;
  event: string;
  topic0: Hex;
}

const src = (s: Omit<LaunchSource, "topic0" | "chainId">): LaunchSource => ({
  ...s,
  chainId: 56,
  topic0: toEventSelector(s.event),
});

export const LAUNCH_SOURCES: readonly LaunchSource[] = [
  src({
    id: "flap",
    label: "Flap Portal",
    address: "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0",
    event:
      "event TokenCreated(uint256 ts, address creator, uint256 nonce, address token, string name, string symbol, string meta)",
  }),
  src({
    id: "fourmeme",
    label: "four.meme TokenManager2",
    address: "0x5c952063c7fc8610FFDB798152D69F0B9550762b",
    event:
      "event TokenCreate(address creator, address token, uint256 requestId, string name, string symbol, uint256 totalSupply, uint256 launchTime, uint256 launchFee)",
  }),
  src({
    id: "pancake-v2",
    label: "PancakeSwap V2 Factory",
    address: "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73",
    event:
      "event PairCreated(address indexed token0, address indexed token1, address pair, uint256)",
  }),
  src({
    id: "pancake-v3",
    label: "PancakeSwap V3 Factory",
    address: "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865",
    event:
      "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)",
  }),
];

/** Well-known BSC mainnet contracts the scanner and simulator use. */
export const BSC = {
  WBNB: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
  PANCAKE_V2_ROUTER: "0x10ED43C718714eb63d5aA57B78B54704E256024E",
  PANCAKE_V3_SWAP_ROUTER: "0x13f4EA83D0bd40E75C8222255bc855a974568Dd4",
  FLAP_PORTAL: "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0",
} as const satisfies Record<string, Address>;
