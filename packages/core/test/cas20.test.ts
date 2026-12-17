import { encodeErrorResult, getAddress, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { cas20Flags, cas20Permissions } from "../src/cas20-report.js";
import {
  ALWAYS_BLOCK,
  CAS20_ROOT,
  type Cas20Info,
  ROLE_IDS,
  SCOPE_IDS,
  balanceSlot,
  cas20Variant,
  explainCas20Revert,
  policyKind,
} from "../src/cas20.js";

const errs = parseAbi([
  "error PolicyForbids(bytes32,uint64)",
  "error ContractPaused(uint8)",
  "error AccessControlUnauthorizedAccount(address,bytes32)",
]);

describe("CAS20 constants (checked against the live chain, see docs/cas20.md)", () => {
  it("namespace root and balance slot", () => {
    expect(CAS20_ROOT.toString(16)).toBe(
      "562aafeb82006b6968827b59606253289ba8bc22c7d434d71765d5b3a068af00",
    );
    expect(balanceSlot(getAddress("0x000000000000000000000000000000000000cafe"))).toBe(
      "0x3915c106b565c743e334c29c405cf0db1debbb9c6677498c59afdc34fabb6ec6",
    );
    expect(SCOPE_IDS.seize_exempt).toBe(
      "0xedb5da348cfb67af08746d3afd1be81034b50d5c8576f31aff688f39dfd540ed",
    );
    expect(ROLE_IDS.mint).toBe(
      "0x154c00819833dac601ee5ddded6fda79d9d8b506b911b3dbd54cdb95fe6c3686",
    );
  });

  it("policy kinds and variants", () => {
    expect(policyKind(0n)).toBe("always_allow");
    expect(policyKind(ALWAYS_BLOCK)).toBe("always_block");
    expect(policyKind(0x11dn)).toBe("blocklist");
    expect(policyKind((1n << 56n) | 5n)).toBe("allowlist");
    expect(policyKind((3n << 56n) | 5n)).toBe("intersect");
    expect(cas20Variant("0xca52000000000000000000de41b90cb172a87777")).toBe("asset");
    expect(cas20Variant("0xca52000000000000000001000000000000000001")).toBe("stablecoin");
  });

  it("explains custom errors in plain words", () => {
    const d = (errorName: string, args: unknown[]) =>
      encodeErrorResult({ abi: errs, errorName: errorName as never, args: args as never });
    expect(explainCas20Revert(d("PolicyForbids", [SCOPE_IDS.transfer_sender, 0x11dn]))).toBe(
      "blocked by policy: TRANSFER_SENDER_POLICY (who may send) is blocklist 0x11d",
    );
    expect(explainCas20Revert(d("ContractPaused", [0]))).toMatch(/^paused: transfer/);
    expect(
      explainCas20Revert(
        d("AccessControlUnauthorizedAccount", [
          "0x000000000000000000000000000000000000dEaD",
          ROLE_IDS.seize,
        ]),
      ),
    ).toBe("0x000000000000000000000000000000000000dEaD lacks SEIZE_ROLE");
    expect(explainCas20Revert("0x")).toBeNull();
    expect(explainCas20Revert("0xdeadbeef")).toBe("unrecognised revert 0xdeadbeef");
  });
});

const base: Cas20Info = {
  variant: "asset",
  featureActive: true,
  adminCount: 0,
  roles: (
    ["admin", "mint", "burn", "seize", "pause", "unpause", "metadata", "operator"] as const
  ).map((role) => ({ role, holders: [] })),
  rolesComplete: true,
  rolesFromBlock: "1",
  policies: (
    [
      "transfer_sender",
      "transfer_receiver",
      "transfer_executor",
      "mint_receiver",
      "seize_exempt",
      "seize_receiver",
    ] as const
  ).map((scope) => ({ scope, id: "0x0", kind: "always_allow", admin: null })),
  paused: [],
  supplyCap: null,
  multiplier: "1000000000000000000",
  paymentLane: false,
  freshTransfer: { ok: true, source: ["sim"] },
  freshWalletSeizable: false,
};

describe("CAS20 report mapping", () => {
  it("fully locked token: no live powers", () => {
    const perms = cas20Permissions(base);
    const live = perms.filter((p) =>
      ["role", "admin", "owner", "anyone"].includes(p.callableBy ?? ""),
    );
    expect(live).toEqual([]);
    expect(perms.find((p) => p.id === "mint")?.callableBy).toBe("nobody_now");
    expect(cas20Flags(base).map((f) => f.code)).toEqual(["cas20", "cas20_no_admin"]);
  });

  it("unknown history is not reported as 'nobody'", () => {
    const perms = cas20Permissions({ ...base, rolesComplete: false });
    expect(perms.find((p) => p.id === "mint")?.callableBy).toBe("not_tested");
  });

  it("an admin can grant every role, and can switch policies", () => {
    const perms = cas20Permissions({ ...base, adminCount: 2 });
    expect(perms.find((p) => p.id === "mint")?.callableBy).toBe("admin");
    expect(perms.find((p) => p.id === "change_policy")?.callableBy).toBe("admin");
    expect(perms.find((p) => p.id === "seize")?.evidence.join(" ")).toMatch(
      /nobody can be seized right now.*an admin can change that/,
    );
  });

  it("stablecoin has no revalue power", () => {
    expect(
      cas20Permissions({ ...base, variant: "stablecoin" }).some((p) => p.id === "revalue"),
    ).toBe(false);
  });
});
