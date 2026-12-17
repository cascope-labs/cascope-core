/**
 * BSC CAS20 native tokens (BEP-702). Read-only analysis of roles, transfer policies, pause state,
 * supply cap and an exact transfer check. Layout and semantics follow the bsc client code
 * (core/vm/cas20_*.go), which is authoritative over the BEP text. See cas20-research/docs/cas20.md.
 */
import {
  type Address,
  BaseError,
  type Hex,
  type PublicClient,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  keccak256,
  pad,
  parseAbi,
  toEventSelector,
  toHex,
  zeroAddress,
} from "viem";
import type { Source } from "./report.js";
import { explorerRoleGrantees } from "./verified.js";

export const CAS20_FACTORY: Address = getAddress("0xca5f000000000000000000000000000000000000");
export const ACTIVATION_REGISTRY: Address = getAddress(
  "0x7020000000000000000000000000000000000001",
);
export const POLICY_REGISTRY: Address = getAddress("0x7020000000000000000000000000000000000002");
export const PAYMENT_LANE: Address = getAddress("0x0000000000000000000000000000000000002007");

const k = (s: string) => keccak256(toHex(s));

/** ERC-7201 root of the token's `bsc.cas20` namespace. */
export const CAS20_ROOT =
  BigInt(keccak256(pad(toHex(BigInt(k("bsc.cas20")) - 1n), { size: 32 }))) & ~0xffn;
/** Storage slot numbers inside the namespace (core/vm/cas20_storage.go). */
export const CAS20_SLOT = {
  balances: 4n,
  roles: 6n,
  adminCount: 8n,
  transferPolicies: 9n,
  mintPolicy: 10n,
  paused: 11n,
  seizePolicies: 14n,
} as const;
export const slotAt = (n: bigint): Hex => toHex(CAS20_ROOT + n, { size: 32 });
const mapSlot = (key: Hex, base: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [key, base]));
const addrKey = (a: Address): Hex => pad(a.toLowerCase() as Hex, { size: 32 });
export const balanceSlot = (holder: Address): Hex =>
  mapSlot(addrKey(holder), slotAt(CAS20_SLOT.balances));
export const roleSlot = (role: Hex, account: Address): Hex =>
  mapSlot(addrKey(account), mapSlot(role, slotAt(CAS20_SLOT.roles)));

export const FEATURE = {
  asset: k("bsc.cas20_asset"),
  stablecoin: k("bsc.cas20_stablecoin"),
  policyRegistry: k("bsc.policy_registry"),
} as const;

export type Cas20Role =
  | "admin"
  | "mint"
  | "burn"
  | "seize"
  | "pause"
  | "unpause"
  | "metadata"
  | "operator";
export const ROLE_IDS: Record<Cas20Role, Hex> = {
  admin: pad("0x00", { size: 32 }),
  mint: k("MINT_ROLE"),
  burn: k("BURN_ROLE"),
  seize: k("SEIZE_ROLE"),
  pause: k("PAUSE_ROLE"),
  unpause: k("UNPAUSE_ROLE"),
  metadata: k("METADATA_ROLE"),
  operator: k("OPERATOR_ROLE"),
};
export const ROLE_NAMES: Record<Cas20Role, string> = {
  admin: "DEFAULT_ADMIN_ROLE",
  mint: "MINT_ROLE",
  burn: "BURN_ROLE",
  seize: "SEIZE_ROLE",
  pause: "PAUSE_ROLE",
  unpause: "UNPAUSE_ROLE",
  metadata: "METADATA_ROLE",
  operator: "OPERATOR_ROLE",
};

export type PolicyScope =
  | "transfer_sender"
  | "transfer_receiver"
  | "transfer_executor"
  | "mint_receiver"
  | "seize_exempt"
  | "seize_receiver";
export const SCOPE_IDS: Record<PolicyScope, Hex> = {
  transfer_sender: k("TRANSFER_SENDER_POLICY"),
  transfer_receiver: k("TRANSFER_RECEIVER_POLICY"),
  transfer_executor: k("TRANSFER_EXECUTOR_POLICY"),
  mint_receiver: k("MINT_RECEIVER_POLICY"),
  seize_exempt: k("SEIZE_EXEMPT_POLICY"),
  seize_receiver: k("SEIZE_RECEIVER_POLICY"),
};
const SCOPE_TEXT: Record<PolicyScope, string> = {
  transfer_sender: "who may send",
  transfer_receiver: "who may receive",
  transfer_executor: "who may move tokens for others (transferFrom)",
  mint_receiver: "who may receive minted tokens",
  seize_exempt: "who is protected from seizure",
  seize_receiver: "where seized tokens may go",
};

