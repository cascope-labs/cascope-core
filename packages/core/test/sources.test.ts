import { describe, expect, it } from "vitest";
import { LAUNCH_SOURCES } from "../src/sources.js";

// topic0 values observed on BSC mainnet on 2026-12-17 (docs/sources.md).
const OBSERVED: Record<string, string> = {
  fourmeme: "0x396d5e902b675b032348d3d2e9517ee8f0c4a926603fbc075d3d282ff00cad20",
  "pancake-v2": "0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9",
};

describe("LAUNCH_SOURCES", () => {
  it("has unique ids and addresses", () => {
    expect(new Set(LAUNCH_SOURCES.map((s) => s.id)).size).toBe(LAUNCH_SOURCES.length);
    expect(new Set(LAUNCH_SOURCES.map((s) => s.address.toLowerCase())).size).toBe(
      LAUNCH_SOURCES.length,
    );
  });
  it("topic0 matches what was observed on chain", () => {
    for (const s of LAUNCH_SOURCES) if (OBSERVED[s.id]) expect(s.topic0).toBe(OBSERVED[s.id]);
  });
});
