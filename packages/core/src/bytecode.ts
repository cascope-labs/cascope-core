import { type Address, type Hex, getAddress } from "viem";

/**
 * Function selectors a contract dispatches on. Solidity's dispatcher compares the
 * calldata selector against PUSH4 constants (PUSH3 when the selector starts with 0x00).
 * We walk opcodes properly so bytes inside other PUSH data are not misread as opcodes.
 * Limits: hand-written/obfuscated dispatchers can hide selectors, and a PUSH4 constant
 * that is not a selector can show up as a false match (rare).
 */
export function extractSelectors(code: Hex): Hex[] {
  const b = hexToBytes(code);
  const out = new Set<string>();
  // Stop at the metadata/data section: the CBOR-encoded metadata at the end is not code.
  const end = metadataStart(b);
  for (let i = 0; i < end; i++) {
    const op = b[i] as number;
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      if (n === 4 || n === 3) {
        const v = b.subarray(i + 1, i + 1 + n);
        if (v.length === n) {
          const hex = Buffer.from(v).toString("hex").padStart(8, "0");
          if (hex !== "ffffffff" && hex !== "00000000") out.add(`0x${hex}`);
        }
      }
      i += n;
    }
  }
  return [...out].sort() as Hex[];
}

function metadataStart(b: Uint8Array): number {
  // Solidity appends CBOR metadata followed by its 2-byte big-endian length.
  if (b.length < 2) return b.length;
  const len = ((b[b.length - 2] as number) << 8) | (b[b.length - 1] as number);
  const start = b.length - 2 - len;
  // Sanity: metadata starts with a CBOR map (0xa1..0xa5) and is short.
  if (len > 0 && len < 200 && start > 0 && ((b[start] as number) & 0xf0) === 0xa0) return start;
  return b.length;
}

function hexToBytes(h: Hex): Uint8Array {
  return Uint8Array.from(Buffer.from(h.slice(2), "hex"));
}

/** EIP-1167 minimal proxy: returns the implementation address, or null. */
export function parseMinimalClone(code: Hex): Address | null {
  const c = code.toLowerCase();
  const m = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/.exec(c);
  return m ? getAddress(`0x${m[1]}`) : null;
}

/** BSC CAS20 native token: 0xCA52 + 8 zero bytes prefix (see cas20-research). */
export function hasCas20Prefix(address: Address): boolean {
  return address.toLowerCase().startsWith("0xca520000000000000000");
}
