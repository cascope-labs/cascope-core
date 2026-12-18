import { CHAINS, parseAddress } from "@cascope/core";
import type { Alert, RadarStore } from "./db.js";
import { sleep } from "./indexer.js";

/**
 * Untrusted text (token names, symbols, labels) for Telegram's HTML parse mode:
 * strip control and bidi-override characters (used to spoof names), escape &, <, >, ",
 * and cut to `max` characters. Nothing in the result can open a tag or a link.
 */
export function cleanText(s: string | null | undefined, max = 64): string {
  const t = String(s ?? "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .trim();
  const cut = [...t].length > max ? `${[...t].slice(0, max - 1).join("")}…` : t;
  return cut
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const EXPLORER: Record<number, string> = {
  56: "https://bscscan.com",
  97: "https://testnet.bscscan.com",
};
const ICON = { high: "🔴", warn: "🟠", info: "🔵" } as const;

/** Links only ever point at the explorer, built from validated addresses/hashes. */
function link(chainId: number, kind: "token" | "tx", value: string, text: string): string {
  const base = EXPLORER[chainId];
  const ok = kind === "tx" ? /^0x[0-9a-fA-F]{64}$/.test(value) : parseAddress(value).ok;
  return base && ok ? `<a href="${base}/${kind}/${value}">${text}</a>` : text;
}

export function formatAlert(a: Alert): string {
  const name = a.label ?? a.symbol;
  const lines = [
    `${ICON[a.severity]} <b>${cleanText(a.title, 200)}</b>`,
    `${name ? `${cleanText(name)} ` : ""}${link(a.chainId, "token", a.token, `<code>${a.token}</code>`)}${a.chainId === 97 ? " (testnet)" : ""}`,
    ...a.detail.slice(0, 6).map((d) => `• ${cleanText(d, 200)}`),
  ];
  if (a.txHash.startsWith("0x"))
    lines.push(
      `${link(a.chainId, "tx", a.txHash, "transaction")}${a.blockNumber ? ` · block ${a.blockNumber}` : ""}`,
    );
  lines.push("<i>A change in what the token allows, not a prediction.</i>");
  return lines.join("\n");
}

export interface TelegramOptions {
  token: string;
  /** Chat (channel or group) that receives alerts. */
  chatId: string;
  /** Telegram user ids allowed to manage the watchlist with /watch, /unwatch. */
  adminIds?: string[];
  apiBase?: string;
  fetchImpl?: typeof fetch;
  /** Minimum gap between messages (Telegram allows ~20/min per group). */
  minIntervalMs?: number;
  log?: (m: string) => void;
}

/** Remove the bot token from any text before it is logged (smoke G8). */
export function redact(text: string, token: string): string {
  return token ? text.split(token).join("<bot-token>") : text;
}

export class TelegramBot {
  private lastSend = 0;
  private api: string;

  constructor(
    private store: RadarStore,
    private opts: TelegramOptions,
  ) {
    this.api = `${opts.apiBase ?? "https://api.telegram.org"}/bot${opts.token}`;
  }

  private async call<T>(method: string, body: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(`${this.api}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(35_000),
      });
    } catch (e) {
      throw new Error(redact(`telegram ${method}: ${String(e)}`, this.opts.token));
    }
    const j = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      description?: string;
      parameters?: { retry_after?: number };
    };
    if (res.status === 429) {
      const wait = j.parameters?.retry_after ?? 5;
      await sleep(wait * 1000);
      throw new Error(`telegram ${method}: rate limited, waited ${wait}s`);
    }
    if (!j.ok)
      throw new Error(
        redact(`telegram ${method}: ${res.status} ${j.description ?? ""}`, this.opts.token),
      );
    return j.result as T;
  }

  async send(chatId: string, html: string): Promise<void> {
    const gap = (this.opts.minIntervalMs ?? 1100) - (Date.now() - this.lastSend);
    if (gap > 0) await sleep(gap);
    this.lastSend = Date.now();
    await this.call("sendMessage", {
      chat_id: chatId,
      text: html,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  }

  /** Deliver pending alerts, oldest first. Returns how many were sent. */
  async deliver(): Promise<number> {
    let sent = 0;
    for (const a of this.store.pendingNotifications(5)) {
      try {
        await this.send(this.opts.chatId, formatAlert(a));
        this.store.markNotified(a.id, true);
        sent++;
      } catch (e) {
        this.store.markNotified(a.id, false);
        this.opts.log?.(`alert ${a.id} not delivered: ${redact(String(e), this.opts.token)}`);
      }
    }
    return sent;
  }

  /** Handle commands sent to the bot. Only admins can change the watchlist. */
  async commands(timeoutSec = 0): Promise<number> {
    const offset = Number(this.store.getMeta("telegram-offset") ?? 0);
    const updates = await this.call<
      {
        update_id: number;
        message?: { text?: string; chat: { id: number }; from?: { id: number } };
      }[]
    >("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["message"] });
    for (const u of updates) {
      this.store.setMeta("telegram-offset", String(u.update_id + 1));
      const m = u.message;
      if (!m?.text?.startsWith("/")) continue;
      const reply = await this.handle(m.text, String(m.from?.id ?? ""));
      if (reply) await this.send(String(m.chat.id), reply);
    }
    return updates.length;
  }

  async handle(text: string, fromId: string): Promise<string | null> {
    const [rawCmd, arg1, ...rest] = text.trim().split(/\s+/);
    const cmd = (rawCmd ?? "").split("@")[0];
    const admin = (this.opts.adminIds ?? []).includes(fromId);
    const net = (s: string | undefined) => (s === "testnet" ? 97 : 56);
    if (cmd === "/start" || cmd === "/help")
      return [
        "<b>CAScope alerts</b>: changes in what watched BNB Chain tokens allow (owner, fees, blacklist, pause, roles, upgrades).",
        "Read-only: this bot never asks for a wallet, a key or a signature.",
        admin
          ? "\nAdmin: /watch &lt;address&gt; [testnet] [label], /unwatch &lt;address&gt; [testnet], /list [testnet]"
          : "",
      ].join("\n");
    if (!["/watch", "/unwatch", "/list"].includes(cmd ?? "")) return null;
    if (!admin) return "Only the CAScope team can change the watchlist.";
    if (cmd === "/list") {
      const chainId = net(arg1);
      const list = this.store.listWatch(chainId);
      if (!list.length) return `Watchlist (${chainId === 97 ? "testnet" : "mainnet"}) is empty.`;
      return list
        .map(
          (w) => `• ${cleanText(w.label ?? w.lastSummary?.symbol ?? "?")} <code>${w.token}</code>`,
        )
        .join("\n");
    }
    const p = parseAddress(arg1 ?? "");
    if (!p.ok) return "Usage: /watch &lt;address&gt; [testnet] [label]";
    const testnet = rest[0] === "testnet";
    const chainId = testnet ? 97 : 56;
    const label = (testnet ? rest.slice(1) : rest).join(" ").slice(0, 40) || null;
    if (cmd === "/watch") {
      const added = this.store.addWatch(chainId, p.address, label, `telegram:${fromId}`);
      return added
        ? `Watching <code>${p.address}</code> on ${CHAINS[testnet ? "bsc-testnet" : "bsc"].name}${label ? ` as ${cleanText(label)}` : ""}.`
        : "Already on the watchlist.";
    }
    return this.store.removeWatch(chainId, p.address) ? "Removed." : "Not on the watchlist.";
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.deliver();
        if (this.opts.adminIds?.length) await this.commands(0);
      } catch (e) {
        this.opts.log?.(redact(String(e), this.opts.token));
      }
      await sleep(2000, signal);
    }
  }
}
