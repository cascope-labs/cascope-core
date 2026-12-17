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
    for (const f of r.flags) console.log(`  ⚑ ${f.text}`);
  }
} catch (e) {
  if (e instanceof ScanError) {
    console.error(`${e.code}: ${e.message}`);
    process.exit(2);
  }
  throw e;
}
