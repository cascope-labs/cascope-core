import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  http,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  createWalletClient,
  getAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

const FIXTURES = resolve(import.meta.dirname, "../../../fixtures");
// anvil account 0: public, well-known test key. Only ever used on a local anvil chain.
const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export function foundryAvailable(): boolean {
  try {
    execFileSync("anvil", ["--version"], { stdio: "ignore" });
    return existsSync(resolve(FIXTURES, "lib/forge-std/src"));
  } catch {
    return false;
  }
}

function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(resolve(FIXTURES, `out/${file}/${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

/** A private anvil chain for one test file (tests mine, snapshot and revert it). */
export async function startAnvil() {
  execFileSync("forge", ["build"], { cwd: FIXTURES, stdio: "ignore" });
  const port = 30_000 + Math.floor(Math.random() * 10_000);
  const rpcUrl = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn("anvil", ["--port", String(port), "--silent"], {
    stdio: "ignore",
  });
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
  const client = createPublicClient({
    chain: foundry,
    cacheTime: 0,
    pollingInterval: 50,
    transport: http(rpcUrl),
  }) as PublicClient;
  const wallet = createWalletClient({
    chain: foundry,
    account: privateKeyToAccount(ANVIL_KEY),
    transport: http(rpcUrl),
  });
  const deploy = async (file: string, name: string): Promise<Address> => {
    const { abi, bytecode } = artifact(file, name);
    const hash = await wallet.deployContract({ abi, bytecode });
    const r = await client.waitForTransactionReceipt({ hash });
    return getAddress(r.contractAddress as Address);
  };
  const emitterAbi = artifact("RadarEmitter.sol", "RadarEmitter").abi;
  const emitter = await deploy("RadarEmitter.sol", "RadarEmitter");
  /** Call an emitter function and wait until it is mined. */
  const emit = async (functionName: string, args: unknown[]) => {
    const hash = await wallet.writeContract({
      address: emitter,
      abi: emitterAbi,
      functionName,
      args,
    } as never);
    return client.waitForTransactionReceipt({ hash });
  };
  const rpc = (method: string, params: unknown[] = []) =>
    client.request({ method: method as never, params: params as never });
  return {
    rpcUrl,
    client,
    wallet,
    emitter,
    emit,
    deploy,
    mine: (n: number) => rpc("anvil_mine", [`0x${n.toString(16)}`]),
    snapshot: () => rpc("evm_snapshot") as Promise<Hex>,
    revert: (id: Hex) => rpc("evm_revert", [id]),
    stop: () => proc.kill(),
  };
}
