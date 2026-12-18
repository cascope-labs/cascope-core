import type { AssetReport, SimStep } from "@cascope/core";

const bnb = (wei: string) => Number(wei) / 1e18;

/** Human-readable report for terminals. Evidence first, no verdicts. */
export function formatReport(r: AssetReport): string {
  const out: string[] = [];
  const line = (s = "") => out.push(s);
  line(
    `${r.basics.name ?? "?"} (${r.basics.symbol ?? "?"})  ${r.address}  ${r.standard.toUpperCase()}  chain ${r.chainId}  block ${r.blockNumber}`,
  );

  const o = r.ownership;
  const ownerText = o.ownerFunction
    ? `${o.owner} (${o.renounced ? "renounced" : o.ownerType}${o.multisig ? ` ${o.multisig.threshold}/${o.multisig.owners}` : ""})`
    : "no owner function";
  line(`owner: ${ownerText}`);
  if (r.proxy.isProxy) {
    const admin = r.proxy.admin ? `  admin ${r.proxy.admin}` : "";
    line(
      `proxy: ${r.proxy.kind}  implementation ${r.proxy.implementation}${admin}${r.proxy.upgradeable ? "  UPGRADEABLE" : ""}`,
    );
  }

  const powers = r.permissions.filter((p) => p.present === "yes");
  line(`\nspecial powers: ${powers.length === 0 ? "none detected" : ""}`);
  for (const p of powers) {
    line(`  ● ${p.label}  [${p.callableBy ?? "?"}${p.holder ? ` ${p.holder}` : ""}]`);
    for (const e of p.evidence) line(`      ${e}`);
  }

  const c = r.cas20;
  if (c) {
    line(
      `\nCAS20 ${c.variant}: ${c.adminCount} admin(s)${c.adminCount === 0 ? " (roles and policies can never change)" : ""}, supply cap ${c.supplyCap ?? "none"}${c.paused.length ? `, PAUSED: ${c.paused.join(", ")}` : ""}`,
    );
    for (const p of c.policies)
      if (p.kind !== "always_allow")
        line(
          `  policy ${p.scope}: ${p.kind} ${p.id}${p.admin ? `  (edited by ${p.admin})` : p.kind === "always_block" ? "" : "  (frozen)"}`,
        );
    if (c.policies.every((p) => p.kind === "always_allow"))
      line("  policies: all open (always allow)");
    line(
      `  new wallet -> new wallet transfer: ${c.freshTransfer.ok ? "ok" : `BLOCKED (${c.freshTransfer.reason})`}`,
    );
    if (c.featureActive === false) line("  CAS20 creation is not activated on this chain.");
  }

  const t = r.trading;
  if (t) {
    line(`\ntrading: ${t.venue}${t.note ? ` (${t.note})` : ""}`);
    const step = (n: string, x?: SimStep) => {
      if (!x) return `${n} -`;
      if (!x.ok) return `${n} FAILS: ${x.revert}`;
      return `${n} ok${x.taxPct !== null ? ` (tax ${x.taxPct}%)` : ""}`;
    };
    if (t.buy)
      line(
        `  ${step("buy", t.buy)}  |  ${step("transfer", t.transfer)}  |  ${t.sellUntested ? "sell NOT TESTED" : step("sell", t.sell)}`,
      );
    if (t.sell?.directTransferRevert) line(`  token's own reason: ${t.sell.directTransferRevert}`);
    if (t.statedTax)
      line(
        `  Flap stated tax ${t.statedTax.buyPct}% buy / ${t.statedTax.sellPct}% sell, curve ${t.flapProgressPct}% filled`,
      );
    if (t.roundTrip)
      line(
        `  buy ${bnb(t.roundTrip.inWei)} BNB and sell at once: ${t.roundTrip.lossPct}% lost (fees + tax + price impact)`,
      );
  }
  if (r.liquidity) {
    const usd =
      r.liquidity.liquidityUsd !== null
        ? `$${r.liquidity.liquidityUsd.toLocaleString("en-US")}`
        : "?";
    line(`liquidity: ${usd}  LP burned ${r.liquidity.lpBurnedPct}%`);
  }
  if (r.holders?.length) {
    line(
      `known holders: ${r.holders.map((h) => `${h.role === "curve" ? "Flap curve (unsold)" : h.role} ${h.pct}%`).join(", ")}`,
    );
  }
  if (r.flags.length) {
    line("\nnotes:");
    for (const f of r.flags) line(`  ⚑ ${f.text}`);
  }
  line(`\n${r.limits.join("\n")}`);
  return out.join("\n");
}
