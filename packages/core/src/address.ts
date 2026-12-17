import { type Address, getAddress, isAddress } from "viem";

export type AddressCheck =
  | { ok: true; address: Address }
  | { ok: false; reason: "empty" | "format" | "checksum" };

/**
 * Validate user input as an address. Accepts all-lowercase or all-uppercase hex
 * (no checksum info) and correctly checksummed mixed case. Rejects mixed case
 * with a bad checksum, because that usually means a typo or a tampered copy.
 */
export function parseAddress(input: string): AddressCheck {
  const s = input.trim();
  if (s.length === 0) return { ok: false, reason: "empty" };
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) return { ok: false, reason: "format" };
  const body = s.slice(2);
  const singleCase = body === body.toLowerCase() || body === body.toUpperCase();
  if (!singleCase && !isAddress(s, { strict: true })) return { ok: false, reason: "checksum" };
  return { ok: true, address: getAddress(s.toLowerCase()) };
}
