import {
  GC_API_BASE,
  GC_API_ORIGIN,
  GC_API_PATH_PREFIX,
  HARD_CACHE_TTL_SECONDS,
} from "./config.js";
import type { GoCardlessContext } from "./context.js";
import {
  mintNewTokens,
  refreshAccessToken,
  RefreshTokenRejectedError,
} from "./gocardlessAuth.js";
import type { StoredTokens } from "./tokenStore.js";

const USER_AGENT = "gocardless-mcp/0.1.0";
const REFRESH_BUFFER_MS = 60 * 1000;

// ============================================================
// Typed errors
// ============================================================

/** secret_id/secret_key are missing or were rejected — server misconfiguration. */
export class GoCardlessAuthError extends Error {
  readonly name = "GoCardlessAuthError" as const;
}

/**
 * The bank consent (requisition / end-user agreement) for this account has
 * expired or been suspended. Re-linking happens in Actual Budget (the owner of
 * the requisition under this shared key), NOT in this MCP — v1 has no link flow.
 */
export class GoCardlessConsentExpiredError extends Error {
  readonly name = "GoCardlessConsentExpiredError" as const;
  constructor(
    public readonly accountId: string | null,
    message?: string,
  ) {
    super(
      message ??
        `Bank consent for this account has expired or been suspended${
          accountId ? ` (account ${accountId})` : ""
        }. Re-link the bank in Actual Budget to refresh consent, then retry.`,
    );
  }
}

export class GoCardlessRateLimitError extends Error {
  readonly name = "GoCardlessRateLimitError" as const;
  constructor(
    public readonly retryAfterSeconds: number | null,
    message: string,
  ) {
    super(message);
  }
}

export class GoCardlessBadRequestError extends Error {
  readonly name = "GoCardlessBadRequestError" as const;
  constructor(
    public readonly status: number,
    public readonly bodyPreview: string,
    message: string,
  ) {
    super(message);
  }
}

export class GoCardlessUpstreamError extends Error {
  readonly name = "GoCardlessUpstreamError" as const;
  constructor(
    public readonly status: number,
    public readonly bodyPreview: string,
    message: string,
  ) {
    super(message);
  }
}

// ============================================================
// Token lifecycle (freeagent-shaped, simplified: auto-remint from secrets)
// ============================================================

// Module-global mutex: serializes load-decide-refresh-save across concurrent
// callers in the same isolate, so we don't double-refresh/double-mint.
let authMutex: Promise<unknown> = Promise.resolve(null);

function withAuthLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = authMutex.then(() => fn());
  authMutex = next.catch(() => null);
  return next;
}

/**
 * Return a valid access token, refreshing or re-minting as needed.
 *
 * Unlike FreeAgent, every failure path resolves WITHOUT human action: the
 * static secret_id/secret_key can always mint a fresh bundle. Order:
 *   1. No cached bundle, or refresh token expired -> mint new from secrets.
 *   2. Access token still fresh (> buffer) -> use it.
 *   3. Access token stale but refresh valid -> refresh; on rejection, mint new.
 */
export async function ensureFreshAccessToken(ctx: GoCardlessContext): Promise<string> {
  return withAuthLock(async () => {
    const now = Date.now();
    const current = await ctx.tokenStore.loadTokens();

    if (!current || current.refreshExpiresAt.getTime() <= now + REFRESH_BUFFER_MS) {
      const minted = await mintNewTokens(ctx.config);
      await ctx.tokenStore.saveTokens(minted);
      ctx.logger.info("Minted a fresh GoCardless token bundle from secrets.");
      return minted.accessToken;
    }

    if (current.accessExpiresAt.getTime() > now + REFRESH_BUFFER_MS) {
      return current.accessToken;
    }

    try {
      const refreshed = await refreshAccessToken(ctx.config, current);
      await ctx.tokenStore.saveTokens(refreshed);
      ctx.logger.info("Refreshed GoCardless access token.");
      return refreshed.accessToken;
    } catch (err) {
      if (err instanceof RefreshTokenRejectedError) {
        const minted = await mintNewTokens(ctx.config);
        await ctx.tokenStore.saveTokens(minted);
        ctx.logger.info("Refresh rejected; re-minted token bundle from secrets.");
        return minted.accessToken;
      }
      throw err;
    }
  });
}

