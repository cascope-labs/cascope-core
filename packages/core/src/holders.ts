import { type Address, type PublicClient, erc20Abi, zeroAddress } from "viem";

export interface HolderShare {
  /** curve = tokens held by a launchpad bonding curve (e.g. the Flap Portal), not an owner stake. */
  role: "owner" | "creator" | "pool" | "curve" | "burned";
  address: Address;
  pct: number;
}

/**
 * Share of supply held by addresses we already know (owner, creator, DEX pool, burn addresses).
 * Top-holder lists need the indexer and come later.
 */
export async function knownHolderShares(
  client: PublicClient,
  token: Address,
  totalSupply: bigint,
  known: {
    owner?: Address | null;
    creator?: Address | null;
    pool?: Address | null;
    curve?: Address | null;
  },
  blockNumber: bigint,
): Promise<HolderShare[]> {
  if (totalSupply === 0n) return [];
  const entries: [HolderShare["role"], Address][] = [];
  const same = (a?: Address | null, b?: Address | null) =>
    !!a && !!b && a.toLowerCase() === b.toLowerCase();
  if (known.curve) entries.push(["curve", known.curve]);
  if (known.owner && known.owner !== zeroAddress && !same(known.owner, known.curve))
    entries.push(["owner", known.owner]);
  if (known.creator && !same(known.creator, known.owner) && !same(known.creator, known.curve))
    entries.push(["creator", known.creator]);
  if (known.pool) entries.push(["pool", known.pool]);
  entries.push(["burned", "0x000000000000000000000000000000000000dEaD"], ["burned", zeroAddress]);
  const balances = await Promise.all(
    entries.map(([, a]) =>
      client
        .readContract({
          address: token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [a],
          blockNumber,
        })
        .catch(() => 0n),
    ),
  );
  return entries
    .map(([role, address], i) => ({
      role,
      address,
      pct: Math.round(Number(((balances[i] ?? 0n) * 1_000_000n) / totalSupply)) / 10_000,
    }))
    .filter((h) => h.pct > 0 || h.role !== "burned");
}
