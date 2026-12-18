import { type Address, getAddress } from "viem";
import type { Flag } from "./report.js";

/**
 * Well-known BNB Chain tokens whose names and symbols scammers copy. Addresses were checked
 * on-chain (symbol() matches). A token using one of these symbols or names at another address
 * gets the `impersonation` flag.
 */
export const KNOWN_TOKENS: { symbol: string; name: string; address: Address }[] = [
  ["USDT", "Tether USD", "0x55d398326f99059fF775485246999027B3197955"],
  ["USDC", "USD Coin", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d"],
  ["BUSD", "BUSD Token", "0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56"],
  ["FDUSD", "First Digital USD", "0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409"],
  ["DAI", "Dai Token", "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3"],
  ["WBNB", "Wrapped BNB", "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"],
  ["CAKE", "PancakeSwap Token", "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82"],
  ["ETH", "Ethereum Token", "0x2170Ed0880ac9A755fd29B2688956BD959F933F8"],
  ["BTCB", "BTCB Token", "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c"],
  ["XRP", "XRP Token", "0x1D2F0da169ceB9fC7B3144628dB156f3F6c60dBE"],
  ["DOGE", "Dogecoin", "0xbA2aE424d960c26247Dd6c32edC70B295c744C43"],
  ["ADA", "Cardano Token", "0x3EE2200Efb3400fAbB9AacF31297cBdD1d435D47"],
].map(([symbol, name, address]) => ({
  symbol: symbol as string,
  name: name as string,
  address: getAddress(address as string),
}));

/** Characters that change how text displays without being visible: bidi controls, zero-width, C0/C1. */
// Built from a string so the source holds no regex with raw control-character ranges.
const HIDDEN_CLASS =
  "[\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0]";
const HIDDEN = new RegExp(HIDDEN_CLASS, "g");

/** Common look-alike letters (Cyrillic, Greek, fullwidth handled by NFKC) mapped to Latin. */
const CONFUSABLE: Record<string, string> = {
  а: "a",
  в: "b",
  с: "c",
  е: "e",
  һ: "h",
  і: "i",
  ј: "j",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  ѕ: "s",
  т: "t",
  у: "y",
  х: "x",
  ԁ: "d",
  ԛ: "q",
  ԝ: "w",
  ѵ: "v",
  α: "a",
  β: "b",
  ε: "e",
  η: "n",
  ι: "i",
  κ: "k",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
  γ: "y",
  ϲ: "c",
  ʏ: "y",
  ɡ: "g",
  ı: "i",
  ℓ: "l",
};

/** Fold text to what a reader sees: NFKC, hidden characters removed, look-alikes mapped, letters/digits only. */
export function skeleton(text: string): string {
  return [...text.normalize("NFKC").replace(HIDDEN, "").toLowerCase()]
    .map((ch) => CONFUSABLE[ch] ?? ch)
    .join("")
    .replace(/[^a-z0-9]/g, "")
    .replace(/0/g, "o");
}

export function hasHiddenChars(text: string | null): boolean {
  return !!text && new RegExp(HIDDEN_CLASS).test(text);
}

/** Flags for a token's name and symbol: look-alikes of a known token, and hidden characters. */
export function identityFlags(
  address: Address,
  chainId: number,
  name: string | null,
  symbol: string | null,
): Flag[] {
  const flags: Flag[] = [];
  const s = symbol ? skeleton(symbol) : "";
  const n = name ? skeleton(name) : "";
  const hit = KNOWN_TOKENS.find(
    (k) =>
      (s && (s === skeleton(k.symbol) || s === skeleton(k.name))) ||
      (n && (n === skeleton(k.name) || n === skeleton(k.symbol))),
  );
  if (hit && !(chainId === 56 && getAddress(address) === hit.address))
    flags.push({
      code: "impersonation",
      text: `Uses the name or symbol of ${hit.symbol} (${hit.name}), but it is not that token. The real ${hit.symbol} on BNB Chain is ${hit.address}.`,
      evidence: `symbol ${JSON.stringify(symbol)}, name ${JSON.stringify(name)}`,
    });
  if (hasHiddenChars(name) || hasHiddenChars(symbol))
    flags.push({
      code: "hidden_chars",
      text: "The name or symbol contains invisible or text-direction characters, which can make it display as something else.",
      evidence: `symbol ${JSON.stringify(symbol)}, name ${JSON.stringify(name)}`,
    });
  return flags;
}
