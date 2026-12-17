import { describe, expect, it } from "vitest";
import { RateLimiter, TtlCache } from "../src/limits.js";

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
