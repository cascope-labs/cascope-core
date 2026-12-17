import { type Address, type Hex, type PublicClient, getAddress, zeroAddress } from "viem";
import type { Ownership } from "./report.js";
import { SEL } from "./signatures.js";

async function callAddress(
  client: PublicClient,
  to: Address,
  data: Hex,
  blockNumber: bigint,
): Promise<Address | undefined> {
  try {
    const r = await client.call({ to, data, blockNumber });
    if (!r.data || r.data.length !== 66) return undefined;
    // An address return is 12 zero bytes + 20 bytes.
    if (!/^0x0{24}/.test(r.data)) return undefined;
    return getAddress(`0x${r.data.slice(-40)}`);
  } catch {
    return undefined;
  }
}

async function callUint(
  client: PublicClient,
  to: Address,
  data: Hex,
  blockNumber: bigint,
): Promise<bigint | undefined> {
  try {
    const r = await client.call({ to, data, blockNumber });
    return r.data && r.data.length >= 66 ? BigInt(r.data.slice(0, 66)) : undefined;
  } catch {
    return undefined;
  }
}

export async function readOwnership(
  client: PublicClient,
  token: Address,
  blockNumber: bigint,
): Promise<Ownership> {
  let owner = await callAddress(client, token, SEL.owner, blockNumber);
  let ownerFunction: Ownership["ownerFunction"] = owner !== undefined ? "owner" : null;
  if (owner === undefined) {
    owner = await callAddress(client, token, SEL.getOwner, blockNumber);
    if (owner !== undefined) ownerFunction = "getOwner";
  }
  if (owner === undefined)
    return {
      owner: null,
      ownerFunction: null,
      renounced: false,
      ownerType: "none",
      source: ["rpc"],
    };

  const DEAD = "0x000000000000000000000000000000000000dEaD";
  const renounced = owner === zeroAddress || owner === DEAD;
  if (renounced) return { owner, ownerFunction, renounced, ownerType: "none", source: ["rpc"] };

  const code = await client.getCode({ address: owner, blockNumber });
  if (!code || code === "0x")
    return { owner, ownerFunction, renounced, ownerType: "eoa", source: ["rpc"] };

  // Gnosis Safe: getThreshold() + getOwners()
  const threshold = await callUint(client, owner, "0xe75235b8", blockNumber);
  if (threshold !== undefined && threshold > 0n) {
    let owners = 0;
    try {
      const r = await client.call({ to: owner, data: "0xa0e67e2b", blockNumber }); // getOwners()
      if (r.data && r.data.length >= 130) owners = Number(BigInt(`0x${r.data.slice(66, 130)}`));
    } catch {}
    return {
      owner,
      ownerFunction,
      renounced,
      ownerType: "multisig",
      multisig: { threshold: Number(threshold), owners },
      source: ["rpc"],
    };
  }
  // Timelock: OZ getMinDelay() or Compound delay()
  const delay =
    (await callUint(client, owner, "0xf27a0c92", blockNumber)) ??
    (await callUint(client, owner, "0x6a42b8f8", blockNumber));
  if (delay !== undefined) {
    return {
      owner,
      ownerFunction,
      renounced,
      ownerType: "timelock",
      timelockDelaySeconds: Number(delay),
      source: ["rpc"],
    };
  }
  return { owner, ownerFunction, renounced, ownerType: "contract", source: ["rpc"] };
}
