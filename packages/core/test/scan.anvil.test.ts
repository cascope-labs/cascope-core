import { http, type Address, type PublicClient, createPublicClient } from "viem";
import { foundry } from "viem/chains";
import { describe, expect, inject, it } from "vitest";
import type { AssetReport, PermissionId } from "../src/report.js";
import { scan } from "../src/scan.js";
import { expectValidReport } from "./schema.js";

const fx = inject("anvil");
const client = fx
  ? (createPublicClient({ chain: foundry, transport: http(fx.rpcUrl) }) as PublicClient)
  : null;
const A = (k: string) => (fx?.addresses[k] ?? "") as Address;
const deployer = () => A("deployer");

async function run(key: string, hints = true): Promise<AssetReport> {
  return expectValidReport(
    await scan(client as PublicClient, A(key), {
      explorerApiKey: "",
      simulate: false,
      hints: hints ? { creator: deployer() } : undefined,
    }),
  );
}
const perm = (r: AssetReport, id: PermissionId) => r.permissions.find((p) => p.id === id);
const live = (r: AssetReport) =>
  r.permissions
    .filter(
      (p) =>
        p.present === "yes" && ["owner", "admin", "anyone", "insider"].includes(p.callableBy ?? ""),
    )
    .map((p) => p.id);

describe.skipIf(!fx)("scan on anvil fixtures", () => {
  it("C1 basics on CLEAN1", async () => {
    const r = await run("CLEAN1");
    expect(r.standard).toBe("bep20");
    expect(r.basics).toMatchObject({
      name: "CAScope Fixture Clean One",
      symbol: "FXCLN1",
      decimals: 18,
      totalSupply: (10n ** 27n).toString(),
    });
    expect(r.basics.verifiedSource).toBeNull(); // no explorer key: unknown, not false
  });

  it("C2 ownership: CLEAN2 renounced, HIDDENMINT owned by an EOA", async () => {
    const c2 = await run("CLEAN2");
    expect(c2.ownership).toMatchObject({ ownerFunction: "owner", renounced: true });
    const hm = await run("HIDDENMINT");
    expect(hm.ownership).toMatchObject({ owner: deployer(), renounced: false, ownerType: "eoa" });
    const c1 = await run("CLEAN1");
    expect(c1.ownership.ownerFunction).toBeNull();
  });

  it("C3 FAKERENOUNCE is flagged as reversible, CLEAN2 is not", async () => {
    const f = await run("FAKERENOUNCE");
    expect(f.ownership.renounced).toBe(true);
    expect(perm(f, "renounce_reversible")).toMatchObject({ present: "yes", callableBy: "insider" });
    expect(f.flags.map((x) => x.code)).toContain("renounce_reversible");
    expect(perm(f, "set_fee")?.present).toBe("yes");
    const c2 = await run("CLEAN2");
    expect(perm(c2, "renounce_reversible")?.present).toBe("not_detected");
  });

  it("C3b without a creator hint the restore check says it did not run", async () => {
    const f = await run("FAKERENOUNCE", false);
    expect(perm(f, "renounce_reversible")).toMatchObject({
      present: "not_detected",
      callableBy: "not_tested",
    });
  });

  it("C4 PROXY: transparent EIP-1967 with implementation and admin", async () => {
    const r = await run("PROXY");
    expect(r.proxy).toMatchObject({
      isProxy: true,
      kind: "eip1967-transparent",
      upgradeable: true,
      implementation: A("PROXY_IMPL_V1"),
      admin: deployer(),
    });
    expect(perm(r, "upgrade")).toMatchObject({
      present: "yes",
      callableBy: "admin",
      holder: deployer(),
    });
    expect(r.basics.symbol).toBe("FXPROXY");
  });

  it.each([
    ["HIDDENMINT", "mint"],
    ["BLACKLIST", "blacklist"],
    ["PAUSABLE", "pause"],
    ["MAXTX", "set_max_tx"],
    ["TAX99", "set_fee"],
  ] as const)("C5 %s -> %s callable by owner", async (key, id) => {
    const r = await run(key);
    expect(perm(r, id)).toMatchObject({ present: "yes", callableBy: "owner", holder: deployer() });
    expect(perm(r, id)?.evidence.join(" ")).toMatch(/found in bytecode/);
    expect(live(r)).toEqual([id]);
  });

  it("C5 FREEZER: freeze, take funds, setPause and two-sided fees under less common names", async () => {
    const r = await run("FREEZER");
    expect(live(r).sort()).toEqual(["blacklist", "pause", "set_fee"]);
    for (const id of ["blacklist", "pause", "set_fee"] as const)
      expect(perm(r, id)?.callableBy).toBe("owner");
    // Reverts for the owner too, because the dummy wallet is not frozen: reported as restricted.
    expect(perm(r, "seize")?.callableBy).toBe("restricted");
  });

  it.each(["CLEAN1", "CLEAN2", "CLEAN3"])(
    "C6 %s has no active powers and no flags beyond renounced",
    async (key) => {
      const r = await run(key);
      expect(live(r)).toEqual([]);
      for (const p of r.permissions) expect(p.present === "yes" ? p.id : "ok").toBe("ok");
      expect(r.flags.filter((f) => f.code !== "renounced")).toEqual([]);
    },
  );

  it("H8 IMPOSTOR: look-alike USDT symbol and hidden characters are flagged, raw text kept", async () => {
    const r = await run("IMPOSTOR");
    expect(r.basics.symbol).toBe("U\u0405DT");
    expect(r.basics.name).toContain("<script>");
    const codes = r.flags.map((f) => f.code);
    expect(codes.slice(0, 2)).toEqual(["impersonation", "hidden_chars"]);
    expect(r.flags[0]?.text).toContain("0x55d398326f99059fF775485246999027B3197955");
    expect(live(r)).toEqual(["mint"]);
  });

  it("F6 no BEP-20 fixture is ever reported as CAS20", async () => {
    const keys = Object.keys(fx?.addresses ?? {}).filter(
      (k) => k !== "deployer" && !k.includes("_IMPL"),
    );
    expect(keys.length).toBeGreaterThan(8);
    for (const k of keys) {
      const r = await scan(client as PublicClient, A(k), {
        explorerApiKey: "",
        simulate: false,
      }).catch(() => null);
      if (!r) continue; // non-token helper contracts
      expect([k, r.standard, r.cas20]).toEqual([k, "bep20", undefined]);
    }
  });

  it("C7 EOA and non-token contract give clean errors", async () => {
    await expect(
      scan(client as PublicClient, deployer(), { explorerApiKey: "", simulate: false }),
    ).rejects.toMatchObject({ code: "not_contract" });
    // A contract whose code is a single STOP: every call succeeds with empty return data.
    const stub = "0x00000000000000000000000000000000000c0de1";
    await fetch(fx?.rpcUrl ?? "", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "anvil_setCode",
        params: [stub, "0x00"],
      }),
    });
    await expect(
      scan(client as PublicClient, stub, { explorerApiKey: "", simulate: false }),
    ).rejects.toMatchObject({
      code: "not_token",
    });
  });

  it.each(["", "0x123", "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095C", "hello"])(
    "C8 rejects %j",
    async (input) => {
      await expect(scan(client as PublicClient, input)).rejects.toMatchObject({
        code: "invalid_address",
      });
    },
  );
});
