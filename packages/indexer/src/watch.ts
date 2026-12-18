import {
  PERMISSION_SELECTORS,
  ROLE_IDS,
  ROLE_NAMES,
  SCOPE_IDS,
  STANDARD_SELECTORS,
  type ScanOptions,
  scan as coreScan,
  policyKind,
} from "@cascope/core";
import {
  type Address,
  type Hex,
  type Log,
  type PublicClient,
  decodeEventLog,
  decodeFunctionData,
  getAddress,
  parseAbi,
  parseAbiItem,
  toEventSelector,
  toHex,
  zeroAddress,
} from "viem";
import type { NewAlert, RadarStore, ScanSummary, Severity } from "./db.js";
import { safeError } from "./indexer.js";
import { summarize } from "./summary.js";

/**
 * Admin events worth an alert. OZ and CAS20 share some names but not topic0
 * (e.g. Paused(address) vs CAS20 Paused(address indexed,uint8[])).
 */
export const ADMIN_EVENTS = parseAbi([
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "event Paused(address account)",
  "event Unpaused(address account)",
  "event Upgraded(address indexed implementation)",
  "event AdminChanged(address previousAdmin, address newAdmin)",
  "event BeaconUpgraded(address indexed beacon)",
  "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)",
  // CAS20 native (BEP-702)
  "event Paused(address indexed caller, uint8[] features)",
  "event Unpaused(address indexed caller, uint8[] features)",
  "event PolicyUpdated(bytes32 indexed scope, uint64 previousPolicyId, uint64 newPolicyId)",
  "event LastAdminRenounced(address account)",
  "event SupplyCapUpdated(address caller, uint256 previousCap, uint256 newCap)",
  "event MultiplierUpdated(uint256 newMultiplier)",
]);
const ADMIN_TOPICS = [...new Set(ADMIN_EVENTS.map((e) => toEventSelector(e)))];

const ROLE_BY_ID = new Map(
  Object.entries(ROLE_IDS).map(([k, v]) => [v, k as keyof typeof ROLE_IDS]),
);
const SCOPE_BY_ID = new Map(Object.entries(SCOPE_IDS).map(([k, v]) => [v, k]));
const FEATURES = ["transfer", "mint", "burn", "seize"];
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type Interp = { kind: string; severity: Severity; title: string; detail: string[] };

/** Turn one decoded admin event into a plain-language alert. */
export function interpretEvent(name: string, args: Record<string, unknown>): Interp | null {
  const a = (k: string) => String(args[k] ?? "");
  switch (name) {
    case "OwnershipTransferred": {
      const to = a("newOwner");
      if (to.toLowerCase() === zeroAddress)
        return {
          kind: "owner_renounced",
          severity: "info",
          title: "Ownership renounced",
          detail: [`owner() is now zero (was ${a("previousOwner")})`],
        };
      return {
        kind: "owner_changed",
        severity: "high",
        title: "Ownership transferred",
        detail: [`from ${a("previousOwner")}`, `to ${to}`],
      };
    }
    case "Paused": {
      const f = args.features as readonly number[] | undefined;
      return {
        kind: "paused",
        severity: "high",
        title: f ? `Paused: ${f.map((x) => FEATURES[x] ?? x).join(", ")}` : "Token paused",
        detail: [`by ${a(f ? "caller" : "account")}`],
      };
    }
    case "Unpaused": {
      const f = args.features as readonly number[] | undefined;
      return {
        kind: "unpaused",
        severity: "info",
        title: f ? `Unpaused: ${f.map((x) => FEATURES[x] ?? x).join(", ")}` : "Token unpaused",
        detail: [`by ${a(f ? "caller" : "account")}`],
      };
    }
    case "Upgraded":
      return {
        kind: "upgraded",
        severity: "high",
        title: "Contract logic replaced (proxy upgrade)",
        detail: [`new implementation ${a("implementation")}`],
      };
    case "BeaconUpgraded":
      return {
        kind: "upgraded",
        severity: "high",
        title: "Beacon changed (logic replaced)",
        detail: [`new beacon ${a("beacon")}`],
      };
    case "AdminChanged":
      return {
        kind: "proxy_admin_changed",
        severity: "high",
        title: "Proxy admin changed",
        detail: [`from ${a("previousAdmin")}`, `to ${a("newAdmin")}`],
      };
    case "RoleGranted":
    case "RoleRevoked": {
      const role = ROLE_BY_ID.get(a("role") as Hex);
      const roleName = role ? ROLE_NAMES[role] : a("role");
      const granted = name === "RoleGranted";
      const strong = role && ["admin", "mint", "seize", "pause"].includes(role);
      return {
        kind: granted ? "role_granted" : "role_revoked",
        severity: granted && strong ? "high" : "warn",
        title: `${roleName} ${granted ? "granted to" : "revoked from"} ${short(a("account"))}`,
        detail: [`account ${a("account")}`, `by ${a("sender")}`],
      };
    }
    case "PolicyUpdated": {
      const scope = SCOPE_BY_ID.get(a("scope") as Hex) ?? a("scope");
      const prev = BigInt(a("previousPolicyId") || 0);
      const next = BigInt(a("newPolicyId") || 0);
      return {
        kind: "policy_changed",
        severity: "high",
        title: `${scope.toUpperCase()}_POLICY changed: ${policyKind(prev).replace("_", " ")} → ${policyKind(next).replace("_", " ")}`,
        detail: [`policy ${toHex(prev)} → ${toHex(next)}`],
      };
    }
    case "LastAdminRenounced":
      return {
        kind: "admin_renounced",
        severity: "info",
        title: "Last admin renounced: roles and policies are now frozen",
        detail: [`by ${a("account")}`],
      };
    case "SupplyCapUpdated":
      return {
        kind: "supply_cap",
        severity: "warn",
        title: "Supply cap changed",
        detail: [`${a("previousCap")} → ${a("newCap")} (raw units)`],
      };
    case "MultiplierUpdated":
      return {
        kind: "multiplier",
        severity: "high",
        title: "Balance multiplier changed (displayed balances change)",
        detail: [`new multiplier ${a("newMultiplier")} (1e18 = 1.0)`],
      };
  }
  return null;
}

