#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type ChainKey,
  ScanError,
  cas20Activation,
  makeClient,
  probeRpc,
  rpcUrls,
  scan,
} from "@cascope/core";
import { CascopeApiError, CascopeClient } from "./client.js";
import { formatReport } from "./format.js";

const HELP = `cascope: see what a BNB Chain token can do before you trade it

usage:
  cascope scan <address> [--testnet] [--json] [--api <url>] [--no-sim]
  cascope doctor [--testnet]
  cascope --version

scan runs locally against BSC_RPC_URL (default: a public RPC), or through a CAScope API with --api.
Read-only: nothing is ever signed or sent.`;

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

/** Returns the process exit code: 0 ok, 1 usage/other error, 2 scan error (bad address, not a token, RPC). */
export async function main(
  argv: string[],
  log = console.log,
  err = console.error,
): Promise<number> {
  const flag = (f: string) => argv.includes(f);
  const apiIdx = argv.indexOf("--api");
  const api = apiIdx >= 0 ? argv[apiIdx + 1] : undefined;
  const positional = argv.filter(
    (a, i) => !a.startsWith("--") && !(apiIdx >= 0 && i === apiIdx + 1),
  );
  const [cmd, target] = positional;
  const chain: ChainKey = flag("--testnet") ? "bsc-testnet" : "bsc";
  const rpc = chain === "bsc" ? process.env.BSC_RPC_URL : process.env.BSC_TESTNET_RPC_URL;

  if (flag("--version")) {
    log(version());
    return 0;
  }
  if (cmd === "scan" && target) {
    try {
      const report = api
        ? await new CascopeClient({ baseUrl: api }).scan(target, { chain })
        : await scan(makeClient(chain, rpc), target, { simulate: !flag("--no-sim") });
      log(flag("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
      return 0;
    } catch (e) {
      if (e instanceof ScanError || e instanceof CascopeApiError) {
        err(`${e.code}: ${e.message}`);
        return 2;
      }
      err(`error: ${e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e)}`);
      return 1;
    }
  }
  if (cmd === "doctor") {
    let failed = false;
    // Each check has to work on at least one of the endpoints, since calls fall back between them.
    const met = new Map<string, boolean>();
    for (const url of rpcUrls(chain, rpc)) {
      log(URL.canParse(url) ? new URL(url).host : "(not a valid URL)");
      for (const r of await probeRpc(chain, url)) {
        if (r.required) met.set(r.check, met.get(r.check) || r.status === "ok");
        const mark = r.status === "ok" ? "✓" : r.required ? "✗" : "–";
        log(`  ${mark} ${r.check.padEnd(40)} ${r.detail}`);
      }
    }
    if ([...met.values()].includes(false)) failed = true;
    const act = await cas20Activation(makeClient(chain, rpc)).catch(() => null);
    if (act)
      log(
        `– CAS20 on ${chain}: asset ${act.asset ? "active" : "not active"}, stablecoin ${act.stablecoin ? "active" : "not active"}, policy registry ${act.policyRegistry ? "active" : "not active"}`,
      );
    if (!process.env.ETHERSCAN_API_KEY)
      log("– ETHERSCAN_API_KEY not set (optional): verified source and creator show as unknown");
    return failed ? 1 : 0;
  }
  log(HELP);
  return cmd ? 1 : 0;
}

// Run only when executed as a program (bin, node or tsx), not when imported by tests.
const self = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invoked === self) main(process.argv.slice(2)).then((code) => process.exit(code));
