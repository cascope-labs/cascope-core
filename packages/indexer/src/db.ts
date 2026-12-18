import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DatabaseSync as DB, StatementSync } from "node:sqlite";

// node:sqlite is built into Node 22 but prints an ExperimentalWarning on load. Hide only that one.
function loadSqlite(): typeof import("node:sqlite") {
  const orig = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
    if (String(w).includes("SQLite")) return;
    (orig as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)("node:sqlite");
  } finally {
    process.emitWarning = orig;
  }
}

export type ItemStatus = "pending" | "confirmed";
export type ScanStatus = "queued" | "running" | "done" | "error";

export interface NewItem {
  chainId: number;
  source: string;
  token: string;
  paired: string | null;
  pool: string | null;
  creator: string | null;
  name: string | null;
  symbol: string | null;
  blockNumber: bigint;
  blockHash: string;
  txHash: string;
  logIndex: number;
}

export interface ScanSummary {
  standard: "bep20" | "cas20";
  name: string | null;
  symbol: string | null;
  /** live special powers (permission ids) */
  powers: string[];
  /** flag codes */
  flags: string[];
  venue: string | null;
  buyOk: boolean | null;
  sellOk: boolean | null;
  buyTaxPct: number | null;
  sellTaxPct: number | null;
  /** owner() at scan time (null = none or renounced). Optional in summaries stored before Day 8. */
  owner?: string | null;
  /** one plain line for feeds */
  line: string;
}

export type Severity = "info" | "warn" | "high";

export interface NewAlert {
  chainId: number;
  token: string;
  kind: string;
  severity: Severity;
  title: string;
  /** Plain-text lines (evidence). */
  detail: string[];
  blockNumber: bigint | null;
  txHash: string;
  logIndex: number;
}

export interface Alert extends Omit<NewAlert, "blockNumber"> {
  id: number;
  blockNumber: string | null;
  createdAt: string;
  label: string | null;
  symbol: string | null;
}

export interface Watched {
  chainId: number;
  token: string;
  label: string | null;
  addedAt: string;
  lastSummary: ScanSummary | null;
  lastScanAt: string | null;
}

export interface RadarItem {
  id: number;
  chainId: number;
  source: string;
  token: string;
  paired: string | null;
  pool: string | null;
  creator: string | null;
  name: string | null;
  symbol: string | null;
  blockNumber: string;
  txHash: string;
  logIndex: number;
  status: ItemStatus;
  seenAt: string;
  scan: { status: ScanStatus; summary: ScanSummary | null; error: string | null } | null;
}

/** Where a token showed up: its launch (Flap, four.meme, CAS20 factory) or a DEX pool. */
export interface RadarSighting {
  id: number;
  source: string;
  pool: string | null;
  paired: string | null;
  creator: string | null;
  blockNumber: string;
  txHash: string;
  seenAt: string;
}

/** One row per token: a Flap launch and its Pancake pair in the same block are one token. */
export interface RadarToken {
  chainId: number;
  token: string;
  name: string | null;
  symbol: string | null;
  /** Id of the token's first confirmed item (feed order and paging key). */
  firstId: number;
  /** Id of its newest item (stream cursor). */
  lastId: number;
  /** Oldest first. */
  sightings: RadarSighting[];
  scan: RadarItem["scan"];
}

const SCHEMA = `
create table if not exists meta (key text primary key, value text not null);
create table if not exists items (
  id integer primary key autoincrement,
  chain_id integer not null,
  source text not null,
  token text not null,
  paired text, pool text, creator text, name text, symbol text,
  block_number integer not null,
  block_hash text not null,
  tx_hash text not null,
  log_index integer not null,
  status text not null check (status in ('pending','confirmed')),
  seen_at text not null,
  unique (chain_id, tx_hash, log_index)
);
create index if not exists items_chain_id on items (chain_id, id desc);
create index if not exists items_block on items (chain_id, block_number);
create index if not exists items_token on items (chain_id, token);
create table if not exists scans (
  chain_id integer not null,
  token text not null,
  status text not null check (status in ('queued','running','done','error')),
  queued_at text not null,
  started_at text, finished_at text,
  summary text, error text,
  primary key (chain_id, token)
);
create index if not exists scans_queue on scans (status, queued_at);
create index if not exists scans_finished on scans (chain_id, finished_at);
create table if not exists watch (
  chain_id integer not null,
  token text not null,
  label text,
  added_at text not null,
  added_by text,
  last_summary text,
  last_scan_at text,
  primary key (chain_id, token)
);
create table if not exists alerts (
  id integer primary key autoincrement,
  chain_id integer not null,
  token text not null,
  kind text not null,
  severity text not null check (severity in ('info','warn','high')),
  title text not null,
  detail text,
  block_number integer,
  tx_hash text not null,
  log_index integer not null,
  created_at text not null,
  notified integer not null default 0,
  notify_attempts integer not null default 0,
  unique (chain_id, tx_hash, log_index, kind)
);
create index if not exists alerts_chain on alerts (chain_id, id desc);
create index if not exists alerts_notify on alerts (notified, id);
`;