/** Changes between two scans of the same token. */
export function diffSummaries(before: ScanSummary, after: ScanSummary): Interp[] {
  const out: Interp[] = [];
  const added = after.powers.filter((p) => !before.powers.includes(p));
  const removed = before.powers.filter((p) => !after.powers.includes(p));
  if (added.length)
    out.push({
      kind: "diff_powers_added",
      severity: "high",
      title: `New active power(s): ${added.join(", ")}`,
      detail: [
        `before: ${before.powers.join(", ") || "none"}`,
        `now: ${after.powers.join(", ") || "none"}`,
      ],
    });
  if (removed.length)
    out.push({
      kind: "diff_powers_removed",
      severity: "info",
      title: `Power(s) no longer active: ${removed.join(", ")}`,
      detail: [`now: ${after.powers.join(", ") || "none"}`],
    });
  if (before.sellOk !== false && after.sellOk === false)
    out.push({
      kind: "diff_sell_fails",
      severity: "high",
      title: "Selling now fails",
      detail: [
        before.sellOk
          ? "the sell simulation succeeded before and fails now"
          : "the sell simulation fails now; it could not be tested before",
      ],
    });
  if (before.sellOk === false && after.sellOk === true)
    out.push({ kind: "diff_sell_ok", severity: "info", title: "Selling works again", detail: [] });
  const tax = (n: string, x: number | null, y: number | null) => {
    if (x === null || y === null || Math.abs(x - y) < 1) return;
    out.push({
      kind: `diff_${n}_tax`,
      severity: y > x ? "high" : "info",
      title: `${n === "buy" ? "Buy" : "Sell"} tax ${x}% → ${y}%`,
      detail: [],
    });
  };
  tax("buy", before.buyTaxPct, after.buyTaxPct);
  tax("sell", before.sellTaxPct, after.sellTaxPct);
  if (before.owner !== undefined && after.owner !== undefined && before.owner !== after.owner)
    out.push({
      kind: "diff_owner",
      severity: after.owner ? "high" : "info",
      title: after.owner ? "Owner changed" : "Owner is now none / renounced",
      detail: [`before ${before.owner ?? "none"}`, `now ${after.owner ?? "none"}`],
    });
  const newFlags = after.flags.filter(
    (f) => !before.flags.includes(f) && f !== "powers" && !f.startsWith("diff_"),
  );
  if (newFlags.length)
    out.push({
      kind: "diff_flags",
      severity: "warn",
      title: `New note(s): ${newFlags.join(", ")}`,
      detail: [after.line],
    });
  return out;
}

