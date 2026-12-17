import { describe, expect, it } from "vitest";
import { probeRpc } from "../src/rpc.js";

// Network test: runs only with LIVE=1 (smoke A4). Not part of CI.
describe.skipIf(!process.env.LIVE)("probeRpc (live)", () => {
  it("default BSC RPC passes all required checks", async () => {
    const res = await probeRpc("bsc", process.env.BSC_RPC_URL);
    const bad = res.filter((r) => r.required && r.status !== "ok");
    expect(bad).toEqual([]);
  }, 60_000);
});
