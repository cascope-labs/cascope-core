import { type Address, type Hex, type PublicClient, erc20Abi } from "viem";
import { parseAddress } from "./address.js";
import { extractSelectors, hasCas20Prefix } from "./bytecode.js";
import { readOwnership } from "./ownership.js";
import { findOwnerRestore, probeAccess } from "./probes.js";
import { detectProxy } from "./proxy.js";
import type { AssetReport, CallableBy, Flag, Permission, ProxyInfo } from "./report.js";
import { ScanError } from "./report.js";
import { PERMISSIONS, PERMISSION_SELECTORS, STANDARD_SELECTORS } from "./signatures.js";
import { explorerInfo } from "./verified.js";

export interface ScanOptions {
  /** Pin the scan to a block (default: latest). */
  blockNumber?: bigint;
  /** Addresses that may hold hidden powers (creator, earlier owners). Improves the reversible-renounce check. */
  hints?: { creator?: Address; previousOwners?: Address[] };
  /** Etherscan v2 key for verified source + creator. Defaults to ETHERSCAN_API_KEY. */
  explorerApiKey?: string;
}

export const LIMITS = [
  "A scan shows what the code and roles allow, not what the owner will do.",
  "'Not detected' does not mean absent: unusual or obfuscated code can hide functions.",
  "Access checks use eth_call at one block. Owners and roles can change afterwards.",
] as const;

const RANK: CallableBy[] = [
  "anyone",
  "owner",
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
  if (!code || code === "0x")
    throw new ScanError(
      "not_contract",
      "This address has no contract code (a wallet, or nothing deployed).",
    );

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
      creator: explorer.creator ?? opts.hints?.creator ?? null,
    },
    ownership,
    proxy,
    permissions,
    flags: buildFlags(permissions, ownership, proxy, cas20),
    selectors,
    limits: [
      ...LIMITS,
      ...(cas20
        ? ["CAS20 roles and transfer policies are not analysed yet (CAS20 module in progress)."]
        : []),
    ],
  };
}

function buildFlags(
  perms: Permission[],
  own: AssetReport["ownership"],
  proxy: AssetReport["proxy"],
  cas20: boolean,
): Flag[] {
  const flags: Flag[] = [];
  const live = perms.filter(
    (p) =>
      p.present === "yes" && ["owner", "admin", "anyone", "insider"].includes(p.callableBy ?? ""),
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
  if (cas20) flags.push({ code: "cas20", text: "Native CAS20 asset." });
  return flags;
}