export interface WatcherOptions {
  confirmations?: number;
  /** Blocks per eth_getLogs (default 2000). */
  chunk?: number;
  /** Look at every transaction in new blocks for admin calls to watched tokens (default true). */
  txScan?: boolean;
  /** Max blocks whose transactions are read per tick (bounds RPC use while catching up). */
  txScanBlocks?: number;
  /** Backstop re-scan of every watched token, catches changes with no event and no direct call. */
  rescanMs?: number;
  startBlock?: bigint;
  scanOptions?: ScanOptions;
  scanFn?: typeof coreScan;
  log?: (m: string) => void;
}

/**
 * Watchlist monitor. Works on confirmed blocks only, so alerts are never retracted.
 * Three detectors: admin events (logs), admin calls (transactions to the token), and a
 * re-scan diff after any trigger (plus a periodic backstop).
 */
export class Watcher {
  private conf: bigint;

  constructor(
    private client: PublicClient,
    private store: RadarStore,
    private chainId: number,
    private opts: WatcherOptions = {},
  ) {
    this.conf = BigInt(opts.confirmations ?? 15);
  }

  private key = () => `watch-cursor:${this.chainId}`;

  private async rescan(
    token: string,
    trigger: { tx: string; block: bigint | null; kinds?: string[] },
  ): Promise<number> {
    const w = this.store.listWatch(this.chainId).find((x) => x.token === token);
    if (!w) return 0;
    let after: ScanSummary;
    try {
      after = summarize(
        await (this.opts.scanFn ?? coreScan)(this.client, token as Address, this.opts.scanOptions),
      );
    } catch (e) {
      this.opts.log?.(`rescan ${token} failed: ${safeError(e)}`);
      return 0;
    }
    let n = 0;
    if (w.lastSummary)
      for (const d of diffSummaries(w.lastSummary, after)) {
        // Already reported by the event itself.
        if (d.kind === "diff_owner" && trigger.kinds?.some((k) => k.startsWith("owner_"))) continue;
        if (
          this.store.insertAlert({
            chainId: this.chainId,
            token,
            ...d,
            blockNumber: trigger.block,
            txHash: trigger.tx,
            logIndex: -2,
          })
        )
          n++;
      }
    this.store.setWatchSummary(this.chainId, token, after);
    return n;
  }

  private async adminCalls(
    from: bigint,
    to: bigint,
    watched: Map<string, ScanSummary | null>,
  ): Promise<NewAlert[]> {
    const out: NewAlert[] = [];
    const blocks = await Promise.all(
      Array.from({ length: Number(to - from + 1n) }, (_, i) =>
        this.client.getBlock({ blockNumber: from + BigInt(i), includeTransactions: true }),
      ),
    );
    for (const b of blocks)
      for (const tx of b.transactions) {
        if (!tx.to) continue;
        const token = getAddress(tx.to);
        if (!watched.has(token) || tx.input.length < 10) continue;
        const sel = tx.input.slice(0, 10) as Hex;
        if (STANDARD_SELECTORS.has(sel)) continue;
        const known = PERMISSION_SELECTORS.get(sel);
        const owner = watched.get(token)?.owner ?? null;
        if (!known && (!owner || owner.toLowerCase() !== tx.from.toLowerCase())) continue;
        const receipt = await this.client.getTransactionReceipt({ hash: tx.hash });
        if (receipt.status !== "success") continue; // a failed call changes nothing
        let call = sel as string;
        if (known) {
          try {
            const fn = parseAbiItem(`function ${known.signature}`);
            const { args } = decodeFunctionData({ abi: [fn], data: tx.input });
            call = `${known.signature.split("(")[0]}(${(args ?? []).map(String).join(", ")})`;
          } catch {
            call = known.signature;
          }
        }
        out.push({
          chainId: this.chainId,
          token,
          kind: known ? `call_${known.def.id}` : "call_unknown",
          severity: known ? "high" : "warn",
          title: known
            ? `${known.def.label}: ${call}`
            : `Owner called an unrecognised function ${sel}`,
          detail: [`called by ${tx.from}`, ...(known?.def.note ? [known.def.note] : [])],
          blockNumber: b.number,
          txHash: tx.hash,
          logIndex: -1,
        });
      }
    return out;
  }

