import type { GoCardlessContext } from "../context.js";
import type { Logger } from "../log.js";
import type { CacheEntry, ResponseCache } from "../responseCache.js";
import type { StoredTokens, TokenStore } from "../tokenStore.js";

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

export class MemTokenStore implements TokenStore {
  private t: StoredTokens | null = null;
  async saveTokens(x: StoredTokens): Promise<void> {
    this.t = x;
  }
  async loadTokens(): Promise<StoredTokens | null> {
    return this.t;
  }
  async clear(): Promise<void> {
    this.t = null;
  }
  describe(): string {
    return "mem-token";
  }
}

export class MemCache implements ResponseCache {
  private m = new Map<string, { fetchedAt: Date; payload: unknown }>();
  async get<T>(key: string): Promise<CacheEntry<T> | null> {
    const e = this.m.get(key);
    return e ? { fetchedAt: e.fetchedAt, payload: e.payload as T } : null;
  }
  async put<T>(key: string, payload: T, _ttl: number): Promise<void> {
    this.m.set(key, { fetchedAt: new Date(), payload });
  }
  /** Test-only: backdate an entry's fetchedAt to simulate staleness. */
  backdate(key: string, secondsAgo: number): void {
    const e = this.m.get(key);
    if (e) e.fetchedAt = new Date(Date.now() - secondsAgo * 1000);
  }
  describe(): string {
    return "mem-cache";
  }
}

export function makeCtx(): GoCardlessContext & { cache: MemCache; tokenStore: MemTokenStore } {
  return {
    config: { secretId: "sid", secretKey: "skey" },
    tokenStore: new MemTokenStore(),
    cache: new MemCache(),
    logger: silentLogger,
  };
}

export function freshTokens(): StoredTokens {
  return {
    accessToken: "AT",
    accessExpiresAt: new Date(Date.now() + 3600_000),
    refreshToken: "RT",
    refreshExpiresAt: new Date(Date.now() + 30 * 86400_000),
  };
}

type FetchHandler = (url: string, init?: RequestInit) => Promise<Response>;

/** Install a fetch mock; returns a restore function. */
export function mockFetch(handler: FetchHandler): () => void {
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    handler(String(input), init)) as typeof fetch;
  return () => {
    globalThis.fetch = orig;
  };
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}
