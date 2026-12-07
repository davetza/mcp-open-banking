import type { CacheEntry, ResponseCache } from "../../../src/core/responseCache.js";

interface KvEntry {
  fetched_at: string;
  payload: unknown;
}

/**
 * KV-backed response cache. Entries are stored with a hard KV `expirationTtl`
 * (longer than the logical freshness window) so a stale entry survives long
 * enough to be served as a labelled fallback when the bank's daily quota is
 * exhausted. Logical freshness is judged by the caller from `fetchedAt`.
 *
 * Keys are namespaced with a `cache:` prefix to keep them distinct.
 */
export class KVResponseCache implements ResponseCache {
  constructor(private readonly kv: KVNamespace) {}

  private k(key: string): string {
    return `cache:${key}`;
  }

  async get<T>(key: string): Promise<CacheEntry<T> | null> {
    const raw = await this.kv.get(this.k(key));
    if (!raw) return null;
    try {
      const e = JSON.parse(raw) as KvEntry;
      if (typeof e.fetched_at !== "string") return null;
      return { fetchedAt: new Date(e.fetched_at), payload: e.payload as T };
    } catch {
      return null;
    }
  }

  async put<T>(key: string, payload: T, ttlSeconds: number): Promise<void> {
    const entry: KvEntry = { fetched_at: new Date().toISOString(), payload };
    // KV enforces a 60s minimum expirationTtl.
    await this.kv.put(this.k(key), JSON.stringify(entry), {
      expirationTtl: Math.max(60, ttlSeconds),
    });
  }

  describe(): string {
    return "Cloudflare KV (DATA_CACHE, prefix=cache:)";
  }
}
