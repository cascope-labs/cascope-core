import { type Address, type Hex, type PublicClient, erc20Abi } from "viem";
import { parseAddress } from "./address.js";
import { extractSelectors, hasCas20Prefix } from "./bytecode.js";
import { cas20Flags, cas20Limits, cas20Permissions } from "./cas20-report.js";
import { type Cas20Info, cas20Activation, readCas20 } from "./cas20.js";
import { knownHolderShares } from "./holders.js";
import { identityFlags } from "./impersonation.js";
import { readOwnership } from "./ownership.js";
import { findOwnerRestore, probeAccess } from "./probes.js";
import { detectProxy } from "./proxy.js";
import type { AssetReport, CallableBy, Flag, Permission, ProxyInfo } from "./report.js";
import { ScanError } from "./report.js";
import { watchFailures } from "./rpc.js";
import { PERMISSIONS, PERMISSION_SELECTORS, STANDARD_SELECTORS } from "./signatures.js";
import type { TradingInfo } from "./trading.js";
import { DEX, simulateTrading } from "./trading.js";
import { explorerInfo } from "./verified.js";

export interface ScanOptions {
  /** Pin the scan to a block (default: latest). */
  blockNumber?: bigint;
  /** Addresses that may hold hidden powers (creator, earlier owners). Improves the reversible-renounce check. */
  hints?: { creator?: Address; previousOwners?: Address[]; roleCandidates?: Address[] };
  /** Etherscan v2 key for verified source + creator. Defaults to ETHERSCAN_API_KEY. */
  explorerApiKey?: string;
  /** Run the buy/transfer/sell simulation (default true). */
  simulate?: boolean;
  /** DEX addresses to use when the client's chain id is not 56/97 (e.g. 56 for a local mainnet fork). */
  dexChainId?: 56 | 97;
  /** BNB per simulated buy (default 0.01 BNB). */
  simAmountWei?: bigint;
}

export const LIMITS = [
  "A scan shows what the code and roles allow, not what the owner will do.",
  "'Not detected' does not mean absent: unusual or obfuscated code can hide functions.",
  "Access checks use eth_call at one block. Owners and roles can change afterwards.",
] as const;

const RANK: CallableBy[] = [
  "anyone",
  "owner",
  "role",
  "admin",
  "insider",
  "restricted",
  "nobody_now",
  "not_tested",
];

/** Scan a token. Read-only: only eth_call / eth_simulateV1 / storage reads, nothing is sent. */
export async function scan(
  client: PublicClient,
  input: string,
  opts: ScanOptions = {},
): Promise<AssetReport> {
  const watched = watchFailures(client);
  const incomplete = () =>
    new ScanError(
      "rpc",
      "The chain RPC failed during the scan, so the result would be incomplete.",
    );
  try {
    const report = await scanWith(watched.client, input, opts);
    if (watched.failed()) throw incomplete();
    return report;
  } catch (e) {
    // "Not a token" from a node that was down is an outage, not a finding.
    if (watched.failed()) throw incomplete();
    throw e;
  }
}