export const ALWAYS_ALLOW = 0n;
export const ALWAYS_BLOCK = 0x0100000000000001n;
export type PolicyKind =
  | "always_allow"
  | "always_block"
  | "blocklist"
  | "allowlist"
  | "union"
  | "intersect"
  | "unknown";
export function policyKind(id: bigint): PolicyKind {
  if (id === ALWAYS_ALLOW) return "always_allow";
  if (id === ALWAYS_BLOCK) return "always_block";
  return (
    (["blocklist", "allowlist", "union", "intersect"] as const)[Number(id >> 56n)] ?? "unknown"
  );
}

export type PauseFeature = "transfer" | "mint" | "burn" | "seize";
const PAUSE_FEATURES: PauseFeature[] = ["transfer", "mint", "burn", "seize"];

export const cas20Abi = parseAbi([
  "function isActivated(bytes32) view returns (bool)",
  "function hasRole(bytes32,address) view returns (bool)",
  "function policyId(bytes32) view returns (uint64)",
  "function isPaused(uint8) view returns (bool)",
  "function supplyCap() view returns (uint256)",
  "function multiplier() view returns (uint256)",
  "function isAuthorized(uint64,address) view returns (bool)",
  "function policyAdmin(uint64) view returns (address)",
  "function compositePolicyChildIds(uint64) view returns (uint64[])",
  "function isPaymentContract(address) view returns (bool)",
  "function transfer(address,uint256) returns (bool)",
]);
const [roleGrantedEvent, cas20CreatedEvent] = parseAbi([
  "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  "event CAS20Created(address indexed token, uint8 indexed variant, string name, string symbol, uint8 decimals, bytes extra)",
]);

/** Custom errors of the CAS20 precompiles (core/vm/cas20_errors.go). */
export const cas20ErrorAbi = parseAbi([
  "error InvalidReceiver(address)",
  "error InvalidSender(address)",
  "error InvalidSpender(address)",
  "error InsufficientBalance(address,uint256,uint256)",
  "error InsufficientAllowance(address,uint256,uint256)",
  "error SupplyCapExceeded(uint256,uint256)",
  "error ContractPaused(uint8)",
  "error AccessControlUnauthorizedAccount(address,bytes32)",
  "error PolicyForbids(bytes32,uint64)",
  "error AccountNotSeizable(address)",
  "error FeatureNotActivated(bytes32)",
  "error InvalidVariant()",
  "error TokenAlreadyExists(address)",
  "error Error(string)",
  "error Panic(uint256)",
]);

const SCOPE_BY_ID = new Map(Object.entries(SCOPE_IDS).map(([s, id]) => [id, s as PolicyScope]));
const ROLE_BY_ID = new Map(Object.entries(ROLE_IDS).map(([r, id]) => [id, r as Cas20Role]));

/** Plain-language text for CAS20 revert data. Returns null for empty or unknown data. */
export function explainCas20Revert(data: Hex | undefined): string | null {
  if (!data || data === "0x") return null;
  try {
    const { errorName, args = [] } = decodeErrorResult({ abi: cas20ErrorAbi, data });
    const a = args as readonly unknown[];
    switch (errorName) {
      case "PolicyForbids": {
        const scope = SCOPE_BY_ID.get(a[0] as Hex);
        const id = a[1] as bigint;
        return `blocked by policy: ${scope ? `${scope.toUpperCase()}_POLICY (${SCOPE_TEXT[scope]})` : a[0]} is ${policyKind(id).replace("_", " ")} 0x${id.toString(16)}`;
      }
      case "ContractPaused":
        return `paused: ${PAUSE_FEATURES[Number(a[0])] ?? a[0]} is paused by the token's pausers`;
      case "InsufficientBalance":
        return "insufficient balance";
      case "AccountNotSeizable":
        return `${a[0]} is exempt from seizure`;
      case "AccessControlUnauthorizedAccount": {
        const role = ROLE_BY_ID.get(a[1] as Hex);
        return `${a[0]} lacks ${role ? ROLE_NAMES[role] : a[1]}`;
      }
      case "FeatureNotActivated":
        return "CAS20 is not activated on this chain";
      default:
        return `${errorName}(${a.map(String).join(", ")})`;
    }
  } catch {
    return `unrecognised revert ${data.slice(0, 10)}`;
  }
}

function revertData(e: unknown): Hex | undefined {
  if (!(e instanceof BaseError)) return undefined;
  const found = e.walk((x) => typeof (x as { data?: unknown }).data === "string") as {
    data?: Hex;
  } | null;
  return found?.data;
}

