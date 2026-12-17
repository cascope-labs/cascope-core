import { describe, expect, it } from "vitest";
import { parseAddress } from "../src/address.js";

describe("parseAddress", () => {
  it("accepts lowercase and returns checksummed", () => {
    const r = parseAddress("0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c");
    expect(r).toEqual({ ok: true, address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" });
  });
  it("accepts a correct checksum and trims whitespace", () => {
    expect(parseAddress("  0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c\n").ok).toBe(true);
  });
  it("rejects a bad mixed-case checksum", () => {
    expect(parseAddress("0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095C")).toEqual({
      ok: false,
      reason: "checksum",
    });
  });
  it.each([
    "",
    "0x123",
    "bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
    "0xzz4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
    "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c00",
  ])("rejects %j", (s) => expect(parseAddress(s).ok).toBe(false));
});
