import {
  type Address,
  type Hex,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  toHex,
} from "viem";
import { bsc, bscTestnet } from "viem/chains";
import { describe, expect, it } from "vitest";
import {
  ALWAYS_BLOCK,
  CAS20_FACTORY,
  CAS20_SLOT,
  POLICY_REGISTRY,
  ROLE_IDS,
  SCOPE_IDS,
  explainCas20Revert,
  roleSlot,
  slotAt,
} from "../src/cas20.js";
import type { AssetReport } from "../src/report.js";
import { makeClient } from "../src/rpc.js";
import { scan } from "../src/scan.js";
import { overrideClient } from "./override.js";
import { expectValidReport } from "./schema.js";

// Live BSC testnet (CAS20 is active there). Runs when BSC_TESTNET_RPC_URL is set; CI runs it
// as a soft step. Every asserted state comes from overrides, so third-party changes to the
// fixture token do not break these tests.
const RPC = process.env.BSC_TESTNET_RPC_URL;
const SIM1 = getAddress("0xca52000000000000000000de41b90cb172a87777");
const MINTER = getAddress("0x00000000000000000000000000000000000a1001");
const SEIZER = getAddress("0x00000000000000000000000000000000000a1002");
const ADMIN = getAddress("0x00000000000000000000000000000000000a1003");
const word = (v: bigint): Hex => toHex(v, { size: 32 });
const lanes = (a: bigint, b = 0n, c = 0n) => word(a | (b << 64n) | (c << 128n));

async function scanSim1(
  slots: Record<Hex, Hex>,
  roleCandidates: Address[] = [],
): Promise<AssetReport> {
  const client = overrideClient(bscTestnet, RPC ?? "", { [SIM1]: slots });
  return expectValidReport(
    await scan(client, SIM1, {
      explorerApiKey: "",
      simulate: false,
      hints: { roleCandidates },
    }),
  );
}
const perm = (r: AssetReport, id: string) => r.permissions.find((p) => p.id === id);
const OPEN = {
  [slotAt(CAS20_SLOT.transferPolicies)]: word(0n),
  [slotAt(CAS20_SLOT.seizePolicies)]: word(0n),
  [slotAt(CAS20_SLOT.paused)]: word(0n),
  [slotAt(CAS20_SLOT.adminCount)]: word(0n),
};

