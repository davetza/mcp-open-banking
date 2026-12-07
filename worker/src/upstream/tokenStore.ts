import type { StoredTokens, TokenStore } from "../../../src/core/tokenStore.js";

/** JSON shape persisted in KV under a single key. */
interface KvPayload {
  access_token: string;
  access_expires_at: string;
  refresh_token: string;
  refresh_expires_at: string;
}

const KEY = "gc:token";

export class KVTokenStore implements TokenStore {
  constructor(private readonly kv: KVNamespace) {}

  async saveTokens(t: StoredTokens): Promise<void> {
    const payload: KvPayload = {
      access_token: t.accessToken,
      access_expires_at: t.accessExpiresAt.toISOString(),
      refresh_token: t.refreshToken,
      refresh_expires_at: t.refreshExpiresAt.toISOString(),
    };
    await this.kv.put(KEY, JSON.stringify(payload));
  }

  async loadTokens(): Promise<StoredTokens | null> {
    const raw = await this.kv.get(KEY);
    if (!raw) return null;
    try {
      const p = JSON.parse(raw) as Partial<KvPayload>;
      if (
        typeof p.access_token !== "string" ||
        typeof p.access_expires_at !== "string" ||
        typeof p.refresh_token !== "string" ||
        typeof p.refresh_expires_at !== "string"
      ) {
        return null;
      }
      return {
        accessToken: p.access_token,
        accessExpiresAt: new Date(p.access_expires_at),
        refreshToken: p.refresh_token,
        refreshExpiresAt: new Date(p.refresh_expires_at),
      };
    } catch {
      return null;
    }
  }

  async clear(): Promise<void> {
    await this.kv.delete(KEY);
  }

  describe(): string {
    return "Cloudflare KV (key=gc:token)";
  }
}
