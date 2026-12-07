import type { GoCardlessConfig } from "./config.js";
import type { Logger } from "./log.js";
import type { ResponseCache } from "./responseCache.js";
import type { TokenStore } from "./tokenStore.js";

/**
 * Bundle of dependencies passed to every core function. Each deployment
 * constructs one per request.
 *
 * `tokenStore` caches the GoCardless partner token (re-mintable from config).
 * `cache` holds rate-limit-protected data responses (balances/details).
 * There is intentionally NO connection store in v1: we read the requisitions
 * already consented under the key live from the API (e.g. those Actual created).
 */
export interface GoCardlessContext {
  config: GoCardlessConfig;
  tokenStore: TokenStore;
  cache: ResponseCache;
  logger: Logger;
}
