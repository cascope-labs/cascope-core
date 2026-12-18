import { type Hex, toFunctionSelector } from "viem";
import type { PermissionId } from "./report.js";

export interface PermissionDef {
  id: PermissionId;
  label: string;
  /** Common real-world function signatures for this power. */
  signatures: string[];
  /** Extra context shown with the finding. */
  note?: string;
}

/**
 * Detection table. Each entry lists signatures seen in real BSC tokens. A selector match
 * means "the function exists"; access probes then check who can call it.
 * Add a fixture + test for every new signature (CONTRIBUTING.md).
 */
export const PERMISSIONS: readonly PermissionDef[] = [
  {
    id: "mint",
    label: "Create new tokens",
    signatures: [
      "mint(address,uint256)",
      "mint(uint256)",
      "mintTo(address,uint256)",
      "issue(uint256)",
      "_mint(address,uint256)",
      "minter_mint(address,uint256)",
    ],
  },
  {
    id: "burn_from",
    label: "Burn tokens from other wallets",
    signatures: [
      "burnFrom(address,uint256)",
      "burn(address,uint256)",
      "destroyBlackFunds(address)",
    ],
    note: "Standard burnFrom needs the holder's allowance. It is only a risk when the owner can call it without one.",
  },
  {
    id: "pause",
    label: "Pause all transfers",
    signatures: ["pause()", "setPaused(bool)", "setPause(bool)", "pauseTrading()"],
  },
  {
    id: "blacklist",
    label: "Block or freeze addresses",
    signatures: [
      "setBlacklist(address,bool)",
      "blacklist(address,bool)",
      "blacklist(address)",
      "addBlackList(address)",
      "addToBlacklist(address)",
      "blacklistAddress(address,bool)",
      "setBots(address[],bool)",
      "setBot(address,bool)",
      "setIsBlacklisted(address,bool)",
      "setBlackList(address,bool)",
      "blacklistAddress(address)",
      "addBlacklist(address)",
      "freeze(address)",
      "freezeAccount(address)",
      "freezeAccount(address,bool)",
      "freezeAddress(address)",
    ],
  },
  {
    id: "seize",
    label: "Take tokens from wallets",
    signatures: [
      "recoverFrozenFunds(address,uint256)",
      "wipeFrozenAddress(address)",
      "seize(address)",
      "seize(address,uint256)",
      "forceTransfer(address,address,uint256)",
      "forcedTransfer(address,address,uint256)",
    ],
  },
  {
    id: "set_fee",
    label: "Change buy/sell tax",
    signatures: [
      "setFees(uint256,uint256)",
      "setTax(uint256)",
      "setTaxes(uint256,uint256)",
      "setBuyFee(uint256)",
      "setSellFee(uint256)",
      "setBuyTax(uint256)",
      "setSellTax(uint256)",
      "updateFees(uint256,uint256)",
      "setFee(uint256)",
      "setTaxFeePercent(uint256)",
      "setLiquidityFeePercent(uint256)",
      "setTaxFeePercent(uint256,uint256)",
      "setLiquidityFeePercent(uint256,uint256)",
      "setSwapFees(address,uint256,uint256)",
    ],
  },
  {
    id: "set_max_tx",
    label: "Limit transaction size",
    signatures: [
      "setMaxTx(uint256)",
      "setMaxTxAmount(uint256)",
      "setMaxTxPercent(uint256)",
      "updateMaxTxnAmount(uint256)",
    ],
  },
  {
    id: "set_max_wallet",
    label: "Limit wallet size",
    signatures: [
      "setMaxWallet(uint256)",
      "setMaxWalletSize(uint256)",
      "updateMaxWalletAmount(uint256)",
    ],
  },
  {
    id: "trading_toggle",
    label: "Turn trading on/off",
    signatures: [
      "enableTrading()",
      "openTrading()",
      "setTradingEnabled(bool)",
      "setTrading(bool)",
      "tradingStatus(bool)",
    ],
  },
  {
    id: "upgrade",
    label: "Replace the contract logic",
    signatures: ["upgradeTo(address)", "upgradeToAndCall(address,bytes)"],
  },
];

export const PERMISSION_SELECTORS: ReadonlyMap<Hex, { def: PermissionDef; signature: string }> =
  new Map(
    PERMISSIONS.flatMap((def) =>
      def.signatures.map(
        (signature) => [toFunctionSelector(signature), { def, signature }] as const,
      ),
    ),
  );

/** Standard ERC20 / Ownable / common view functions: never treated as unknown. */
const STANDARD = [
  "name()",
  "symbol()",
  "decimals()",
  "totalSupply()",
  "balanceOf(address)",
  "transfer(address,uint256)",
  "transferFrom(address,address,uint256)",
  "approve(address,uint256)",
  "allowance(address,address)",
  "increaseAllowance(address,uint256)",
  "decreaseAllowance(address,uint256)",
  "owner()",
  "getOwner()",
  "renounceOwnership()",
  "transferOwnership(address)",
  "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
  "nonces(address)",
  "DOMAIN_SEPARATOR()",
  "burn(uint256)",
  "paused()",
  "unpause()",
  "isPair(address)",
  "setPair(address,bool)",
  "supportsInterface(bytes4)",
  "proxiableUUID()",
];

export const STANDARD_SELECTORS: ReadonlySet<Hex> = new Set(
  STANDARD.map((s) => toFunctionSelector(s)),
);

export const SEL = {
  owner: toFunctionSelector("owner()"),
  getOwner: toFunctionSelector("getOwner()"),
  proxiableUUID: toFunctionSelector("proxiableUUID()"),
} as const;
