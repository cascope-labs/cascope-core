import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TestProject } from "vitest/node";

export interface AnvilFixtures {
  rpcUrl: string;
  addresses: Record<string, string>;
}

declare module "vitest" {
  export interface ProvidedContext {
    anvil: AnvilFixtures | null;
    /** BSC mainnet fork with fixtures + PancakeSwap pools. Only when BSC_RPC_URL is set. */
    fork: AnvilFixtures | null;
  }
}

const FIXTURES = resolve(__dirname, "../../../fixtures");
// anvil account 0: a public, well-known test key. Only ever used on a local anvil chain.
const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

function has(bin: string): boolean {
  try {
    execFileSync(bin, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Starts a plain anvil chain and deploys the fixture tokens (no DEX) once for all tests. */
export default async function setup({ provide }: TestProject) {
  if (!has("anvil") || !has("forge") || !existsSync(resolve(FIXTURES, "lib/forge-std/src"))) {
    if (process.env.CI)
      throw new Error(
        "anvil/forge/forge-std missing in CI: run fixtures/install-deps.sh and install Foundry",
      );
    console.warn("[anvil.setup] Foundry or fixtures/lib missing: anvil tests will be skipped");
    provide("anvil", null);
    provide("fork", null);
    return;
  }
  const procs: ChildProcess[] = [];
  provide("anvil", await startChain([], procs));
  const forkUrl = process.env.BSC_RPC_URL;
  provide("fork", forkUrl ? await startChain(["--fork-url", forkUrl], procs) : null);
  if (!forkUrl)
    console.warn("[anvil.setup] BSC_RPC_URL not set: mainnet-fork trading tests will be skipped");
  return () => {
    for (const p of procs) p.kill();
  };
}

/** Start anvil, wait for it, deploy the fixtures. On a BSC fork the deploy also seeds PancakeSwap pools. */
async function startChain(extra: string[], procs: ChildProcess[]): Promise<AnvilFixtures> {
  const port = 20_000 + Math.floor(Math.random() * 10_000);
  const rpcUrl = `http://127.0.0.1:${port}`;
  procs.push(spawn("anvil", ["--port", String(port), "--silent", ...extra], { stdio: "ignore" }));
  for (let i = 0; i < 300; i++) {
    try {
      const r = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
      });
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const file = `out/addresses.${port}.json`;
  const fork = extra.includes("--fork-url");
  // forge refuses (does not wait) while another suite's deploy holds its lock: try again.
  for (let left = 60; ; left--) {
    try {
      execFileSync(
        "forge",
        [
          "script",
          "script/DeployFixtures.s.sol",
          "--rpc-url",
          rpcUrl,
          "--private-key",
          ANVIL_KEY,
          "--broadcast",
          ...(fork ? ["--slow"] : []),
        ],
        {
          cwd: FIXTURES,
          env: {
            ...process.env,
            ADDRESSES_FILE: `./${file}`,
            FOUNDRY_BROADCAST: `out/broadcast.${port}`,
            ...(fork ? {} : { NO_DEX: "true" }),
          },
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
      break;
    } catch (e) {
      const stderr = String((e as { stderr?: Buffer }).stderr ?? "");
      if (!left || !stderr.includes("lock acquisition failed")) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const addresses = JSON.parse(readFileSync(resolve(FIXTURES, file), "utf8")) as Record<
    string,
    string
  >;
  return { rpcUrl, addresses };
}
