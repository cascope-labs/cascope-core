import type { Address } from "viem";
import { type Cas20Info, type Cas20Role, type PolicyScope, ROLE_NAMES } from "./cas20.js";
import type { CallableBy, Flag, Permission, PermissionId } from "./report.js";

const short = (a: Address) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Who can use a role-gated power, from holders found + admin count. */
function roleAccess(
  info: Cas20Info,
  role: Cas20Role,
): { callableBy: CallableBy; holder: Address | null; evidence: string } {
  const holders = info.roles.find((r) => r.role === role)?.holders ?? [];
  const admins = info.roles.find((r) => r.role === "admin")?.holders ?? [];
  const name = ROLE_NAMES[role];
  if (holders.length > 0)
    return {
      callableBy: "role",
      holder: holders[0] ?? null,
      evidence: `${name} held by ${holders.join(", ")} (checked with hasRole)`,
    };
  if (info.adminCount > 0)
    return {
      callableBy: "admin",
      holder: admins[0] ?? null,
      evidence: `no ${name} holder found${info.rolesComplete ? "" : ` since block ${info.rolesFromBlock}`}; ${info.adminCount} admin(s) can grant it at any time`,
    };
  if (info.rolesComplete)
    return {
      callableBy: "nobody_now",
      holder: null,
      evidence: `no ${name} holder and no admin left: nobody can ever use it`,
    };
  return {
    callableBy: "not_tested",
    holder: null,
    evidence: `no admin left, so no new grants; ${name} holders from before block ${info.rolesFromBlock} are unknown (needs explorer key or indexer)`,
  };
}

function rolePerm(
  info: Cas20Info,
  id: PermissionId,
  label: string,
  role: Cas20Role,
  extra: string[] = [],
): Permission {
  const a = roleAccess(info, role);
  return {
    id,
    label,
    present: "yes",
    callableBy: a.callableBy,
    holder: a.holder,
    evidence: [`native CAS20 function, gated by ${ROLE_NAMES[role]}`, a.evidence, ...extra],
    source: ["rpc"],
  };
}

const LIST_KINDS = new Set(["blocklist", "allowlist", "union", "intersect"]);
const TRANSFER_SCOPES: PolicyScope[] = [
  "transfer_sender",
  "transfer_receiver",
  "transfer_executor",
];

export function cas20Permissions(info: Cas20Info): Permission[] {
  const perms: Permission[] = [];
  const policy = (s: PolicyScope) => info.policies.find((p) => p.scope === s);

  perms.push(
    rolePerm(info, "mint", "Create new tokens", "mint", [
      info.supplyCap ? `supply cap ${info.supplyCap} (raw units)` : "no supply cap set",
    ]),
  );
  perms.push({
    id: "burn_from",
    label: "Burn tokens from other wallets",
    present: "not_detected",
    evidence: ["CAS20 burn only burns the caller's own balance. Taking from others is 'seize'."],
    source: ["rpc"],
  });
  perms.push(
    rolePerm(
      info,
      "pause",
      "Pause all transfers",
      "pause",
      info.paused.length ? [`paused right now: ${info.paused.join(", ")}`] : [],
    ),
  );

  // Blocking: transfer policies that are lists. Editable while the list has a policy admin.
  const lists = TRANSFER_SCOPES.map(policy).filter((p) => p && LIST_KINDS.has(p.kind));
  const bl: Permission = {
    id: "blacklist",
    label: "Block addresses",
    present: lists.length ? "yes" : "not_detected",
    evidence: [],
    source: ["rpc"],
  };
  for (const p of lists) {
    if (!p) continue;
    bl.evidence.push(
      `${p.scope.toUpperCase()}_POLICY is ${p.kind} ${p.id}: ${p.admin ? `members edited by ${p.admin}` : "member list frozen (no policy admin)"}`,
    );
  }
  const editable = lists.find((p) => p?.admin);
  if (editable) {
    bl.callableBy = "admin";
    bl.holder = editable.admin;
  } else if (lists.length) bl.callableBy = "nobody_now";
  perms.push(bl);

  const admins = info.roles.find((r) => r.role === "admin")?.holders ?? [];
  perms.push({
    id: "change_policy",
    label: "Change who may send or receive",
    present: "yes",
    callableBy: info.adminCount > 0 ? "admin" : "nobody_now",
    holder: admins[0] ?? null,
    evidence: [
      info.adminCount > 0
        ? `${info.adminCount} DEFAULT_ADMIN_ROLE holder(s)${admins.length ? ` (${admins.map(short).join(", ")})` : ""} can switch any of the six policies, e.g. to an allowlist that stops all transfers`
        : "no admin left: policies can never be switched",
    ],
    source: ["rpc"],
  });

  const seizeExtra =
    info.freshWalletSeizable === false
      ? [
          `nobody can be seized right now: SEIZE_EXEMPT_POLICY is ${policy("seize_exempt")?.kind.replace("_", " ")}${info.adminCount > 0 ? " (an admin can change that)" : ""}`,
        ]
      : info.freshWalletSeizable
        ? ["a new holder's wallet is NOT exempt: its tokens can be taken"]
        : [];
  const seize = rolePerm(info, "seize", "Take tokens from any wallet (seize)", "seize", seizeExtra);
  if (info.freshWalletSeizable === false && info.adminCount === 0) seize.callableBy = "nobody_now";
  perms.push(seize);

  if (info.variant === "asset")
    perms.push(
      rolePerm(info, "revalue", "Change displayed balances (multiplier)", "operator", [
        `multiplier now ${info.multiplier ?? "?"} (1e18 = 1.0). Raw balances do not change; wallets that show scaled balances do`,
      ]),
    );

  perms.push({
    id: "upgrade",
    label: "Replace the contract logic",
    present: "not_detected",
    evidence: [
      "native CAS20: the token logic is part of the chain; token admins cannot replace it",
    ],
    source: ["rpc"],
  });
  return perms;
}

export function cas20Flags(info: Cas20Info): Flag[] {
  const f: Flag[] = [
    {
      code: "cas20",
      text: `Native CAS20 ${info.variant === "stablecoin" ? "stablecoin" : "asset"}: rules are enforced by the chain, and roles + policies decide who can do what.`,
    },
  ];
  if (!info.freshTransfer.ok)
    f.push({
      code: "cas20_transfer_blocked",
      text: `A new wallet cannot send this token to another new wallet: ${info.freshTransfer.reason}.`,
    });
  if (info.paused.length)
    f.push({ code: "cas20_paused", text: `Paused now: ${info.paused.join(", ")}.` });
  if (info.freshWalletSeizable)
    f.push({
      code: "cas20_seizable",
      text: "Tokens in ordinary wallets can be taken by SEIZE_ROLE holders.",
    });
  if (info.adminCount === 0)
    f.push({
      code: "cas20_no_admin",
      text: "No admin left: roles and policies can never be changed again.",
    });
  if (info.paymentLane)
    f.push({ code: "payment_lane", text: "Listed for the BEP-703 payment gas lane." });
  return f;
}

export function cas20Limits(info: Cas20Info): string[] {
  const out: string[] = [];
  if (!info.rolesComplete)
    out.push(
      `CAS20 role holders are listed from block ${info.rolesFromBlock} on; older grants need an explorer key or the indexer. The admin count is exact.`,
    );
  out.push(
    "Policy members (who is on a list) are not listed yet; the transfer check uses new wallets.",
  );
  return out;
}
