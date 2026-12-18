// pnpm watch add <address> [label] | remove <address> | list   (CHAIN=bsc-testnet for testnet)
import { CHAINS, type ChainKey, parseAddress } from "@cascope/core";
import { RadarStore } from "./db.js";

const [cmd, addr, ...label] = process.argv.slice(2);
const chain = (process.env.CHAIN ?? "bsc") as ChainKey;
const chainId = CHAINS[chain]?.id;
if (!chainId) throw new Error("CHAIN must be bsc or bsc-testnet");
const store = new RadarStore(process.env.RADAR_DB ?? "data/radar.db");
if (cmd === "list") {
  for (const w of store.listWatch(chainId))
    console.log(
      `${w.token}  ${w.label ?? w.lastSummary?.symbol ?? ""}  ${w.lastSummary?.line ?? "(baseline scan pending)"}`,
    );
} else if (cmd === "add" || cmd === "remove") {
  const p = parseAddress(addr ?? "");
  if (!p.ok) {
    console.error(`not an address: ${p.reason}`);
    process.exit(1);
  }
  const done =
    cmd === "add"
      ? store.addWatch(chainId, p.address, label.join(" ") || null, "cli")
      : store.removeWatch(chainId, p.address);
  console.log(
    done ? `${cmd === "add" ? "watching" : "removed"} ${p.address} on ${chain}` : "no change",
  );
} else {
  console.log("usage: pnpm watch add <address> [label] | remove <address> | list");
  process.exit(cmd ? 1 : 0);
}
store.close();
