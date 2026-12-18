import { describe, expect, it } from "vitest";
import { RateLimiter, Semaphore, TtlCache, forwardedIp, ipKey } from "../src/limits.js";

describe("limits", () => {
  it("rate limiter resets after the window", () => {
    let t = 0;
    const l = new RateLimiter(2, 60_000, () => t);
    expect([l.take("a"), l.take("a"), l.take("a")]).toEqual([0, 0, 60]);
    t = 60_000;
    expect(l.take("a")).toBe(0);
  });
  it("cache expires and caps size", () => {
    let t = 0;
    const c = new TtlCache<number>(1_000, 2, () => t);
    c.set("a", 1);
    c.set("b", 2);
    c.set("c", 3);
    expect(c.get("a")).toBeUndefined();
    expect(c.get("c")).toBe(3);
    t = 1_000;
    expect(c.get("c")).toBeUndefined();
  });
});

describe("client IP", () => {
  it("uses the entry our proxy added, never one the client sent", () => {
    expect(forwardedIp("6.6.6.6, 203.0.113.7")).toBe("203.0.113.7");
    expect(forwardedIp("203.0.113.7")).toBe("203.0.113.7");
    expect(forwardedIp("203.0.113.7, <junk>")).toBeNull();
    expect(forwardedIp(undefined)).toBeNull();
  });
  it("groups IPv6 by /64 and unwraps mapped IPv4", () => {
    expect(ipKey("2001:db8:0:1::5")).toBe(ipKey("2001:0db8:0:1:aaaa:bbbb:cccc:dddd"));
    expect(ipKey("2001:db8:0:1::5")).not.toBe(ipKey("2001:db8:0:2::5"));
    expect(ipKey("::1")).toBe("0:0:0:0::/64");
    expect(ipKey("::ffff:1.2.3.4")).toBe("1.2.3.4");
  });
});

describe("Semaphore slot handover", () => {
  it("never runs more than max at once, even when a newcomer arrives as a slot frees", async () => {
    const sem = new Semaphore(1, 10);
    let now = 0;
    let peak = 0;
    const job = () =>
      sem.run(async () => {
        peak = Math.max(peak, ++now);
        await new Promise((r) => setTimeout(r, 2));
        now--;
      });
    const a = job();
    const b = job();
    const c = a.then(() => job());
    await Promise.all([a, b, c, job()]);
    expect(peak).toBe(1);
  });
});
