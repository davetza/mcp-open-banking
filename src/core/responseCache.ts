/**
 * Response cache for the rate-limited GoCardless data scopes.
 *
 * GoCardless free tier caps balances/transactions/details at ~4 successful
 * requests per account per day per scope, and that budget is SHARED with any
 * other consumer of the same key (notably Actual Budget's bank sync). Without
 * caching, a single Claude session can exhaust the day's budget. So data tools
 * read cache-first and only spend budget on an explicit `force_refresh` or a
 * cold/stale key.
 *
 * Staleness is always surfaced to the model (never silently served): every
 * cached-capable tool reports `cached`, `fetched_at`, and `cache_age_seconds`.
 */
export interface CacheEntry<T> {
  fetchedAt: Date;
  payload: T;
}

export interface ResponseCache {
  get<T>(key: string): Promise<CacheEntry<T> | null>;
  put<T>(key: string, payload: T, ttlSeconds: number): Promise<void>;
  describe(): string;
}
