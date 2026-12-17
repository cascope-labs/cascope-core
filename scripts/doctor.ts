import { execFileSync } from "node:child_process";
import { type ChainKey, probeRpc } from "../packages/core/src/index.js";

const targets: [ChainKey, string | undefined][] = [
  ["bsc", process.env.BSC_RPC_URL],
  ["bsc-testnet", process.env.BSC_TESTNET_RPC_URL],
];

let failed = false;
const mark = { ok: "✓", unsupported: "–", error: "✗" } as const;

for (const [chain, url] of targets) {
  console.log(`\n${chain}  ${url ?? "(default public RPC)"}`);
  for (const r of await probeRpc(chain, url)) {
    if (r.required && r.status !== "ok") failed = true;
    console.log(
      `  ${mark[r.status]} ${r.check.padEnd(40)} ${r.required ? "" : "(optional) "}${r.detail}`,
    );
  }
}

console.log("\ntools");
for (const bin of ["anvil", "forge"]) {
  try {
    const v = execFileSync(bin, ["--version"], { encoding: "utf8" }).split("\n")[0];
    console.log(`  ✓ ${bin.padEnd(40)} ${v}`);
  } catch {
    console.log(`  ✗ ${bin.padEnd(40)} not found (install Foundry; needed for simulation)`);
    failed = true;
  }
}
console.log(
  `  ${Number(process.versions.node.split(".")[0]) >= 20 ? "✓" : "–"} ${"node".padEnd(40)} ${process.version}${Number(process.versions.node.split(".")[0]) < 20 ? " (works; Node 20+ recommended)" : ""}`,
);

process.exit(failed ? 1 : 0);