/** Force a fresh mint from secrets (used after an unexpected 401). */
async function forceMint(ctx: GoCardlessContext): Promise<string> {
  return withAuthLock(async () => {
    const minted = await mintNewTokens(ctx.config);
    await ctx.tokenStore.saveTokens(minted);
    return minted.accessToken;
  });
}

// ============================================================
// Request execution
// ============================================================

interface RawApiResult<T> {
  status: number;
  data?: T;
  bodyText: string;
  headers: Headers;
}

async function executeOnce<T>(path: string, token: string): Promise<RawApiResult<T>> {
  if (!path.startsWith("/")) {
    throw new Error(`Path must start with '/'; got: ${path}`);
  }
  // Defense-in-depth: resolve against the API base and verify the URL stays on
  // the GoCardless origin and under /api/v2/. Zod rejects `..` at the model
  // boundary; this is the second line.
  const resolved = new URL(path, `${GC_API_ORIGIN}/`);
  if (resolved.origin !== GC_API_ORIGIN) {
    throw new Error(`Resolved URL escaped GoCardless origin: ${resolved.origin}`);
  }
  if (!resolved.pathname.startsWith(GC_API_PATH_PREFIX)) {
    throw new Error(`Resolved path escaped ${GC_API_PATH_PREFIX} prefix: ${resolved.pathname}`);
  }

  const response = await fetch(resolved.toString(), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
  });

  const declaredLen = response.headers.get("content-length");
  if (declaredLen && Number.parseInt(declaredLen, 10) > 5_000_000) {
    throw new GoCardlessUpstreamError(
      response.status,
      `(content-length ${declaredLen})`,
      `GoCardless response too large (Content-Length ${declaredLen} bytes; cap is 5MB).`,
    );
  }

  const bodyText = await response.text();
  let data: T | undefined;
  if (bodyText.length > 0 && response.headers.get("content-type")?.includes("application/json")) {
    try {
      data = JSON.parse(bodyText) as T;
    } catch {
      /* surface as upstream error below */
    }
  }
  return { status: response.status, data, bodyText, headers: response.headers };
}

const CONSENT_EXPIRED_RE = /expired|reconnect|agreement|consent|suspend/i;

function throwForStatus(
  result: RawApiResult<unknown>,
  contextLabel: string,
  accountId: string | null,
): void {
  if (result.status >= 200 && result.status < 300) return;
  const preview = result.bodyText.slice(0, 300);

  if (result.status === 401 || result.status === 403) {
    // After a token re-mint+retry, a persistent 401/403 whose body talks about
    // an expired agreement/consent is an account-consent problem, not our token.
    if (CONSENT_EXPIRED_RE.test(preview)) {
      throw new GoCardlessConsentExpiredError(accountId, undefined);
    }
    throw new GoCardlessAuthError(
      `GoCardless auth rejected (${result.status}) on ${contextLabel}: ${preview.slice(0, 160)}`,
    );
  }
  if (result.status === 429) {
    const retryAfter = result.headers.get("retry-after");
    const seconds = retryAfter ? Number.parseInt(retryAfter, 10) : null;
    throw new GoCardlessRateLimitError(
      Number.isFinite(seconds as number) ? (seconds as number) : null,
      `GoCardless rate-limit (429) on ${contextLabel}.${
        retryAfter ? ` Retry after ${retryAfter}s.` : " Daily per-account quota likely exhausted."
      }`,
    );
  }
  if (result.status >= 500) {
    throw new GoCardlessUpstreamError(
      result.status,
      preview,
      `GoCardless upstream error ${result.status} on ${contextLabel}.`,
    );
  }
  if (result.status === 400) {
    throw new GoCardlessBadRequestError(
      result.status,
      preview,
      `GoCardless rejected request on ${contextLabel}: ${preview.slice(0, 160)}`,
    );
  }
  throw new GoCardlessUpstreamError(
    result.status,
    preview,
    `GoCardless returned ${result.status} on ${contextLabel}: ${preview.slice(0, 160)}`,
  );
}

