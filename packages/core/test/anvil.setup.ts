import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { GlobalSetupContext } from "vitest/node";

export interface AnvilFixtures {
  rpcUrl: string;
  addresses: Record<string, string>;
}

declare module "vitest" {
  export interface ProvidedContext {
    anvil: AnvilFixtures | null;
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
export default async function setup({ provide }: GlobalSetupContext) {
  if (!has("anvil") || !has("forge") || !existsSync(resolve(FIXTURES, "lib/forge-std/src"))) {
    if (process.env.CI)
      throw new Error(
        "anvil/forge/forge-std missing in CI: run fixtures/install-deps.sh and install Foundry",
      );
    console.warn("[anvil.setup] Foundry or fixtures/lib missing: anvil tests will be skipped");
    provide("anvil", null);
    return;
  }
  const port = 20_000 + Math.floor(Math.random() * 10_000);
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil: ChildProcess = spawn("anvil", ["--port", String(port), "--silent"], {
    stdio: "ignore",
  });
  for (let i = 0; i < 50; i++) {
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
    ],
    {
      cwd: FIXTURES,
      env: { ...process.env, NO_DEX: "true" },
      stdio: "ignore",
    },
  );
  const addresses = JSON.parse(
    readFileSync(resolve(FIXTURES, "addresses.anvil.json"), "utf8"),
  ) as Record<string, string>;
  provide("anvil", { rpcUrl, addresses });
  return () => {
    anvil.kill();
  };
}
