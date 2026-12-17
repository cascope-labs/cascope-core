import { type Address, type Hex, type PublicClient, getAddress, zeroAddress } from "viem";
import { parseMinimalClone } from "./bytecode.js";
import type { ProxyInfo } from "./report.js";
import { SEL } from "./signatures.js";

// EIP-1967 storage slots.
export const SLOT = {
  implementation: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
  beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
} as const satisfies Record<string, Hex>;

const slotAddress = (v: Hex | undefined): Address | null => {
  if (!v || BigInt(v) === 0n) return null;
  return getAddress(`0x${v.slice(-40)}`);
};

/** Detects EIP-1167 clones, EIP-1967 (transparent/UUPS) and beacon proxies. */
export async function detectProxy(
  client: PublicClient,
  address: Address,
  code: Hex,
  blockNumber: bigint,
): Promise<ProxyInfo> {
  const clone = parseMinimalClone(code);
  if (clone)
    return {
      isProxy: true,
      kind: "minimal-clone",
      upgradeable: false,
      implementation: clone,
      source: ["bytecode"],
    };

  const read = (slot: Hex) => client.getStorageAt({ address, slot, blockNumber });
  const [impl, admin, beacon] = await Promise.all([
    read(SLOT.implementation),
    read(SLOT.admin),
    read(SLOT.beacon),
  ]);

  const beaconAddr = slotAddress(beacon);
  if (beaconAddr) {
    let implementation: Address | undefined;
    try {
      const r = await client.call({ to: beaconAddr, data: "0x5c60da1b", blockNumber }); // implementation()
      if (r.data && r.data.length >= 66) implementation = getAddress(`0x${r.data.slice(-40)}`);
    } catch {}
    return {
      isProxy: true,
      kind: "beacon",
      upgradeable: true,
      beacon: beaconAddr,
      implementation,
      source: ["rpc"],
    };
  }

  const implAddr = slotAddress(impl);
  if (!implAddr) return { isProxy: false, source: ["rpc"] };
  const adminAddr = slotAddress(admin);
  if (adminAddr) {
    return {
      isProxy: true,
      kind: "eip1967-transparent",
      upgradeable: true,
      implementation: implAddr,
      admin: adminAddr,
      source: ["rpc"],
    };
  }
  // No admin slot: UUPS if the implementation answers proxiableUUID() with the implementation slot.
  try {
    const r = await client.call({ to: implAddr, data: SEL.proxiableUUID, blockNumber });
    if (r.data === SLOT.implementation) {
      return {
        isProxy: true,
        kind: "eip1967-uups",
        upgradeable: true,
        implementation: implAddr,
        admin: null,
        source: ["rpc"],
      };
    }
  } catch {}
  return {
    isProxy: true,
    kind: "eip1967",
    upgradeable: true,
    implementation: implAddr,
    admin: null,
    source: ["rpc"],
  };
}

export const isZero = (a: Address | null | undefined) => !a || a === zeroAddress;