describe.skipIf(!RPC)("CAS20 on BSC testnet (live)", () => {
  it("F2 reads a real CAS20 token: standard, variant, six policies", async () => {
    const r = await scanSim1({});
    expect(r.standard).toBe("cas20");
    expect(r.cas20?.variant).toBe("asset");
    expect(r.cas20?.featureActive).toBe(true);
    expect(r.cas20?.policies.map((p) => p.scope)).toEqual([
      "transfer_sender",
      "transfer_receiver",
      "transfer_executor",
      "mint_receiver",
      "seize_exempt",
      "seize_receiver",
    ]);
    expect(perm(r, "upgrade")?.present).toBe("not_detected");
    expect(r.flags[0]?.code).toBe("cas20");
  }, 120_000);

  it("F2 lists role holders confirmed with hasRole", async () => {
    const r = await scanSim1(
      {
        ...OPEN,
        [slotAt(CAS20_SLOT.adminCount)]: word(1n),
        [roleSlot(ROLE_IDS.admin, ADMIN)]: word(1n),
        [roleSlot(ROLE_IDS.mint, MINTER)]: word(1n),
        [roleSlot(ROLE_IDS.pause, MINTER)]: word(1n),
        [roleSlot(ROLE_IDS.seize, SEIZER)]: word(1n),
      },
      [ADMIN, MINTER, SEIZER],
    );
    const holders = Object.fromEntries(r.cas20?.roles.map((x) => [x.role, x.holders]) ?? []);
    expect(holders).toMatchObject({
      admin: [ADMIN],
      mint: [MINTER],
      pause: [MINTER],
      seize: [SEIZER],
      burn: [],
    });
    expect(perm(r, "mint")).toMatchObject({ callableBy: "role", holder: MINTER });
    expect(perm(r, "change_policy")).toMatchObject({ callableBy: "admin", holder: ADMIN });
    // operator role not held: the admin can still grant it
    expect(perm(r, "revalue")?.callableBy).toBe("admin");
  }, 120_000);

  it("F3 receiver allowlist (always block): transfer blocked by policy, with the reason", async () => {
    const r = await scanSim1({
      ...OPEN,
      [slotAt(CAS20_SLOT.transferPolicies)]: lanes(0n, ALWAYS_BLOCK),
    });
    const recv = r.cas20?.policies.find((p) => p.scope === "transfer_receiver");
    expect(recv).toMatchObject({ kind: "always_block", id: "0x100000000000001" });
    expect(r.cas20?.freshTransfer.ok).toBe(false);
    expect(r.cas20?.freshTransfer.reason).toMatch(
      /blocked by policy: TRANSFER_RECEIVER_POLICY \(who may receive\) is always block/,
    );
    expect(r.flags.map((f) => f.code)).toContain("cas20_transfer_blocked");
  }, 120_000);

  it("F3 sender blocklist shows mode and stays open for new wallets", async () => {
    const r = await scanSim1({ ...OPEN, [slotAt(CAS20_SLOT.transferPolicies)]: lanes(0x11dn) });
    expect(r.cas20?.policies[0]).toMatchObject({ kind: "blocklist", id: "0x11d" });
    expect(r.cas20?.freshTransfer.ok).toBe(true);
    expect(perm(r, "blacklist")?.present).toBe("yes");
  }, 120_000);

  it("transfer pause shows as paused and blocks the transfer", async () => {
    const r = await scanSim1({ ...OPEN, [slotAt(CAS20_SLOT.paused)]: word(1n) });
    expect(r.cas20?.paused).toEqual(["transfer"]);
    expect(r.cas20?.freshTransfer.reason).toMatch(/paused: transfer/);
    expect(r.flags.map((f) => f.code)).toEqual(
      expect.arrayContaining(["cas20_paused", "cas20_transfer_blocked"]),
    );
  }, 120_000);

  it("F4 seize armed: SEIZE_ROLE held and new wallets not exempt", async () => {
    const r = await scanSim1(
      {
        ...OPEN,
        [slotAt(CAS20_SLOT.seizePolicies)]: lanes(ALWAYS_BLOCK),
        [roleSlot(ROLE_IDS.seize, SEIZER)]: word(1n),
      },
      [SEIZER],
    );
    expect(r.cas20?.freshWalletSeizable).toBe(true);
    expect(perm(r, "seize")).toMatchObject({ present: "yes", callableBy: "role", holder: SEIZER });
    expect(r.flags.map((f) => f.code)).toContain("cas20_seizable");
  }, 120_000);

  it("seize disarmed: every wallet exempt and no admin -> nobody_now", async () => {
    const r = await scanSim1({ ...OPEN, [roleSlot(ROLE_IDS.seize, SEIZER)]: word(0n) });
    expect(r.cas20?.freshWalletSeizable).toBe(false);
    expect(perm(r, "seize")?.callableBy).toBe("nobody_now");
    expect(r.flags.map((f) => f.code)).toContain("cas20_no_admin");
  }, 120_000);

  it("decodes a real chain revert: create token + blocklist + transfer in eth_simulateV1", async () => {
    const c = makeClient("bsc-testnet", RPC);
    const me = getAddress("0x00000000000000000000000000000000ca5c0fe3");
    const bad = getAddress("0x00000000000000000000000000000000000bad01");
    const abi = parseAbi([
      "function createCAS20(uint8,bytes32,bytes,bytes[]) returns (address)",
      "function getCAS20Address(uint8,address,bytes32) view returns (address)",
      "function createPolicyWithAccounts(address,uint8,address[]) returns (uint64)",
      "function grantRole(bytes32,address)",
      "function mint(address,uint256)",
      "function updatePolicy(bytes32,uint64)",
      "function transfer(address,uint256) returns (bool)",
    ]);
    const salt = keccak256(toHex(`cascope-test-${Date.now()}`));
    const token = await c.readContract({
      address: CAS20_FACTORY,
      abi,
      functionName: "getCAS20Address",
      args: [0, me, salt],
    });
    // Create params are ONE ABI-encoded struct (leading offset word), not a flat list.
    const params = encodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { type: "uint8" },
            { type: "string" },
            { type: "string" },
            { type: "address" },
            { type: "uint8" },
          ],
        },
      ],
      [[1, "CAScope Test", "CSTEST", me, 18]],
    );
    const call = (to: Address, data: Hex) => ({ from: me, to, data });
    const data = (functionName: string, args: unknown[]) =>
      encodeFunctionData({ abi, functionName: functionName as never, args: args as never });
    const bn = await c.getBlockNumber();
    const res = (await c.request({
      method: "eth_simulateV1" as never,
      params: [
        {
          blockStateCalls: [
            {
              calls: [
                call(CAS20_FACTORY, data("createCAS20", [0, salt, params, []])),
                call(POLICY_REGISTRY, data("createPolicyWithAccounts", [me, 0, [bad]])),
                call(token, data("grantRole", [ROLE_IDS.mint, me])),
                call(token, data("mint", [me, 10n ** 18n])),
                // policy id: counter-based, read from the 2nd call's return below
              ],
            },
          ],
        },
        toHex(bn),
      ] as never,
    })) as unknown as { calls: { status: Hex; returnData: Hex }[] }[];
    const calls = res[0]?.calls ?? [];
    expect(calls.map((x) => x.status)).toEqual(["0x1", "0x1", "0x1", "0x1"]);
    const policyId = BigInt(calls[1]?.returnData ?? "0x0");

    const res2 = (await c.request({
      method: "eth_simulateV1" as never,
      params: [
        {
          blockStateCalls: [
            {
              calls: [
                call(CAS20_FACTORY, data("createCAS20", [0, salt, params, []])),
                call(POLICY_REGISTRY, data("createPolicyWithAccounts", [me, 0, [bad]])),
                call(token, data("grantRole", [ROLE_IDS.mint, me])),
                call(token, data("mint", [me, 10n ** 18n])),
                call(token, data("updatePolicy", [SCOPE_IDS.transfer_receiver, policyId])),
                call(token, data("transfer", [bad, 1n])),
              ],
            },
          ],
        },
        toHex(bn),
      ] as never,
    })) as unknown as { calls: { status: Hex; error?: { data?: Hex } }[] }[];
    const last = res2[0]?.calls.at(-1);
    expect(last?.status).toBe("0x0");
    expect(explainCas20Revert(last?.error?.data)).toBe(
      `blocked by policy: TRANSFER_RECEIVER_POLICY (who may receive) is blocklist 0x${policyId.toString(16)}`,
    );
  }, 120_000);

  it("F6 a plain BEP-20 on testnet is bep20, never cas20", async () => {
    const client = overrideClient(bscTestnet, RPC ?? "", {});
    const r = await scan(client, "0x337610d27c682E347C9cD60BD4b3b107C9d34dDd", {
      explorerApiKey: "",
      simulate: false,
    });
    expect(r.standard).toBe("bep20");
    expect(r.cas20).toBeUndefined();
  }, 120_000);

  it("mainnet: CAS20-format address explains that creation is not activated", async () => {
    const client = overrideClient(bsc, process.env.BSC_RPC_URL ?? bsc.rpcUrls.default.http[0], {});
    await expect(
      scan(client, "0xca52000000000000000000de41b90cb172a87777", { explorerApiKey: "" }),
    ).rejects.toMatchObject({
      code: "not_contract",
      message: expect.stringMatching(/not activated on this chain/),
    });
  }, 120_000);
});
