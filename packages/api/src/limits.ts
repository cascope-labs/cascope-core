import { isIP } from "node:net";

/**
 * Client IP from X-Forwarded-For: the LAST entry, the one our own proxy added. Earlier entries
 * come from the client and can be faked. Null when it is not an IP.
 */
export function forwardedIp(header: string | undefined): string | null {
  const last = header?.split(",").at(-1)?.trim() ?? "";
  return isIP(last) ? last : null;
}

/** Rate-limit key: IPv4 as is, IPv6 by /64 (one customer usually holds a whole /64). */
export function ipKey(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return v4;
  if (isIP(ip) !== 6) return ip;
  const [head = "", tail] = (ip.split("%")[0] ?? "").toLowerCase().split("::");
  const a = head ? head.split(":") : [];
  const b = tail ? tail.split(":") : [];
  const full =
    tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return `${full
    .slice(0, 4)
    .map((x) => x.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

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
      // The finishing run hands its slot over, so a newcomer can't slip in and exceed `max`.
      await new Promise<void>((r) => this.queue.push(r));
    } else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

export class BusyError extends Error {
  constructor() {
    super("busy");
  }
}
