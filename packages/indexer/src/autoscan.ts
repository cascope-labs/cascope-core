import { type ScanOptions, scan as coreScan } from "@cascope/core";
import type { Address, PublicClient } from "viem";
import type { RadarStore } from "./db.js";
import { safeError, sleep } from "./indexer.js";
import { summarize } from "./summary.js";

export interface AutoScanOptions {
  /** Scans running at once (default 2). */
  concurrency?: number;
  /** Max scan starts per minute, so a token-spam wave cannot exhaust the RPC budget (default 30). */
  perMinute?: number;
  /** Per-scan timeout (default 60 s). */
  timeoutMs?: number;
  scanOptions?: ScanOptions;
  scanFn?: typeof coreScan;
  log?: (msg: string) => void;
}

/** Drains the scan queue in the store at a fixed maximum rate. */
export class AutoScanner {
  private running = 0;
  private starts: number[] = [];
  readonly stats = { done: 0, error: 0, maxRunning: 0 };

  constructor(
    private client: PublicClient,
    private store: RadarStore,
    private chainId: number,
    private opts: AutoScanOptions = {},
  ) {
    store.requeueRunning(chainId);
  }

  private canStart(now: number): boolean {
    const perMinute = this.opts.perMinute ?? 30;
    this.starts = this.starts.filter((t) => now - t < 60_000);
    return this.running < (this.opts.concurrency ?? 2) && this.starts.length < perMinute;
  }

  /** Start as many scans as the limits allow. Returns the number started. */
  pump(): number {
    let started = 0;
    while (this.canStart(Date.now())) {
      const token = this.store.claimScan(this.chainId);
      if (!token) break;
      this.starts.push(Date.now());
      this.running++;
      this.stats.maxRunning = Math.max(this.stats.maxRunning, this.running);
      started++;
      void this.one(token).finally(() => {
        this.running--;
      });
    }
    return started;
  }

  private async one(token: string): Promise<void> {
    const scanFn = this.opts.scanFn ?? coreScan;
    const timeout = this.opts.timeoutMs ?? 60_000;
    let timer: NodeJS.Timeout | undefined;
    try {
      const report = await Promise.race([
        scanFn(this.client, token as Address, this.opts.scanOptions),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error("scan timed out")), timeout);
        }),
      ]);
      this.store.finishScan(this.chainId, token, { summary: summarize(report) });
      this.stats.done++;
    } catch (e) {
      const code = (e as { code?: string }).code;
      this.store.finishScan(this.chainId, token, {
        error: code ? `${code}: ${safeError(e)}` : safeError(e),
      });
      this.stats.error++;
    } finally {
      clearTimeout(timer);
    }
  }

  get busy(): number {
    return this.running;
  }

  async run(signal: AbortSignal, pollMs = 500): Promise<void> {
    while (!signal.aborted) {
      this.pump();
      await sleep(pollMs, signal);
    }
  }
}