/**
 * Authenticated GET against the GoCardless API. Ensures a fresh partner token,
 * retries once after a forced re-mint on an unexpected 401, then classifies
 * errors. `accountId` (when known) is threaded into consent-expiry errors so
 * the model can name the bank to re-link.
 */
export async function apiGet<T>(
  ctx: GoCardlessContext,
  path: string,
  accountId: string | null = null,
): Promise<T> {
  const token = await ensureFreshAccessToken(ctx);
  let result = await executeOnce<T>(path, token);

  if (result.status === 401) {
    ctx.logger.warn(`401 on GET ${path}; re-minting token and retrying once.`);
    const fresh = await forceMint(ctx);
    result = await executeOnce<T>(path, fresh);
  }

  throwForStatus(result, `GET ${path}`, accountId);

  if (result.data === undefined) {
    throw new GoCardlessUpstreamError(
      result.status,
      result.bodyText.slice(0, 300),
      `GoCardless returned non-JSON or empty body on GET ${path} (status ${result.status}).`,
    );
  }
  return result.data;
}

// ============================================================
// Cache-first read (rate-limit survival)
// ============================================================

export interface CachedResult<T> {
  data: T;
  cached: boolean;
  fetched_at: string;
  cache_age_seconds: number;
  stale?: boolean;
  rate_limited?: boolean;
  retry_after_seconds?: number | null;
}

/**
 * Cache-first GET for the rate-limited data scopes. Serves a cached entry while
 * it is within `freshTtlSeconds`; otherwise calls live and re-caches. On a 429
 * (daily quota exhausted) it falls back to the last-known entry, clearly flagged
 * `stale` + `rate_limited`, rather than hard-failing. Always reports freshness.
 */
export async function cachedGet<T>(
  ctx: GoCardlessContext,
  path: string,
  opts: { freshTtlSeconds: number; forceRefresh?: boolean; accountId?: string | null },
): Promise<CachedResult<T>> {
  const { freshTtlSeconds, forceRefresh = false, accountId = null } = opts;
  const existing = await ctx.cache.get<T>(path);
  const now = Date.now();
  const ageSeconds = existing ? Math.round((now - existing.fetchedAt.getTime()) / 1000) : Infinity;

  if (existing && !forceRefresh && ageSeconds <= freshTtlSeconds) {
    return {
      data: existing.payload,
      cached: true,
      fetched_at: existing.fetchedAt.toISOString(),
      cache_age_seconds: ageSeconds,
    };
  }

  try {
    const data = await apiGet<T>(ctx, path, accountId);
    await ctx.cache.put<T>(path, data, HARD_CACHE_TTL_SECONDS);
    return { data, cached: false, fetched_at: new Date().toISOString(), cache_age_seconds: 0 };
  } catch (err) {
    if (err instanceof GoCardlessRateLimitError && existing) {
      ctx.logger.warn(`Rate-limited on ${path}; serving stale cache (age ${ageSeconds}s).`);
      return {
        data: existing.payload,
        cached: true,
        stale: true,
        rate_limited: true,
        retry_after_seconds: err.retryAfterSeconds,
        fetched_at: existing.fetchedAt.toISOString(),
        cache_age_seconds: ageSeconds,
      };
    }
    throw err;
  }
}

/** Read-only token status. Does not refresh/mint; does not throw on missing. */
export async function peekTokenStatus(
  ctx: GoCardlessContext,
): Promise<{ has_token: boolean; access_expires_at: string | null; store: string }> {
  const tokens = await ctx.tokenStore.loadTokens();
  return {
    has_token: !!tokens,
    access_expires_at: tokens ? tokens.accessExpiresAt.toISOString() : null,
    store: ctx.tokenStore.describe(),
  };
}
