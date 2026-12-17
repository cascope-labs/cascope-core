/** Fixed-window request counter per key (client IP). In memory: one API process. */
export class RateLimiter {
  private hits = new Map<string, { windowStart: number; count: number }>();
  constructor(
    private perWindow: number,
    private windowMs = 60_000,
    private now: () => number = Date.now,
  ) {}

  /** Returns 0 when allowed, else seconds until the window resets. */
  take(key: string): number {
    const t = this.now();
    const e = this.hits.get(key);
    if (!e || t - e.windowStart >= this.windowMs) {
      this.hits.set(key, { windowStart: t, count: 1 });
      if (this.hits.size > 50_000) this.sweep(t);
      return 0;
    }
    if (e.count >= this.perWindow) return Math.ceil((e.windowStart + this.windowMs - t) / 1000);
    e.count++;
    return 0;
  }

  private sweep(t: number) {
    for (const [k, e] of this.hits) if (t - e.windowStart >= this.windowMs) this.hits.delete(k);
  }
}

/** Time-limited cache with a size cap (oldest entry evicted first). */
export class TtlCache<T> {
  private m = new Map<string, { value: T; expires: number }>();
  constructor(
    private ttlMs: number,
    private max = 1_000,
    private now: () => number = Date.now,
  ) {}

  get(key: string): T | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (e.expires <= this.now()) {
      this.m.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: T) {
    this.m.delete(key);
    this.m.set(key, { value, expires: this.now() + this.ttlMs });
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
}

/** Caps concurrent scans so a burst can't exhaust the RPC budget; rejects when the queue is full. */
export class Semaphore {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(
    private max: number,
    private maxQueue: number,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      if (this.queue.length >= this.maxQueue) throw new BusyError();
      await new Promise<void>((r) => this.queue.push(r));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

export class BusyError extends Error {
  constructor() {
    super("busy");
  }
}
