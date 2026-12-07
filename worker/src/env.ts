/**
 * Bindings on the Worker's `env`. Non-public values are Wrangler secrets (set
 * via `wrangler secret put`); WORKER_PUBLIC_HOST is a [vars] entry.
 */
export interface Env {
  /**
   * KV REQUIRED by @cloudflare/workers-oauth-provider (issued tokens, clients,
   * PKCE state). The library expects exactly this binding name.
   */
  OAUTH_KV: KVNamespace;

  /** KV holding the GoCardless partner token bundle (key `gc:token`). */
  GC_KV: KVNamespace;

  /** KV holding the rate-limit response cache (balances/details/institutions). */
  DATA_CACHE: KVNamespace;

  /** Wrangler secret. GoCardless partner secret id. */
  GOCARDLESS_SECRET_ID: string;

  /**
   * Wrangler secret. GoCardless master secret key. Leak = read access to every
   * bank linked under this partner account. P0 — never log, never echo.
   */
  GOCARDLESS_SECRET_KEY: string;

  /** Wrangler secret. Pre-shared admin secret gating /authorize completion. */
  ADMIN_SECRET: string;

  /** Public origin of this worker, e.g. "gocardless-mcp.example.com". */
  WORKER_PUBLIC_HOST: string;

  /** Rate-limit binding gating POST /oauth/register against DCR flood. */
  DCR_RATELIMIT: { limit: (opts: { key: string }) => Promise<{ success: boolean }> };
}