async function scanWith(
  client: PublicClient,
  input: string,
  opts: ScanOptions,
): Promise<AssetReport> {
  const parsed = parseAddress(input);
  if (!parsed.ok) throw new ScanError("invalid_address", `Not a valid address (${parsed.reason}).`);
  const address = parsed.address;

  const [chainId, blockNumber] = await Promise.all([
    client.getChainId(),
    opts.blockNumber ?? client.getBlockNumber(),
  ]).catch((e) => {
    throw new ScanError("rpc", `RPC error: ${String(e).slice(0, 120)}`);
  });
  const code = await client.getCode({ address, blockNumber });
  if (!code || code === "0x") {
    if (hasCas20Prefix(address)) {
      const act = await cas20Activation(client);
      throw new ScanError(
        "not_contract",
        act.asset || act.stablecoin
          ? "CAS20 address format, but no CAS20 token exists at this address."
          : "CAS20 address format, but CAS20 token creation is not activated on this chain yet, so no token exists here.",
      );
    }
    throw new ScanError(
      "not_contract",
      "This address has no contract code (a wallet, or nothing deployed).",
    );
  }

  const read = <T>(functionName: "name" | "symbol" | "decimals" | "totalSupply") =>
    client.readContract({ address, abi: erc20Abi, functionName, blockNumber }).then(
      (v) => v as T,
      () => null,
    );
  const [name, symbol, decimals, totalSupply] = await Promise.all([
    read<string>("name"),
    read<string>("symbol"),
    read<number>("decimals"),
    read<bigint>("totalSupply"),
  ]);
  if (totalSupply === null)
    throw new ScanError(
      "not_token",
      "This contract does not answer totalSupply(): not a BEP-20 token.",
    );

  const cas20 = hasCas20Prefix(address) && code === "0xef";
  const [proxy, ownership, explorer] = await Promise.all([
    cas20
      ? Promise.resolve<ProxyInfo>({ isProxy: false, source: ["rpc"] })
      : detectProxy(client, address, code, blockNumber),
    readOwnership(client, address, blockNumber),
    explorerInfo(chainId, address, opts.explorerApiKey),
  ]);

  // Analyse the proxy's own code plus the implementation's.
  let selectors: Hex[] = cas20 ? [] : extractSelectors(code);
  if (proxy.implementation) {
    const implCode = await client.getCode({ address: proxy.implementation, blockNumber });
    if (implCode && implCode !== "0x")
      selectors = [...new Set([...selectors, ...extractSelectors(implCode)])].sort() as Hex[];
  }
  const selectorSet = new Set(selectors);

  const permissions: Permission[] = [];
  for (const def of PERMISSIONS) {
    const matched = def.signatures.filter((sig) =>
      [...PERMISSION_SELECTORS].some(([sel, m]) => m.signature === sig && selectorSet.has(sel)),
    );
    const p: Permission = {
      id: def.id,
      label: def.label,
      present: "not_detected",
      evidence: [],
      source: [],
    };
    if (def.id === "upgrade" && proxy.upgradeable) {
      p.present = "yes";
      p.callableBy = "admin";
      p.holder = proxy.admin ?? null;
      p.evidence.push(
        proxy.kind === "beacon"
          ? `beacon proxy: logic comes from beacon ${proxy.beacon}`
          : `${proxy.kind} proxy, implementation ${proxy.implementation}${proxy.admin ? `, admin ${proxy.admin}` : ""}`,
      );
      p.source.push("rpc");
    }
    if (matched.length > 0) {
      p.present = "yes";
      p.source.push("bytecode");
      const probes = await Promise.all(
        matched.map((sig) => probeAccess(client, address, sig, ownership.owner, blockNumber)),
      );
      matched.forEach((sig, i) => {
        p.evidence.push(`function ${sig} found in bytecode`);
        const pr = probes[i];
        if (pr) p.evidence.push(pr.evidence);
      });
      const best = probes
        .map((r) => r.callableBy)
        .sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0];
      if (best && (!p.callableBy || RANK.indexOf(best) < RANK.indexOf(p.callableBy)))
        p.callableBy = best;
      if (p.callableBy === "owner") p.holder = ownership.owner;
      if (probes.some((r) => r.callableBy !== "not_tested")) p.source.push("sim");
    }
    if (def.note && p.present === "yes") p.evidence.push(def.note);
    permissions.push(p);
  }

  // Reversible renounce: only meaningful when owner() exists and reads zero.
  const rr: Permission = {
    id: "renounce_reversible",
    label: "Take back a renounced ownership",
    present: "not_detected",
    evidence: [],
    source: [],
  };
  if (ownership.ownerFunction && ownership.renounced) {
    const candidates = [
      ...new Set(
        [
          opts.hints?.creator,
          explorer.creator ?? undefined,
          ...(opts.hints?.previousOwners ?? []),
        ].filter((a): a is Address => !!a),
      ),
    ];
    const unknown = selectors.filter(
      (s) => !STANDARD_SELECTORS.has(s) && !PERMISSION_SELECTORS.has(s),
    );
    if (candidates.length === 0) {
      rr.callableBy = "not_tested";
      rr.evidence.push(
        "creator unknown (no explorer key or hint), so the restore check did not run",
      );
    } else {
      const found = await findOwnerRestore(client, address, candidates, unknown, blockNumber);
      if (found === null) {
        rr.callableBy = "not_tested";
        rr.evidence.push("RPC does not support eth_simulateV1");
      } else if (found.length > 0) {
        rr.present = "yes";
        rr.callableBy = "insider";
        rr.evidence.push(...found);
        rr.source.push("sim");
      } else {
        rr.evidence.push(
          `checked ${Math.min(unknown.length, 40)} unrecognised functions from ${candidates.length} candidate caller(s): none restores ownership`,
        );
        rr.source.push("sim");
      }
    }
  }
  permissions.push(rr);

  let cas20Info: Cas20Info | undefined;
  if (cas20) {
    cas20Info = await readCas20(client, address, blockNumber, {
      candidates: [
        opts.hints?.creator,
        explorer.creator ?? undefined,
        ...(opts.hints?.previousOwners ?? []),
        ...(opts.hints?.roleCandidates ?? []),
      ].filter((a): a is Address => !!a),
      explorerApiKey: opts.explorerApiKey,
    });
    permissions.splice(0, permissions.length, ...cas20Permissions(cas20Info));
  }

  const sim =
    opts.simulate === false
      ? null
      : await simulateTrading(client, address, chainId, blockNumber, {
          dexChainId: opts.dexChainId,
          amountInWei: opts.simAmountWei,
        });
  const creator = explorer.creator ?? opts.hints?.creator ?? null;
  const holders = await knownHolderShares(
    client,
    address,
    totalSupply,
    {
      owner: ownership.owner,
      creator,
      pool: sim?.liquidity?.pair ?? null,
      curve: sim?.trading.venue === "flap-curve" ? flapPortalFor(chainId, opts.dexChainId) : null,
    },
    blockNumber,
  );

  return {
    reportVersion: 1,
    address,
    chainId,
    blockNumber: blockNumber.toString(),
    scannedAt: new Date().toISOString(),
    standard: cas20 ? "cas20" : "bep20",
    basics: {
      name,
      symbol,
      decimals,
      totalSupply: totalSupply.toString(),
      verifiedSource: explorer.verified,
      contractName: explorer.contractName,
      creator,
    },
    ownership,
    proxy,
    permissions,
    flags: [
      ...identityFlags(address, chainId, name, symbol),
      ...(cas20Info ? cas20Flags(cas20Info) : []),
      ...buildFlags(permissions, ownership, proxy),
      ...tradingFlags(sim?.trading),
    ],
    ...(sim ? { trading: sim.trading, liquidity: sim.liquidity } : {}),
    holders,
    ...(cas20Info ? { cas20: cas20Info } : {}),
    selectors,
    limits: [...LIMITS, ...(cas20Info ? cas20Limits(cas20Info) : [])],
  };
}