/** SQLite store shared by the indexer (writer) and the API (reader). WAL mode: readers never block the writer. */
export class RadarStore {
  readonly db: DB;
  private stmts = new Map<string, StatementSync>();

  constructor(path: string, opts: { readOnly?: boolean } = {}) {
    if (path !== ":memory:" && !opts.readOnly) mkdirSync(dirname(path), { recursive: true });
    const { DatabaseSync } = loadSqlite();
    this.db = new DatabaseSync(path, { readOnly: opts.readOnly ?? false });
    this.db.exec("pragma busy_timeout = 5000;");
    if (!opts.readOnly) {
      this.db.exec("pragma journal_mode = WAL; pragma synchronous = NORMAL;");
      this.db.exec(SCHEMA);
    }
  }

  private q(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  close(): void {
    this.db.close();
  }

  /** Run fn in one transaction: all of it lands, or none of it (crash safety, smoke G1). */
  tx<T>(fn: () => T): T {
    this.db.exec("begin immediate");
    try {
      const out = fn();
      this.db.exec("commit");
      return out;
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }

  getCursor(chainId: number): bigint | null {
    const r = this.q("select value from meta where key = ?").get(`cursor:${chainId}`) as
      | { value: string }
      | undefined;
    return r ? BigInt(r.value) : null;
  }

  setCursor(chainId: number, block: bigint): void {
    this.q(
      "insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
    ).run(`cursor:${chainId}`, block.toString());
  }

  setMeta(key: string, value: string): void {
    this.q(
      "insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
    ).run(key, value);
  }

  getMeta(key: string): string | null {
    const r = this.q("select value from meta where key = ?").get(key) as
      | { value: string }
      | undefined;
    return r?.value ?? null;
  }

  /** Drop every unconfirmed item above `block` (they are rebuilt from the canonical chain). */
  deletePendingAbove(chainId: number, block: bigint): number {
    return Number(
      this.q(
        "delete from items where chain_id = ? and status = 'pending' and block_number > ?",
      ).run(chainId, block).changes,
    );
  }

  insertItem(it: NewItem, status: ItemStatus): boolean {
    const r = this.q(
      `insert into items (chain_id, source, token, paired, pool, creator, name, symbol, block_number, block_hash, tx_hash, log_index, status, seen_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (chain_id, tx_hash, log_index) do nothing`,
    ).run(
      it.chainId,
      it.source,
      it.token,
      it.paired,
      it.pool,
      it.creator,
      it.name,
      it.symbol,
      it.blockNumber,
      it.blockHash,
      it.txHash,
      it.logIndex,
      status,
      new Date().toISOString(),
    );
    return Number(r.changes) > 0;
  }

  /** Mark pending items at or below `block` confirmed; returns their tokens. */
  confirmUpTo(chainId: number, block: bigint): string[] {
    const rows = this.q(
      "select distinct token from items where chain_id = ? and status = 'pending' and block_number <= ?",
    ).all(chainId, block) as { token: string }[];
    this.q(
      "update items set status = 'confirmed' where chain_id = ? and status = 'pending' and block_number <= ?",
    ).run(chainId, block);
    return rows.map((r) => r.token);
  }

  enqueueScan(chainId: number, token: string): boolean {
    const r = this.q(
      "insert into scans (chain_id, token, status, queued_at) values (?, ?, 'queued', ?) on conflict do nothing",
    ).run(chainId, token, new Date().toISOString());
    return Number(r.changes) > 0;
  }

  /** Take the oldest queued scan and mark it running. */
  claimScan(chainId: number): string | null {
    return this.tx(() => {
      const r = this.q(
        "select token from scans where chain_id = ? and status = 'queued' order by queued_at, rowid limit 1",
      ).get(chainId) as { token: string } | undefined;
      if (!r) return null;
      this.q(
        "update scans set status = 'running', started_at = ? where chain_id = ? and token = ?",
      ).run(new Date().toISOString(), chainId, r.token);
      return r.token;
    });
  }

  finishScan(
    chainId: number,
    token: string,
    result: { summary: ScanSummary } | { error: string },
  ): void {
    this.q(
      "update scans set status = ?, finished_at = ?, summary = ?, error = ? where chain_id = ? and token = ?",
    ).run(
      "summary" in result ? "done" : "error",
      new Date().toISOString(),
      "summary" in result ? JSON.stringify(result.summary) : null,
      "error" in result ? result.error : null,
      chainId,
      token,
    );
  }

  /** After a crash, scans left 'running' go back to the queue. */
  requeueRunning(chainId: number): number {
    return Number(
      this.q("update scans set status = 'queued' where chain_id = ? and status = 'running'").run(
        chainId,
      ).changes,
    );
  }

  queueDepth(chainId: number): { queued: number; running: number; done: number; error: number } {
    const rows = this.q(
      "select status, count(*) n from scans where chain_id = ? group by status",
    ).all(chainId) as { status: ScanStatus; n: number }[];
    const out = { queued: 0, running: 0, done: 0, error: 0 };
    for (const r of rows) out[r.status] = Number(r.n);
    return out;
  }

  /** Newest first. `before` = item id for paging. */
  listItems(
    chainId: number,
    opts: { limit?: number; before?: number; source?: string; includePending?: boolean } = {},
  ): RadarItem[] {
    const where = ["i.chain_id = ?"];
    const args: (string | number)[] = [chainId];
    if (!opts.includePending) where.push("i.status = 'confirmed'");
    if (opts.before) {
      where.push("i.id < ?");
      args.push(opts.before);
    }
    if (opts.source) {
      where.push("i.source = ?");
      args.push(opts.source);
    }
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = this.db
      .prepare(
        `select i.*, s.status as scan_status, s.summary as scan_summary, s.error as scan_error
         from items i left join scans s on s.chain_id = i.chain_id and s.token = i.token
         where ${where.join(" and ")} order by i.id desc limit ${limit}`,
      )
      .all(...args) as Record<string, unknown>[];
    return rows.map(toItem);
  }

  /** Confirmed tokens, newest first launch first. `before` = a token's firstId, for paging. */
  listTokens(chainId: number, opts: { limit?: number; before?: number } = {}): RadarToken[] {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = this.db
      .prepare(
        // Walks newest-first and stops at `limit`, so it stays fast however big the table gets
        // (a group by would read every row on each page view).
        `select i.token from items i where i.chain_id = ? and i.status = 'confirmed'
         ${opts.before ? "and i.id < ?" : ""}
         and not exists (select 1 from items e where e.chain_id = i.chain_id and e.token = i.token
           and e.status = 'confirmed' and e.id < i.id)
         order by i.id desc limit ${limit}`,
      )
      .all(...(opts.before ? [chainId, opts.before] : [chainId])) as { token: string }[];
    return this.tokensByName(
      chainId,
      rows.map((r) => r.token),
    );
  }

  /** Tokens with a confirmed item newer than `afterId` (oldest change first), for live feeds. */
  tokensAfter(chainId: number, afterId: number, limit = 100): RadarToken[] {
    const rows = this.q(
      `select token, max(id) m from items where chain_id = ? and status = 'confirmed' and id > ?
       group by token order by m limit ?`,
    ).all(chainId, afterId, limit) as { token: string }[];
    return this.tokensByName(
      chainId,
      rows.map((r) => r.token),
    ).reverse();
  }

  /** Tokens whose scan finished after `sinceIso` (ISO timestamp), with the newest finish time. */
  scansFinishedSince(chainId: number, sinceIso: string): { tokens: RadarToken[]; until: string } {
    const rows = this.q(
      `select token, finished_at from scans where chain_id = ? and finished_at > ?
       and status in ('done','error') order by finished_at limit 200`,
    ).all(chainId, sinceIso) as { token: string; finished_at: string }[];
    const until = rows.length ? String(rows[rows.length - 1]?.finished_at) : sinceIso;
    const tokens = this.tokensByName(
      chainId,
      rows.map((r) => r.token),
    );
    return { tokens, until };
  }

  /** Newest confirmed item id (0 when empty). */
  maxConfirmedId(chainId: number): number {
    const r = this.q(
      "select id m from items where chain_id = ? and status = 'confirmed' order by id desc limit 1",
    ).get(chainId) as { m: number } | undefined;
    return Number(r?.m ?? 0);
  }

  /** Grouped rows for these tokens, newest firstId first. Tokens without confirmed items are skipped. */
  private tokensByName(chainId: number, tokens: string[]): RadarToken[] {
    if (!tokens.length) return [];
    // The + keeps SQLite on the token index; plain i.id makes it walk the whole table in id order.
    const marks = tokens.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `select i.*, s.status as scan_status, s.summary as scan_summary, s.error as scan_error
         from items i left join scans s on s.chain_id = i.chain_id and s.token = i.token
         where i.chain_id = ? and i.status = 'confirmed' and i.token in (${marks})
         order by +i.id`,
      )
      .all(chainId, ...tokens) as Record<string, unknown>[];
    const out = new Map<string, RadarToken>();
    for (const it of rows.map(toItem)) {
      let t = out.get(it.token);
      if (!t) {
        t = {
          chainId,
          token: it.token,
          name: null,
          symbol: null,
          firstId: it.id,
          lastId: it.id,
          sightings: [],
          scan: it.scan,
        };
        out.set(it.token, t);
      }
      // Launch events carry name/symbol; pool events don't. The scan's reading wins when present.
      t.name ??= it.name;
      t.symbol ??= it.symbol;
      t.lastId = it.id;
      t.sightings.push({
        id: it.id,
        source: it.source,
        pool: it.pool,
        paired: it.paired,
        creator: it.creator,
        blockNumber: it.blockNumber,
        txHash: it.txHash,
        seenAt: it.seenAt,
      });
    }
    for (const t of out.values()) {
      const s = t.scan?.summary;
      if (s?.name) t.name = s.name;
      if (s?.symbol) t.symbol = s.symbol;
    }
    return [...out.values()].sort((a, b) => b.firstId - a.firstId);
  }

  itemsForToken(chainId: number, token: string): RadarItem[] {
    const rows = this.q(
      `select i.*, s.status as scan_status, s.summary as scan_summary, s.error as scan_error
       from items i left join scans s on s.chain_id = i.chain_id and s.token = i.token
       where i.chain_id = ? and lower(i.token) = lower(?) order by i.id desc limit 20`,
    ).all(chainId, token) as Record<string, unknown>[];
    return rows.map(toItem);
  }

  // --- watchlist ---------------------------------------------------------

  addWatch(chainId: number, token: string, label: string | null, by: string | null): boolean {
    const r = this.q(
      "insert into watch (chain_id, token, label, added_at, added_by) values (?, ?, ?, ?, ?) on conflict do nothing",
    ).run(chainId, token, label, new Date().toISOString(), by);
    return Number(r.changes) > 0;
  }

  removeWatch(chainId: number, token: string): boolean {
    return (
      Number(
        this.q("delete from watch where chain_id = ? and lower(token) = lower(?)").run(
          chainId,
          token,
        ).changes,
      ) > 0
    );
  }

  listWatch(chainId: number): Watched[] {
    return (
      this.q("select * from watch where chain_id = ? order by added_at").all(chainId) as Record<
        string,
        unknown
      >[]
    ).map(toWatched);
  }

  setWatchSummary(chainId: number, token: string, summary: ScanSummary): void {
    this.q(
      "update watch set last_summary = ?, last_scan_at = ? where chain_id = ? and token = ?",
    ).run(JSON.stringify(summary), new Date().toISOString(), chainId, token);
  }

  // --- alerts --------------------------------------------------------------

  insertAlert(a: NewAlert): boolean {
    const r = this.q(
      `insert into alerts (chain_id, token, kind, severity, title, detail, block_number, tx_hash, log_index, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing`,
    ).run(
      a.chainId,
      a.token,
      a.kind,
      a.severity,
      a.title,
      JSON.stringify(a.detail),
      a.blockNumber,
      a.txHash,
      a.logIndex,
      new Date().toISOString(),
    );
    return Number(r.changes) > 0;
  }

  listAlerts(
    chainId: number,
    opts: { limit?: number; before?: number; token?: string } = {},
  ): Alert[] {
    const where = ["a.chain_id = ?"];
    const args: (string | number)[] = [chainId];
    if (opts.before) {
      where.push("a.id < ?");
      args.push(opts.before);
    }
    if (opts.token) {
      where.push("lower(a.token) = lower(?)");
      args.push(opts.token);
    }
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    return (
      this.db
        .prepare(
          `select a.*, w.label, w.last_summary from alerts a
           left join watch w on w.chain_id = a.chain_id and w.token = a.token
           where ${where.join(" and ")} order by a.id desc limit ${limit}`,
        )
        .all(...args) as Record<string, unknown>[]
    ).map(toAlert);
  }

  /** Oldest alerts not yet delivered (notified = 0). */
  pendingNotifications(limit = 5): Alert[] {
    return (
      this.q(
        `select a.*, w.label, w.last_summary from alerts a
         left join watch w on w.chain_id = a.chain_id and w.token = a.token
         where a.notified = 0 order by a.id limit ?`,
      ).all(limit) as Record<string, unknown>[]
    ).map(toAlert);
  }

  /** ok: delivered. Failed: retried up to `maxAttempts`, then marked -1 (given up). */
  markNotified(id: number, ok: boolean, maxAttempts = 5): void {
    if (ok) this.q("update alerts set notified = 1 where id = ?").run(id);
    else
      this.q(
        "update alerts set notify_attempts = notify_attempts + 1, notified = case when notify_attempts + 1 >= ? then -1 else 0 end where id = ?",
      ).run(maxAttempts, id);
  }

  counts(chainId: number): { confirmed: number; pending: number } {
    const rows = this.q(
      "select status, count(*) n from items where chain_id = ? group by status",
    ).all(chainId) as {
      status: ItemStatus;
      n: number;
    }[];
    const out = { confirmed: 0, pending: 0 };
    for (const r of rows) out[r.status] = Number(r.n);
    return out;
  }
}

function toAlert(r: Record<string, unknown>): Alert {
  const summary = r.last_summary ? (JSON.parse(String(r.last_summary)) as ScanSummary) : null;
  return {
    id: Number(r.id),
    chainId: Number(r.chain_id),
    token: String(r.token),
    kind: String(r.kind),
    severity: r.severity as Severity,
    title: String(r.title),
    detail: r.detail ? (JSON.parse(String(r.detail)) as string[]) : [],
    blockNumber: r.block_number === null ? null : String(r.block_number),
    txHash: String(r.tx_hash),
    logIndex: Number(r.log_index),
    createdAt: String(r.created_at),
    label: (r.label as string) ?? null,
    symbol: summary?.symbol ?? null,
  };
}

function toWatched(r: Record<string, unknown>): Watched {
  return {
    chainId: Number(r.chain_id),
    token: String(r.token),
    label: (r.label as string) ?? null,
    addedAt: String(r.added_at),
    lastSummary: r.last_summary ? (JSON.parse(String(r.last_summary)) as ScanSummary) : null,
    lastScanAt: (r.last_scan_at as string) ?? null,
  };
}

function toItem(r: Record<string, unknown>): RadarItem {
  return {
    id: Number(r.id),
    chainId: Number(r.chain_id),
    source: String(r.source),
    token: String(r.token),
    paired: (r.paired as string) ?? null,
    pool: (r.pool as string) ?? null,
    creator: (r.creator as string) ?? null,
    name: (r.name as string) ?? null,
    symbol: (r.symbol as string) ?? null,
    blockNumber: String(r.block_number),
    txHash: String(r.tx_hash),
    logIndex: Number(r.log_index),
    status: r.status as ItemStatus,
    seenAt: String(r.seen_at),
    scan: r.scan_status
      ? {
          status: r.scan_status as ScanStatus,
          summary: r.scan_summary ? (JSON.parse(String(r.scan_summary)) as ScanSummary) : null,
          error: (r.scan_error as string) ?? null,
        }
      : null,
  };
}
