import { type Address, type Log, type PublicClient, decodeEventLog, toHex } from "viem";
import type { NewItem, RadarStore } from "./db.js";
import type { RadarSource } from "./sources.js";

export interface IndexerOptions {
  sources: RadarSource[];
  /** Items become 'confirmed' (and get scanned) this many blocks behind the head. */
  confirmations?: number;
  /** First block to index when there is no cursor yet (default: head - confirmations). */
  startBlock?: bigint;
  /** Blocks per eth_getLogs request (public RPCs allow ~2000-10000). */
  chunk?: number;
  /** Only confirmed launches are queued for scanning. */
  onConfirmed?: (tokens: string[]) => void;
  log?: (msg: string) => void;
  /** Blocks to stay behind the reported head (default 2; tests use 0). */
  headMargin?: number;
}

export interface TickResult {
  head: bigint;
  cursor: bigint;
  newPending: number;
  newConfirmed: number;
  droppedPending: number;
}

/**
 * Log poller. Invariant: every block <= cursor is final in the store (confirmed items only).
 * Each tick rebuilds the unconfirmed tail (cursor, head] from the canonical chain inside one
 * transaction, so a reorg replaces orphaned items and a crash (kill -9) can never leave a gap
 * or a duplicate (smoke G1, G4).
 */
export class Indexer {
  readonly chainId: number;
  private conf: bigint;
  private chunk: bigint;
  private bySource = new Map<string, RadarSource>();

  constructor(
    private client: PublicClient,
    private store: RadarStore,
    chainId: number,
    private opts: IndexerOptions,
  ) {
    this.chainId = chainId;
    this.conf = BigInt(opts.confirmations ?? 15);
    this.chunk = BigInt(opts.chunk ?? 2000);
    for (const s of opts.sources) this.bySource.set(`${s.address.toLowerCase()}:${s.topic0}`, s);
  }

  private async logs(from: bigint, to: bigint): Promise<Log[]> {
    const addresses = [...new Set(this.opts.sources.map((s) => s.address))] as Address[];
    const topics = [...new Set(this.opts.sources.map((s) => s.topic0))];
    return (await this.client.request({
      method: "eth_getLogs",
      params: [
        { address: addresses, topics: [topics], fromBlock: toHex(from), toBlock: toHex(to) },
      ],
    })) as unknown as Log[];
  }

  private decode(l: Log): NewItem | null {
    const src = this.bySource.get(`${l.address.toLowerCase()}:${l.topics[0]}`);
    if (!src || l.blockNumber === null || !l.blockHash || !l.transactionHash) return null;
    try {
      const { args } = decodeEventLog({ abi: [src.event], data: l.data, topics: l.topics });
      const launch = src.decode(args as unknown as Record<string, unknown>);
      if (!launch?.token) return null;
      return {
        chainId: this.chainId,
        source: src.id,
        token: launch.token,
        paired: launch.paired ?? null,
        pool: launch.pool ?? null,
        creator: launch.creator ?? null,
        name: launch.name ?? null,
        symbol: launch.symbol ?? null,
        blockNumber: BigInt(l.blockNumber),
        blockHash: l.blockHash,
        txHash: l.transactionHash,
        logIndex: Number(l.logIndex),
      };
    } catch {
      return null; // same topic0, different layout: not ours
    }
  }

  /** One poll: catch up in chunks, then rebuild the unconfirmed tail. */
  async tick(): Promise<TickResult> {
    // Load-balanced RPCs can answer from a backend a block or two behind the one that gave us
    // the head; a range past its head is rejected. Stay 2 blocks back (re-read next poll anyway).
    const head = (await this.client.getBlockNumber()) - BigInt(this.opts.headMargin ?? 2);
    const stored = this.store.getCursor(this.chainId);
    let cursor: bigint = stored ?? (this.opts.startBlock ?? head - this.conf) - 1n;
    if (stored === null) this.store.setCursor(this.chainId, cursor);
    const res: TickResult = { head, cursor, newPending: 0, newConfirmed: 0, droppedPending: 0 };
    const safe = head - this.conf;

    while (cursor < head) {
      const to: bigint = cursor + this.chunk < head ? cursor + this.chunk : head;
      const items = (await this.logs(cursor + 1n, to))
        .map((l) => this.decode(l))
        .filter((x): x is NewItem => x !== null);
      const final: bigint = to <= safe ? to : safe > cursor ? safe : cursor;
      const from = cursor;
      const confirmedTokens = this.store.tx(() => {
        res.droppedPending += this.store.deletePendingAbove(this.chainId, from);
        for (const it of items) {
          const status = it.blockNumber <= final ? "confirmed" : "pending";
          if (this.store.insertItem(it, status)) {
            if (status === "confirmed") res.newConfirmed++;
            else res.newPending++;
          }
        }
        this.store.setCursor(this.chainId, final);
        const tokens = items.filter((it) => it.blockNumber <= final).map((it) => it.token);
        for (const t of tokens) this.store.enqueueScan(this.chainId, t);
        return tokens;
      });
      if (confirmedTokens.length) this.opts.onConfirmed?.(confirmedTokens);
      // Tail chunk done: pending rows above `final` are re-read next tick.
      if (to === head) {
        cursor = final;
        break;
      }
      cursor = final;
    }
    res.cursor = cursor;
    return res;
  }

  async run(signal: AbortSignal, pollMs = 2000): Promise<void> {
    while (!signal.aborted) {
      try {
        const r = await this.tick();
        if (r.newConfirmed)
          this.opts.log?.(`block ${r.head} cursor ${r.cursor}: +${r.newConfirmed} confirmed`);
      } catch (e) {
        this.opts.log?.(`tick failed: ${safeError(e)}`);
      }
      await sleep(pollMs, signal);
    }
  }
}

/** Error text without URLs (RPC URLs can carry API keys; smoke G8). */
export function safeError(e: unknown): string {
  return String((e as { shortMessage?: string })?.shortMessage ?? e)
    .replace(/https?:\/\/\S+/g, "<rpc>")
    .slice(0, 200);
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });
