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

/**
 * Accounts that ever received a CAS20 role (RoleGranted topic2), from the explorer's full log
 * history. Used when the token is older than the RPC's log window. Returns [] without a key.
 */
export async function explorerRoleGrantees(
  chainId: number,
  token: Address,
  roleGrantedTopic: string,
  apiKey: string | undefined = process.env.ETHERSCAN_API_KEY,
  fetchImpl: typeof fetch = fetch,
): Promise<Address[]> {
  if (!apiKey) return [];
  const url = `https://api.etherscan.io/v2/api?chainid=${chainId}&apikey=${encodeURIComponent(apiKey)}&module=logs&action=getLogs&fromBlock=0&toBlock=latest&address=${token}&topic0=${roleGrantedTopic}`;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    const json = (await res.json()) as { result: unknown };
    if (!Array.isArray(json.result)) return [];
    return (json.result as { topics?: string[] }[])
      .map((l) => l.topics?.[2])
      .filter((t): t is string => typeof t === "string" && t.length === 66)
      .map((t) => `0x${t.slice(26)}` as Address);
  } catch {
    return [];
  }
}