  async tick(): Promise<{ cursor: bigint; alerts: number }> {
    const head = await this.client.getBlockNumber();
    const safe = head - this.conf;
    const stored = this.store.getMeta(this.key());
    let cursor = stored ? BigInt(stored) : (this.opts.startBlock ?? safe) - 1n;
    if (!stored) this.store.setMeta(this.key(), cursor.toString());
    let alerts = 0;
    const list = this.store.listWatch(this.chainId);

    // Baseline scan for newly watched tokens (no alerts for what was already there).
    for (const w of list.filter((x) => !x.lastSummary))
      await this.rescan(w.token, { tx: "baseline", block: null });

    if (safe > cursor) {
      const maxTx = BigInt(this.opts.txScanBlocks ?? 400);
      const chunk = BigInt(this.opts.chunk ?? 2000);
      let to = cursor + chunk < safe ? cursor + chunk : safe;
      const txScan = (this.opts.txScan ?? true) && list.length > 0;
      if (txScan && to - cursor > maxTx) to = cursor + maxTx;
      const watched = new Map(
        this.store.listWatch(this.chainId).map((w) => [w.token, w.lastSummary] as const),
      );
      const found: NewAlert[] = [];
      if (watched.size) {
        const logs = (await this.client.request({
          method: "eth_getLogs",
          params: [
            {
              address: [...watched.keys()] as Address[],
              topics: [ADMIN_TOPICS],
              fromBlock: toHex(cursor + 1n),
              toBlock: toHex(to),
            },
          ],
        })) as unknown as Log[];
        for (const l of logs) {
          try {
            const { eventName, args } = decodeEventLog({
              abi: ADMIN_EVENTS,
              data: l.data,
              topics: l.topics,
            });
            const it = interpretEvent(eventName, args as unknown as Record<string, unknown>);
            if (it && l.transactionHash)
              found.push({
                chainId: this.chainId,
                token: getAddress(l.address),
                ...it,
                blockNumber: l.blockNumber,
                txHash: l.transactionHash,
                logIndex: Number(l.logIndex),
              });
          } catch {}
        }
        if (txScan) {
          // A call whose transaction already produced an event alert adds nothing.
          const withEvent = new Set(found.map((a) => `${a.token}:${a.txHash}`));
          for (const c of await this.adminCalls(cursor + 1n, to, watched))
            if (!withEvent.has(`${c.token}:${c.txHash}`)) found.push(c);
        }
      }
      const end = to;
      this.store.tx(() => {
        for (const a of found) if (this.store.insertAlert(a)) alerts++;
        this.store.setMeta(this.key(), end.toString());
      });
      cursor = end;
      // Re-scan each token that had activity, once, and alert on what changed.
      const touched = new Map<string, NewAlert[]>();
      for (const a of found) touched.set(a.token, [...(touched.get(a.token) ?? []), a]);
      for (const [token, as] of touched) {
        const last = as[as.length - 1] as NewAlert;
        alerts += await this.rescan(token, {
          tx: last.txHash,
          block: last.blockNumber,
          kinds: as.map((a) => a.kind),
        });
      }
    }

    // Backstop: changes with no event and no direct call (e.g. via another contract).
    const every = this.opts.rescanMs ?? 30 * 60_000;
    const due = this.store
      .listWatch(this.chainId)
      .filter((w) => w.lastScanAt && Date.now() - new Date(w.lastScanAt).getTime() > every)
      .slice(0, 2);
    for (const w of due)
      alerts += await this.rescan(w.token, {
        tx: `rescan:${new Date().toISOString()}`,
        block: null,
      });
    return { cursor, alerts };
  }

  async run(signal: AbortSignal, pollMs = 2000): Promise<void> {
    const { sleep } = await import("./indexer.js");
    while (!signal.aborted) {
      try {
        const r = await this.tick();
        if (r.alerts) this.opts.log?.(`watch: ${r.alerts} new alert(s) up to block ${r.cursor}`);
      } catch (e) {
        this.opts.log?.(`watch tick failed: ${safeError(e)}`);
      }
      await sleep(pollMs, signal);
    }
  }
}
