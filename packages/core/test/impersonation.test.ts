import { describe, expect, it } from "vitest";
import { identityFlags, skeleton } from "../src/impersonation.js";

const FAKE = "0x000000000000000000000000000000000000dEaD" as const;
const USDT = "0x55d398326f99059fF775485246999027B3197955" as const;
const codes = (name: string | null, symbol: string | null, at: `0x${string}` = FAKE, chain = 56) =>
  identityFlags(at, chain, name, symbol).map((f) => f.code);

describe("identityFlags", () => {
  it("flags look-alikes of known tokens at another address", () => {
    expect(codes("Tether USD", "USDT")).toEqual(["impersonation"]);
    expect(codes("Teth\u0435r USD", "U\u0405DT")).toContain("impersonation"); // Cyrillic е, Ѕ
    expect(codes("x", "ＵＳＤＴ")).toEqual(["impersonation"]); // fullwidth
    expect(codes("x", "U.S.D.T")).toEqual(["impersonation"]);
    expect(codes("x", "W BNB")).toEqual(["impersonation"]);
    expect(codes("D0GE", "D0GE")).toEqual(["impersonation"]);
  });

  it("does not flag the real token on mainnet, or unrelated names", () => {
    expect(codes("Tether USD", "USDT", USDT)).toEqual([]);
    expect(codes("Moon Cat", "MCAT")).toEqual([]);
    expect(codes(null, null)).toEqual([]);
    expect(codes("Tether USD", "USDT", USDT, 97)).toEqual(["impersonation"]); // testnet copy
  });

  it("flags hidden and text-direction characters", () => {
    expect(codes("Safe\u202eTOKEN", "ST")).toEqual(["hidden_chars"]);
    expect(codes("Zero\u200bWidth", "ZW")).toEqual(["hidden_chars"]);
    expect(codes("USDT\u200b", "USDT\u200d")).toEqual(["impersonation", "hidden_chars"]);
  });

  it("skeleton folds what a reader would see as the same", () => {
    expect(skeleton("Pаncake")).toBe(skeleton("Pancake"));
    expect(skeleton("<script>alert(1)</script>")).toBe("scriptalert1script");
  });
});
