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
  /** one plain line for feeds */
  line: string;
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

  itemsForToken(chainId: number, token: string): RadarItem[] {
    const rows = this.q(
      `select i.*, s.status as scan_status, s.summary as scan_summary, s.error as scan_error
       from items i left join scans s on s.chain_id = i.chain_id and s.token = i.token
       where i.chain_id = ? and lower(i.token) = lower(?) order by i.id desc limit 20`,
    ).all(chainId, token) as Record<string, unknown>[];
    return rows.map(toItem);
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
