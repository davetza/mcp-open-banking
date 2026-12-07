/**
 * GoCardless Bank Account Data (formerly Nordigen) API base + constants.
 *
 * Both deployments construct a `GoCardlessConfig` from secrets and pass it into
 * the core client. `secretKey` is the master credential — leak = read access to
 * every bank linked under this partner account. Never log it, never include it
 * in error messages.
 */
export interface GoCardlessConfig {
  /** Partner secret id (UUID-ish). Identifies the GoCardless account. */
  secretId: string;
  /** Master secret key. Highly sensitive (P0). */
  secretKey: string;
}

export const GC_API_BASE = "https://bankaccountdata.gocardless.com/api/v2";

/** Public API host — used to validate `gocardless_api_get` stays on-origin. */
export const GC_API_ORIGIN = "https://bankaccountdata.gocardless.com";

/** Required prefix for any path accepted by `gocardless_api_get`. */
export const GC_API_PATH_PREFIX = "/api/v2/";

/**
 * Default cache TTL for the rate-limited data scopes (balances/transactions).
 * GoCardless free tier allows ~4 successful fetches per account per day per
 * scope, SHARED with whatever else uses this key (e.g. Actual Budget's sync).
 * 6h => at most 4 evenly-spaced live refreshes/day from this server.
 */
export const DATA_CACHE_TTL_SECONDS = 6 * 60 * 60;

/**
 * Cache TTL for account details (product/type/owner). These almost never
 * change, so cache hard to avoid spending the rate-limit budget on metadata.
 */
export const DETAILS_CACHE_TTL_SECONDS = 24 * 60 * 60;

/**
 * Hard storage lifetime for cache entries in KV. Deliberately LONGER than the
 * logical freshness windows above: an entry stays in KV for this long so that
 * when the bank's daily quota is exhausted (HTTP 429) we can still serve the
 * last-known value, clearly flagged `stale`/`rate_limited`, instead of hard
 * failing. Logical freshness is judged from each entry's `fetchedAt`, not from
 * KV expiry.
 */
export const HARD_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
