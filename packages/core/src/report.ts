import type { Address, Hex } from "viem";
import type { Cas20Info } from "./cas20.js";
import type { HolderShare } from "./holders.js";
import type { LiquidityInfo, TradingInfo } from "./trading.js";

/** Where a fact came from. Shown next to every finding. */
export type Source = "rpc" | "bytecode" | "sim" | "indexer" | "explorer" | "spec-sim";

export type PermissionId =
  | "mint"
  | "burn_from"
  | "pause"
  | "blacklist"
  | "set_fee"
  | "set_max_tx"
  | "set_max_wallet"
  | "trading_toggle"
  | "upgrade"
  | "renounce_reversible"
  | "seize"
  | "change_policy"
  | "revalue";

/**
 * Who can actually use a permission, from eth_call probes:
 * owner = works from owner() and reverts for a random address;
 * admin = the proxy admin (upgrades); on CAS20, a DEFAULT_ADMIN_ROLE holder (can grant any role);
 * role = holders of the CAS20 role for this power (listed in holder/evidence);
 * anyone = works from a random address;
 * insider = a former owner/creator can use it although owner() reads zero;
 * restricted = selector exists, but reverted for both (another role, or args we can't guess);
 * nobody_now = owner is renounced and the call reverts for a random address;
 * not_tested = no probe (no args we can build, or the check needs data we don't have).
 */
export type CallableBy =
  | "owner"
  | "admin"
  | "role"
  | "anyone"
  | "insider"
  | "restricted"
  | "nobody_now"
  | "not_tested";

export interface Permission {
  id: PermissionId;
  label: string;
  /** "not_detected" never means "absent": obfuscated code can hide functions. */
  present: "yes" | "not_detected";
  callableBy?: CallableBy;
  holder?: Address | null;
  evidence: string[];
  source: Source[];
}

export type ProxyKind =
  | "eip1967-transparent"
  | "eip1967-uups"
  | "eip1967"
  | "beacon"
  | "minimal-clone";

export interface ProxyInfo {
  isProxy: boolean;
  kind?: ProxyKind;
  /** Can the logic be replaced? Minimal clones (EIP-1167) cannot. */
  upgradeable?: boolean;
  implementation?: Address;
  admin?: Address | null;
  beacon?: Address;
  source: Source[];
}

export type OwnerType = "none" | "eoa" | "multisig" | "timelock" | "contract";

export interface Ownership {
  /** null = the token has no owner()/getOwner() function. */
  owner: Address | null;
  ownerFunction: "owner" | "getOwner" | null;
  renounced: boolean;
  ownerType: OwnerType;
  multisig?: { threshold: number; owners: number };
  timelockDelaySeconds?: number;
  source: Source[];
}

export interface Basics {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  totalSupply: string;
  verifiedSource: boolean | null;
  contractName?: string;
  creator?: Address | null;
}

export interface Flag {
  /** short code, stable across versions */
  code: string;
  text: string;
  evidence?: string;
}

export interface AssetReport {
  reportVersion: 1;
  address: Address;
  chainId: number;
  blockNumber: string;
  scannedAt: string;
  standard: "bep20" | "cas20";
  basics: Basics;
  ownership: Ownership;
  proxy: ProxyInfo;
  permissions: Permission[];
  flags: Flag[];
  /** Trade simulation (absent when the scan ran with simulate: false). */
  trading?: TradingInfo;
  liquidity?: LiquidityInfo | null;
  holders?: HolderShare[];
  /** Native CAS20 details (roles, policies, pause, cap). Present when standard is "cas20". */
  cas20?: Cas20Info;
  /** Function selectors found in the code we analysed (proxy + implementation). */
  selectors: Hex[];
  limits: string[];
}

export type ScanErrorCode = "invalid_address" | "not_contract" | "not_token" | "rpc";

export class ScanError extends Error {
  constructor(
    public code: ScanErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ScanError";
  }
}
