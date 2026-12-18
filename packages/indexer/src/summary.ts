import type { AssetReport } from "@cascope/core";
import type { ScanSummary } from "./db.js";

const LIVE = new Set(["owner", "admin", "role", "anyone", "insider"]);

/** One-line, evidence-first summary for the Radar feed. Never a verdict. */
export function summarize(r: AssetReport): ScanSummary {
  const powers = r.permissions
    .filter((p) => p.present === "yes" && LIVE.has(p.callableBy ?? ""))
    .map((p) => p.id);
  const t = r.trading;
  const parts: string[] = [];
  const fake = r.flags.find((f) => f.code === "impersonation");
  if (fake) parts.push(`IMPERSONATES ${/of (\S+)/.exec(fake.text)?.[1] ?? "a known token"}`);
  if (r.flags.some((f) => f.code === "hidden_chars")) parts.push("hidden characters in name");
  if (t?.sell && !t.sell.ok) parts.push("SELL FAILS");
  else if (t?.buy && !t.buy.ok) parts.push("buy fails");
  if (t?.statedTax) parts.push(`tax ${t.statedTax.buyPct}/${t.statedTax.sellPct}%`);
  else if ((t?.buy?.taxPct ?? 0) >= 1 || (t?.sell?.taxPct ?? 0) >= 1)
    parts.push(`tax ~${t?.buy?.taxPct ?? "?"}/${t?.sell?.taxPct ?? "?"}%`);
  parts.push(powers.length ? `powers: ${powers.join(", ")}` : "no active special powers found");
  if (r.ownership.renounced) parts.push("owner renounced");
  if (r.proxy.upgradeable) parts.push("upgradeable");
  if (r.flags.some((f) => f.code === "renounce_reversible")) parts.push("renounce reversible");
  return {
    standard: r.standard,
    name: r.basics.name,
    symbol: r.basics.symbol,
    powers,
    flags: r.flags.map((f) => f.code),
    venue: t?.venue ?? null,
    buyOk: t?.buy ? t.buy.ok : null,
    sellOk: t?.sell ? t.sell.ok : null,
    buyTaxPct: t?.statedTax?.buyPct ?? t?.buy?.taxPct ?? null,
    sellTaxPct: t?.statedTax?.sellPct ?? t?.sell?.taxPct ?? null,
    owner: r.ownership.renounced ? null : r.ownership.owner,
    line: parts.join(" · "),
  };
}
