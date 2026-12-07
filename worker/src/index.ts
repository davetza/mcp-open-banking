import { OAuthProvider } from "@cloudflare/workers-oauth-provider";

import type { Env } from "./env.js";
import defaultHandler from "./oauth/authorize.js";
import mcpHandler from "./mcp/handler.js";
import { consoleLogger } from "./log.js";

/**
 * Composition root for the OAuth 2.1 protected GoCardless bank-data MCP server.
 *
 * Security posture inherited verbatim from snaptrade/freeagent (ADR-033):
 *   - allowPlainPKCE: false  -> S256 PKCE required
 *   - accessTokenTTL: 3600   -> 1 hour MCP access tokens
 *   - refresh tokens auto-rotate via the library's sliding window
 *   - /authorize is admin-gated; DCR is rate-limited; no workers.dev back door
 *
 * Read-only, single-tenant. Scope: gocardless.read. No inner OAuth callback.
 */
const provider = new OAuthProvider({
  apiRoute: "/mcp",
  apiHandler: mcpHandler,
  defaultHandler: { fetch: (req, env, ctx) => defaultHandler.fetch(req, env, ctx) },

  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",

  scopesSupported: ["gocardless.read"],
  allowImplicitFlow: false,
  allowPlainPKCE: false,
  disallowPublicClientRegistration: false,

  accessTokenTTL: 3600,
  refreshTokenTTL: 365 * 24 * 3600, // 365d (was 30d) — match freeagent/hmrc; avoid lapse from disuse
  clientRegistrationTTL: 90 * 24 * 3600,
});

/**
 * Top-level fetch — wraps OAuthProvider to rate-limit POST /oauth/register
 * (DCR is unauthenticated by spec) and to add hardening headers on every
 * response.
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/oauth/register") {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
      try {
        const { success } = await env.DCR_RATELIMIT.limit({ key: ip });
        if (!success) {
          consoleLogger.warn(`/oauth/register rate-limited for ip=${ip}`);
          return new Response(
            JSON.stringify({
              error: "rate_limit_exceeded",
              error_description: "Too many registration requests. Wait 60s.",
            }),
            { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60" } },
          );
        }
      } catch (err) {
        consoleLogger.error(
          `DCR_RATELIMIT error (failing open): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const response = await provider.fetch(request, env, ctx);

    const headers = new Headers(response.headers);
    headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
    headers.set("X-Content-Type-Options", "nosniff");
    if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
