import { bsc, bscTestnet } from "viem/chains";

export type ChainKey = "bsc" | "bsc-testnet";

export interface ChainConfig {
  key: ChainKey;
  id: 56 | 97;
  name: string;
  defaultRpc: string;
  /** Free public endpoints, in the order they are tried (docs/rpc.md). */
  freeRpcs: string[];
  explorer: string;
  viemChain: typeof bsc | typeof bscTestnet;
}

export const CHAINS: Record<ChainKey, ChainConfig> = {
  bsc: {
    key: "bsc",
    id: 56,
    name: "BNB Smart Chain",
    defaultRpc: "https://bsc-rpc.publicnode.com",
    freeRpcs: [
      "https://bsc-rpc.publicnode.com",
      "https://bsc-dataseed.bnbchain.org",
      "https://bsc-dataseed1.defibit.io",
      "https://public-bsc.nownodes.io",
    ],
    explorer: "https://bscscan.com",
    viemChain: bsc,
  },
  "bsc-testnet": {
    key: "bsc-testnet",
    id: 97,
    name: "BNB Smart Chain Testnet",
    defaultRpc: "https://bsc-testnet-rpc.publicnode.com",
    freeRpcs: ["https://bsc-testnet-rpc.publicnode.com"],
    explorer: "https://testnet.bscscan.com",
    viemChain: bscTestnet,
  },
};

export function chainById(id: number): ChainConfig | undefined {
  return Object.values(CHAINS).find((c) => c.id === id);
}
