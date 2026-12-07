/**
 * GoCardless partner-token persistence.
 *
 * GoCardless uses a two-step token model:
 *   POST /token/new/     {secret_id, secret_key} -> access (24h) + refresh (30d)
 *   POST /token/refresh/ {refresh}               -> access (24h)
 *
 * Unlike FreeAgent, the refresh token does NOT rotate, and we can always
 * re-mint a fresh refresh from the static secret_id/secret_key. So there is no
 * rotation race to lose: if a load misses or a refresh fails, the client just
 * mints anew. This store is purely a cache of the current token bundle.
 *
 * `loadTokens()` returns the full bundle or null. `saveTokens()` overwrites all
 * fields atomically. No cross-process locking — the in-isolate auth mutex in
 * client.ts is the only serialization guarantee.
 */
export interface StoredTokens {
  accessToken: string;
  accessExpiresAt: Date;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface TokenStore {
  saveTokens(t: StoredTokens): Promise<void>;
  loadTokens(): Promise<StoredTokens | null>;
  clear(): Promise<void>;
  /** Identifying name for diagnostics (KV namespace). */
  describe(): string;
}
