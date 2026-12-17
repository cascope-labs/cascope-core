import {
  type Address,
  type Hex,
  type PublicClient,
  encodeFunctionData,
  getAddress,
  parseAbiItem,
  zeroAddress,
} from "viem";
import type { CallableBy } from "./report.js";
import { SEL } from "./signatures.js";

/** Random-looking address used as "someone who is not the owner" and as a dummy argument. */
export const PROBE_CALLER: Address = getAddress("0x00000000000000000000000000000000ca5c0fe1");
const PROBE_TARGET: Address = getAddress("0x00000000000000000000000000000000ca5c0fe2");

/** Build calldata for a signature with harmless dummy arguments, or null if we can't. */
export function dummyCalldata(signature: string): Hex | null {
  const item = parseAbiItem(`function ${signature}`);
  if (item.type !== "function") return null;
  const args: unknown[] = [];
  for (const p of item.inputs) {
    if (p.type === "address") args.push(PROBE_TARGET);
    else if (/^uint\d*$/.test(p.type)) args.push(1n);
    else if (p.type === "bool") args.push(true);
    else if (p.type === "address[]") args.push([PROBE_TARGET]);
    else if (p.type === "bytes") args.push("0x");
    else return null;
  }
  return encodeFunctionData({ abi: [item], functionName: item.name, args } as Parameters<
    typeof encodeFunctionData
  >[0]);
}

async function succeeds(
  client: PublicClient,
  from: Address,
  to: Address,
  data: Hex,
  blockNumber: bigint,
): Promise<boolean> {
  try {
    await client.call({ account: from, to, data, blockNumber });
    return true;
  } catch {
    return false;
  }
}

export interface AccessResult {
  callableBy: CallableBy;
  evidence: string;
}

/**
 * Who can call a privileged function, using eth_call only (nothing is sent).
 * Calls once from the owner and once from an unrelated address.
 */
export async function probeAccess(
  client: PublicClient,
  token: Address,
  signature: string,
  owner: Address | null,
  blockNumber: bigint,
): Promise<AccessResult> {
  if (signature.startsWith("upgradeTo"))
    return {
      callableBy: "not_tested",
      evidence: "upgrade access is reported in the proxy section",
    };
  const data = dummyCalldata(signature);
  if (!data)
    return { callableBy: "not_tested", evidence: "no safe dummy arguments for this signature" };
  const ownerLive =
    owner &&
    owner !== zeroAddress &&
    owner.toLowerCase() !== "0x000000000000000000000000000000000000dead";
  const [asOwner, asOther] = await Promise.all([
    ownerLive ? succeeds(client, owner, token, data, blockNumber) : Promise.resolve(false),
    succeeds(client, PROBE_CALLER, token, data, blockNumber),
  ]);
  if (asOther)
    return {
      callableBy: "anyone",
      evidence: `eth_call ${signature} from an unrelated address succeeds`,
    };
  if (asOwner)
    return {
      callableBy: "owner",
      evidence: `eth_call ${signature} succeeds from owner ${owner}, reverts for an unrelated address`,
    };
  if (!ownerLive)
    return {
      callableBy: "nobody_now",
      evidence: `owner is renounced and eth_call ${signature} reverts for an unrelated address`,
    };
  return {
    callableBy: "restricted",
    evidence: `eth_call ${signature} reverts for the owner and for an unrelated address (another role, or arguments we can't guess)`,
  };
}

interface SimCallResult {
  status: Hex;
  returnData: Hex;
}

/**
 * Reversible renounce: owner() reads zero, but some function lets a former insider take it back.
 * For each candidate caller (creator, previous owners) and each unrecognised selector, simulate
 * [candidate calls selector, then owner()] in one eth_simulateV1 block. If owner() is no longer
 * zero, ownership can be restored. Returns evidence strings, empty if nothing was found.
 * Returns null if the RPC doesn't support eth_simulateV1.
 */
export async function findOwnerRestore(
  client: PublicClient,
  token: Address,
  candidates: Address[],
  unknownSelectors: Hex[],
  blockNumber: bigint,
  maxSelectors = 40,
): Promise<string[] | null> {
  const found: string[] = [];
  const sels = unknownSelectors.slice(0, maxSelectors);
  for (const cand of candidates) {
    const results = await Promise.all(
      sels.map(async (sel) => {
        try {
          const r = (await client.request({
            method: "eth_simulateV1" as never,
            params: [
              {
                blockStateCalls: [
                  {
                    calls: [
                      { from: cand, to: token, data: sel },
                      { from: cand, to: token, data: SEL.owner },
                    ],
                  },
                ],
              },
              `0x${blockNumber.toString(16)}`,
            ] as never,
          })) as unknown as { calls: SimCallResult[] }[];
          const calls = r[0]?.calls;
          if (!calls || calls[0]?.status !== "0x1" || !calls[1]?.returnData) return null;
          const after = calls[1].returnData;
          if (after.length !== 66 || BigInt(after) === 0n) return null;
          return `calling ${sel} from ${cand} makes owner() return ${getAddress(`0x${after.slice(-40)}`)} (eth_simulateV1)`;
        } catch (e) {
          if (String(e).includes("does not exist") || String(e).includes("not supported")) throw e;
          return null;
        }
      }),
    ).catch(() => null);
    if (results === null) return null;
    for (const r of results) if (r) found.push(r);
  }
  return found;
}