function buildFlags(
  perms: Permission[],
  own: AssetReport["ownership"],
  proxy: AssetReport["proxy"],
): Flag[] {
  const flags: Flag[] = [];
  const live = perms.filter(
    (p) =>
      p.present === "yes" &&
      ["owner", "admin", "role", "anyone", "insider"].includes(p.callableBy ?? ""),
  );
  if (live.length > 0)
    flags.push({
      code: "powers",
      text: `${live.length} active special power(s): ${live.map((p) => p.label.toLowerCase()).join(", ")}.`,
    });
  if (own.renounced) flags.push({ code: "renounced", text: "owner() reads zero (renounced)." });
  const rr = perms.find((p) => p.id === "renounce_reversible");
  if (rr?.present === "yes")
    flags.push({
      code: "renounce_reversible",
      text: "Ownership looks renounced but can be taken back.",
      evidence: rr.evidence[0],
    });
  if (proxy.isProxy && proxy.upgradeable)
    flags.push({
      code: "upgradeable",
      text: "The contract logic can be replaced at any time by its admin.",
    });
  if (proxy.kind === "minimal-clone")
    flags.push({
      code: "clone",
      text: "Minimal clone of a shared implementation (logic cannot be replaced).",
    });
  const anyone = perms.filter((p) => p.callableBy === "anyone");
  if (anyone.length)
    flags.push({
      code: "anyone",
      text: `Anyone can call: ${anyone.map((p) => p.label.toLowerCase()).join(", ")}. Check whether this is intended.`,
    });
  return flags;
}

function tradingFlags(t: TradingInfo | undefined): Flag[] {
  if (!t) return [];
  const f: Flag[] = [];
  if (t.venue === "none")
    return [
      { code: "no_trading_sim", text: `Trading not simulated: ${t.note ?? "no pool found"}.` },
    ];
  if (t.buy && !t.buy.ok) f.push({ code: "buy_fails", text: `Buying fails: ${t.buy.revert}.` });
  if (t.sell && !t.sell.ok)
    f.push({
      code: "sell_fails",
      text: `Selling fails (possible honeypot): ${t.sell.directTransferRevert ?? t.sell.revert}.`,
      evidence: t.sell.revert,
    });
  if (t.sellUntested)
    f.push({
      code: "sell_untested",
      text: "The buy tax takes almost everything, so there was nothing left to test selling with.",
    });
  if (t.transfer && !t.transfer.ok)
    f.push({
      code: "transfer_fails",
      text: `Wallet-to-wallet transfer fails: ${t.transfer.revert}.`,
    });
  const high = (n: number | null | undefined) => n !== null && n !== undefined && n >= 10;
  if (high(t.buy?.taxPct)) f.push({ code: "buy_tax", text: `Buy tax about ${t.buy?.taxPct}%.` });
  if (high(t.sell?.taxPct))
    f.push({ code: "sell_tax", text: `Sell tax about ${t.sell?.taxPct}%.` });
  if (high(t.transfer?.taxPct))
    f.push({ code: "transfer_tax", text: `Transfer tax about ${t.transfer?.taxPct}%.` });
  if (t.statedTax && (t.statedTax.buyPct >= 10 || t.statedTax.sellPct >= 10))
    f.push({
      code: "stated_tax",
      text: `Flap tax ${t.statedTax.buyPct}% buy / ${t.statedTax.sellPct}% sell.`,
    });
  return f;
}

function flapPortalFor(chainId: number, dexChainId?: 56 | 97): Address | null {
  const id = dexChainId ?? (chainId === 56 || chainId === 97 ? chainId : undefined);
  return id ? (DEX[id].flapPortal ?? null) : null;
}
