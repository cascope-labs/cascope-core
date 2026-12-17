import { type ChainKey, ScanError, makeClient, scan } from "../packages/core/src/index.js";

// Usage: pnpm scan <address> [--testnet] [--json]
const args = process.argv.slice(2);
const addr = args.find((a) => !a.startsWith("--")) ?? "";
const chain: ChainKey = args.includes("--testnet") ? "bsc-testnet" : "bsc";
const url = chain === "bsc" ? process.env.BSC_RPC_URL : process.env.BSC_TESTNET_RPC_URL;
try {
  const r = await scan(makeClient(chain, url), addr);
  if (args.includes("--json")) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    console.log(
      `${r.basics.name} (${r.basics.symbol})  ${r.address}  ${r.standard}  block ${r.blockNumber}`,
    );
    console.log(
      `owner: ${r.ownership.owner ?? "(no owner function)"}  ${r.ownership.ownerType}${r.ownership.renounced ? "  RENOUNCED" : ""}`,
    );
    if (r.proxy.isProxy)
      console.log(
        `proxy: ${r.proxy.kind}  impl ${r.proxy.implementation}${r.proxy.admin ? `  admin ${r.proxy.admin}` : ""}`,
      );
    for (const p of r.permissions.filter((p) => p.present === "yes"))
      console.log(
        `  ● ${p.label} [${p.callableBy}${p.holder ? ` ${p.holder}` : ""}]\n      ${p.evidence.join("\n      ")}`,
      );
    const t = r.trading;
    if (t) {
      const step = (n: string, x?: { ok: boolean; taxPct: number | null; revert?: string }) =>
        x
          ? `${n} ${x.ok ? "ok" : `FAILS (${x.revert})`}${x.taxPct !== null && x.ok ? ` tax ${x.taxPct}%` : ""}`
          : `${n} -`;
      console.log(`trading: ${t.venue}${t.note ? ` (${t.note})` : ""}`);
      if (t.buy)
        console.log(
          `  ${step("buy", t.buy)} | ${step("transfer", t.transfer)} | ${step("sell", t.sell)}`,
        );
      if (t.roundTrip)
        console.log(
          `  round trip: ${Number(t.roundTrip.inWei) / 1e18} BNB in, ${t.roundTrip.lossPct}% lost (fees + tax + price impact)`,
        );
      if (t.statedTax)
        console.log(
          `  Flap stated tax ${t.statedTax.buyPct}% / ${t.statedTax.sellPct}%, curve progress ${t.flapProgressPct}%`,
        );
    }
    if (r.liquidity)
      console.log(
        `liquidity: $${r.liquidity.liquidityUsd ?? "?"}  LP burned ${r.liquidity.lpBurnedPct}%  pair ${r.liquidity.pair}`,
      );
    if (r.holders?.length)
      console.log(
        `known holders: ${r.holders.map((h) => `${h.role === "curve" ? "Flap curve (unsold)" : h.role} ${h.pct}%`).join(", ")}`,
      );
    for (const f of r.flags) console.log(`  ⚑ ${f.text}`);
  }
} catch (e) {
  if (e instanceof ScanError) {
    console.error(`${e.code}: ${e.message}`);
    process.exit(2);
  }
  throw e;
}