export interface Cas20Policy {
  scope: PolicyScope;
  /** hex policy id */
  id: Hex;
  kind: PolicyKind;
  /** Who can edit the policy's member list. null = nobody (sentinel, or admin renounced). */
  admin: Address | null;
  /** Composite policies: child ids. */
  children?: Hex[];
}

export interface Cas20RoleHolders {
  role: Cas20Role;
  /** Confirmed with hasRole() at the scan block. */
  holders: Address[];
}

export interface Cas20TransferCheck {
  /** A new wallet holding the token sends 1 unit to another new wallet. */
  ok: boolean;
  reason?: string;
  source: Source[];
}

export interface Cas20Info {
  variant: "asset" | "stablecoin";
  /** Is creation of this variant switched on (ActivationRegistry)? */
  featureActive: boolean | null;
  /** DEFAULT_ADMIN_ROLE holders count (exact, from storage). 0 = roles can never change again. */
  adminCount: number;
  roles: Cas20RoleHolders[];
  /** false when the token is older than the log window: holders granted earlier are not listed. */
  rolesComplete: boolean;
  rolesFromBlock: string;
  policies: Cas20Policy[];
  paused: PauseFeature[];
  /** null = no cap (2^128-1). */
  supplyCap: string | null;
  /** Asset only. 1e18 = balances shown as held. */
  multiplier?: string;
  /** Listed for the BEP-703 payment gas lane. null = unknown. */
  paymentLane: boolean | null;
  /** Can a new holder send and receive? Evaluates every policy and pause flag exactly. */
  freshTransfer: Cas20TransferCheck;
  /** Can a new holder's tokens be taken? (SEIZE_EXEMPT_POLICY does not cover a new wallet.) */
  freshWalletSeizable: boolean | null;
}

export const FRESH_SENDER: Address = getAddress("0x00000000000000000000000000000000ca5c0f20");
export const FRESH_RECEIVER: Address = getAddress("0x00000000000000000000000000000000ca5c0f21");
const NO_CAP = 2n ** 128n - 1n;
/** publicnode serves eth_getLogs up to 10k blocks per request. */
export const LOG_WINDOW = 9_999n;

export function cas20Variant(address: Address): "asset" | "stablecoin" | null {
  const b = Number.parseInt(address.slice(22, 24), 16);
  return b === 0 ? "asset" : b === 1 ? "stablecoin" : null;
}

/** Exact transfer check: eth_call transfer() from `from`, with its balance set by state override. */
export async function checkCas20Transfer(
  client: PublicClient,
  token: Address,
  from: Address,
  to: Address,
  amount: bigint,
  blockNumber: bigint,
): Promise<Cas20TransferCheck> {
  try {
    await client.call({
      account: from,
      to: token,
      data: encodeFunctionData({ abi: cas20Abi, functionName: "transfer", args: [to, amount] }),
      blockNumber,
      stateOverride: [
        {
          address: token,
          stateDiff: [{ slot: balanceSlot(from), value: toHex(amount, { size: 32 }) }],
        },
      ],
    });
    return { ok: true, source: ["sim"] };
  } catch (e) {
    const data = revertData(e);
    if (data === undefined)
      return { ok: false, reason: `check failed: ${String(e).slice(0, 80)}`, source: [] };
    return {
      ok: false,
      reason: explainCas20Revert(data) ?? "reverted without a reason",
      source: ["sim"],
    };
  }
}

export interface ReadCas20Options {
  /** Extra addresses to test with hasRole (creator, known operators). */
  candidates?: Address[];
  /** Etherscan v2 key: full RoleGranted history when the token is older than the log window. */
  explorerApiKey?: string;
}

export async function readCas20(
  client: PublicClient,
  token: Address,
  blockNumber: bigint,
  opts: ReadCas20Options = {},
): Promise<Cas20Info> {
  const variant = cas20Variant(token) ?? "asset";
  const read = <T>(address: Address, functionName: string, args: unknown[] = []) =>
    client
      .readContract({
        address,
        abi: cas20Abi,
        functionName: functionName as never,
        args: args as never,
        blockNumber,
      })
      .then(
        (v) => v as T,
        () => null,
      );

  const scopes = Object.keys(SCOPE_IDS) as PolicyScope[];
  const [featureActive, adminCountRaw, policyIds, pausedFlags, cap, mult, lane] = await Promise.all(
    [
      read<boolean>(ACTIVATION_REGISTRY, "isActivated", [FEATURE[variant]]),
      client
        .getStorageAt({ address: token, slot: slotAt(CAS20_SLOT.adminCount), blockNumber })
        .then((v) => BigInt(v ?? 0)),
      Promise.all(scopes.map((s) => read<bigint>(token, "policyId", [SCOPE_IDS[s]]))),
      Promise.all(PAUSE_FEATURES.map((_, i) => read<boolean>(token, "isPaused", [i]))),
      read<bigint>(token, "supplyCap"),
      variant === "asset" ? read<bigint>(token, "multiplier") : Promise.resolve(null),
      read<boolean>(PAYMENT_LANE, "isPaymentContract", [token]),
    ],
  );

  const policies: Cas20Policy[] = await Promise.all(
    scopes.map(async (scope, i) => {
      const id = policyIds[i] ?? 0n;
      const kind = policyKind(id);
      const sentinel = kind === "always_allow" || kind === "always_block";
      const [admin, children] = await Promise.all([
        sentinel ? null : read<Address>(POLICY_REGISTRY, "policyAdmin", [id]),
        kind === "union" || kind === "intersect"
          ? read<readonly bigint[]>(POLICY_REGISTRY, "compositePolicyChildIds", [id])
          : null,
      ]);
      return {
        scope,
        id: toHex(id),
        kind,
        admin: admin && admin !== zeroAddress ? admin : null,
        ...(children ? { children: children.map((c) => toHex(c)) } : {}),
      };
    }),
  );

  // Role holders: candidates from recent RoleGranted logs + caller hints, confirmed with hasRole.
  const fromBlock = blockNumber > LOG_WINDOW ? blockNumber - LOG_WINDOW : 0n;
  const chainId = await client.getChainId();
  const [granted, created, fromExplorer] = await Promise.all([
    client
      .getLogs({
        address: token,
        event: roleGrantedEvent,
        fromBlock,
        toBlock: blockNumber,
      })
      .catch(() => []),
    client
      .getLogs({
        address: CAS20_FACTORY,
        event: cas20CreatedEvent,
        args: { token },
        fromBlock,
        toBlock: blockNumber,
      })
      .catch(() => []),
    explorerRoleGrantees(
      chainId,
      token,
      toEventSelector(roleGrantedEvent),
      opts.explorerApiKey ?? process.env.ETHERSCAN_API_KEY,
    ),
  ]);
  const candidates = [
    ...new Set(
      [...granted.map((l) => l.args.account), ...fromExplorer, ...(opts.candidates ?? [])]
        .filter((a): a is Address => !!a)
        .map((a) => getAddress(a)),
    ),
  ];
  const roleKeys = Object.keys(ROLE_IDS) as Cas20Role[];
  const roles: Cas20RoleHolders[] = await Promise.all(
    roleKeys.map(async (role) => {
      const has = await Promise.all(
        candidates.map((a) => read<boolean>(token, "hasRole", [ROLE_IDS[role], a])),
      );
      return { role, holders: candidates.filter((_, i) => has[i]) };
    }),
  );

  const freshTransfer = await checkCas20Transfer(
    client,
    token,
    FRESH_SENDER,
    FRESH_RECEIVER,
    1n,
    blockNumber,
  );
  const exempt = policies.find((p) => p.scope === "seize_exempt");
  const exemptAuth = exempt
    ? await read<boolean>(POLICY_REGISTRY, "isAuthorized", [BigInt(exempt.id), FRESH_SENDER])
    : null;

  return {
    variant,
    featureActive,
    adminCount: Number(adminCountRaw),
    roles,
    rolesComplete: created.length > 0 || fromExplorer.length > 0,
    rolesFromBlock: fromBlock.toString(),
    policies,
    paused: PAUSE_FEATURES.filter((_, i) => pausedFlags[i] === true),
    supplyCap: cap === null || cap >= NO_CAP ? null : cap.toString(),
    ...(mult !== null ? { multiplier: mult.toString() } : {}),
    paymentLane: lane,
    freshTransfer,
    freshWalletSeizable: exemptAuth === null ? null : !exemptAuth,
  };
}

/** Is CAS20 creation switched on for each variant? */
export async function cas20Activation(
  client: PublicClient,
): Promise<{ asset: boolean | null; stablecoin: boolean | null; policyRegistry: boolean | null }> {
  const q = (f: Hex) =>
    client
      .readContract({
        address: ACTIVATION_REGISTRY,
        abi: cas20Abi,
        functionName: "isActivated",
        args: [f],
      })
      .catch(() => null);
  const [asset, stablecoin, policyRegistry] = await Promise.all([
    q(FEATURE.asset),
    q(FEATURE.stablecoin),
    q(FEATURE.policyRegistry),
  ]);
  return { asset, stablecoin, policyRegistry };
}
