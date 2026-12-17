import type { Address } from "viem";

export interface ExplorerInfo {
  verified: boolean | null;
  contractName?: string;
  creator?: Address | null;
}

/**
 * Verified-source and creator lookup via the Etherscan v2 multichain API (covers BscScan).
 * Needs ETHERSCAN_API_KEY. Without a key, returns { verified: null } (unknown), never an error.
 */
export async function explorerInfo(
  chainId: number,
  address: Address,
  apiKey: string | undefined = process.env.ETHERSCAN_API_KEY,
  fetchImpl: typeof fetch = fetch,
): Promise<ExplorerInfo> {
  if (!apiKey) return { verified: null };
  const base = `https://api.etherscan.io/v2/api?chainid=${chainId}&apikey=${encodeURIComponent(apiKey)}`;
  const get = async (q: string) => {
    const res = await fetchImpl(`${base}&${q}`, { signal: AbortSignal.timeout(10_000) });
    return (await res.json()) as { status: string; result: unknown };
  };
  try {
    const [src, creation] = await Promise.all([
      get(`module=contract&action=getsourcecode&address=${address}`),
      get(`module=contract&action=getcontractcreation&contractaddresses=${address}`),
    ]);
    const s = Array.isArray(src.result)
      ? (src.result[0] as { SourceCode?: string; ContractName?: string })
      : undefined;
    const c = Array.isArray(creation.result)
      ? (creation.result[0] as { contractCreator?: string })
      : undefined;
    return {
      verified: s ? Boolean(s.SourceCode) : null,
      contractName: s?.ContractName || undefined,
      creator: (c?.contractCreator as Address | undefined) ?? null,
    };
  } catch {
    return { verified: null };
  }
}
