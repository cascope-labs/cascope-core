import type { AssetReport, ChainKey } from "@cascope/core";

export interface ClientOptions {
  /** API base URL, e.g. https://api.example.com (a trailing slash is fine). */
  baseUrl: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class CascopeApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "CascopeApiError";
  }
}

/** Thin client for the CAScope REST API. Returns the same AssetReport as a local scan. */
export class CascopeClient {
  private base: string;
  private f: typeof fetch;
  constructor(private opts: ClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, "");
    this.f = opts.fetch ?? fetch;
  }

  async scan(address: string, opts: { chain?: ChainKey } = {}): Promise<AssetReport> {
    const q = opts.chain && opts.chain !== "bsc" ? `?chain=${encodeURIComponent(opts.chain)}` : "";
    return this.get<AssetReport>(`/v1/scan/${encodeURIComponent(address.trim())}${q}`);
  }

  async health(): Promise<{ ok: boolean; chains: ChainKey[] }> {
    return this.get("/v1/health");
  }

  private async get<T>(path: string): Promise<T> {
    const res = await this.f(`${this.base}${path}`, {
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
    });
    const json = (await res.json().catch(() => null)) as {
      error?: { code: string; message: string };
    } | null;
    if (!res.ok) {
      throw new CascopeApiError(
        res.status,
        json?.error?.code ?? "http_error",
        json?.error?.message ?? `HTTP ${res.status}`,
      );
    }
    return json as T;
  }
}
