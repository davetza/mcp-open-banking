# mcp-open-banking

> I built this for myself and I run it every day. The code is here as a reference. Hostnames, IDs and email addresses are placeholders, so set your own before you deploy.

Read-only MCP server wrapping the [GoCardless Bank Account Data](https://bankaccountdata.gocardless.com/) (formerly Nordigen) REST API. Built to give Claude (Cowork + Claude Code) read access to the owner's UK bank and credit card balances -- and, for credit cards, the monthly statement amount due -- over accounts already consented under a grandfathered partner key.

**v1.2** -- Cloudflare Worker deployment is an **OAuth 2.1 protected MCP server** per the [MCP authorization spec](https://modelcontextprotocol.io/specification/draft/basic/authorization). The OAuth outer shell is cloned verbatim from [`snaptrade-mcp`](https://github.com/davetza/mcp-snaptrade) (and transitively from [`freeagent-mcp`](https://github.com/davetza/mcp-freeagent)) -- the security posture (PKCE-S256, DCR + rate limit, admin-gated `/authorize`, HSTS preload, `workers_dev=false`) is inherited unchanged. The upstream token lifecycle (two-step `token/new` -> `token/refresh`, auto-remint from secrets on failure) is modelled on `freeagent-mcp`. The deltas are noted in the sections below.

> **Grandfathered key.** GoCardless closed free-tier Bank Account Data sign-ups in July 2025. This server reuses the `secret_id`/`secret_key` already configured in self-hosted Actual Budget (stored in Actual's `account.sqlite` `secrets` table). Those values are copied into Worker secrets `GOCARDLESS_SECRET_ID` / `GOCARDLESS_SECRET_KEY` -- see the deployment runbook.

|                               | Cloudflare Worker (sole deployment)                               |
| ----------------------------- | ----------------------------------------------------------------- |
| **Use case**                  | Cowork, Claude Code (remote), claude.ai connectors                |
| **Transport**                 | MCP Streamable HTTP (`POST /mcp`, JSON response mode)             |
| **MCP auth**                  | **OAuth 2.1** (DCR + PKCE-S256 + rotating refresh)               |
| **GoCardless partner token**  | Two-step: `token/new` -> `token/refresh`; auto-remint from secrets |
| **Token storage**             | Cloudflare KV (`GC_KV`, key `gc:token`)                          |
| **Data cache**                | Cloudflare KV (`DATA_CACHE`, prefix `cache:`, 6h freshness)      |
| **OAuth state / clients**     | Cloudflare KV (`OAUTH_KV`, library-managed)                      |
| **Identity gate**             | Pre-shared `ADMIN_SECRET` on `/authorize`                         |
| **Entry**                     | `worker/src/index.ts` via Wrangler                                |

There is no local stdio deployment in v1 -- this server is Worker-only.

## What changed vs. snaptrade-mcp

- **No inner OAuth dance.** GoCardless uses a two-step partner-token model (`/token/new/` + `/token/refresh/`), not a three-legged OAuth flow for end-user consent. Bank linking happened in Actual Budget; this server reads the requisitions Actual created. `freeagentCallback.ts` and `signedState.ts` equivalents do not exist; there is no `/connected` page.
- **Auto-remint replaces rotation race.** The GoCardless refresh token does not rotate. On rejection or expiry, `ensureFreshAccessToken()` mints a completely fresh bundle from the static secrets (always available). No lost-token failure mode; no human action required to recover.
- **Three KV namespaces instead of two.** `OAUTH_KV` (library), `GC_KV` (partner token, single key `gc:token`), and `DATA_CACHE` (balances/details cache). Cache is a separate namespace so a flush never touches token state.
- **Rate-limit cache layer.** GoCardless free tier caps data fetches at approximately 4 per account per day per scope, shared with Actual's bank sync. All data tools are cache-first via `cachedGet()`. On a 429 with a cached entry the server falls back to the stale entry clearly labelled `stale: true`, `rate_limited: true`, instead of hard-failing.
- **No `snaptrade_setup` equivalent.** Consent is managed in Actual; there is no tool to initiate a bank link.

## Architecture

```
                          /-- /.well-known/oauth-authorization-server  (RFC 8414, library)
                          |-- /.well-known/oauth-protected-resource    (RFC 9728, library)
                          |-- /oauth/register   (RFC 7591 DCR, library)
                          |-- /oauth/token      (token issuance + rotation, library)
Client (Cowork etc.) -->  |-- /authorize        (consent UI, admin-gated -- app code)
                          \-- /mcp              (apiHandler -- only entered with valid token)
                                                |
                                                v
                              GoCardlessContext (built per request)
                              config: {secretId, secretKey} from Wrangler secrets
                              tokenStore: KVTokenStore (GC_KV, key gc:token)
                              cache:     KVResponseCache (DATA_CACHE, prefix cache:)
                                                |
                                                v
                              ensureFreshAccessToken() -- serialized via in-isolate mutex
                               1. No stored bundle, or refresh expired
                                   -> POST /api/v2/token/new/ {secret_id, secret_key}
                               2. Access token fresh (>1 min buffer)
                                   -> return cached access token (no network call)
                               3. Access token stale, refresh valid
                                   -> POST /api/v2/token/refresh/ {refresh}
                               4. Refresh rejected
                                   -> fall back to step 1 (re-mint from secrets)
                                                |
                                                v
                              cachedGet() -- for rate-limited data scopes
                               cache hit  (< 6h old) -> return cached entry
                               cache miss / force_refresh -> apiGet() -> re-cache
                               429 + cache hit -> serve stale entry (rate_limited:true)
                               429 + no cache  -> raise GoCardlessRateLimitError
                                                |
                                                v
                              bankaccountdata.gocardless.com/api/v2/
```

Built on [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider) v0.7.0 (pinned exact). The library owns the OAuth machinery; the app owns the admin-gated consent screen and the GoCardless token + cache client.

### Security posture (v0.1)

- **OAuth 2.1 + PKCE-S256 required** -- `allowPlainPKCE: false`.
- **Refresh tokens auto-rotate** via the library's two-token sliding window. Stolen access tokens expire in 1h.
- **`/authorize` admin gate** -- `?admin=<ADMIN_SECRET>` constant-time-compared. Without the secret the consent flow renders an instruction page and never calls `completeAuthorization()`. Missing and wrong are indistinguishable.
- **Top-level response headers on every endpoint** -- `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- **No static bearer auth path; no `workers.dev` back-door.** `workers_dev = false` in `wrangler.toml`.
- **`GOCARDLESS_SECRET_KEY` is the master credential (P0).** Leak = read access to every bank account linked under this partner account, including the accounts Actual Budget uses. Stored only as a Wrangler secret; never logged, never included in error messages.
- **Path traversal contained** -- `gocardless_api_get` rejects `..` segments and percent-encoded `%2e%2e` via Zod. `executeOnce()` resolves the URL against the GoCardless origin and verifies it stays on `bankaccountdata.gocardless.com` and under `/api/v2/` before fetching.
- **Read-only by construction** -- only GET tools are registered; `gocardless_api_get` is GET-only.
- **Single-tenant** -- every issued OAuth client binds to the same GoCardless key and the same Actual-managed requisitions.
- **DCR is unauthenticated by spec (RFC 7591).** Registration grants no access; only `/authorize` completion does, and that requires the admin secret. KV bloat is mitigated by the in-Worker `DCR_RATELIMIT` binding (10 req/60s/IP) and the shared Cloudflare WAF rate-limit rule -- see deployment runbook.

## Project layout

```
gocardless-mcp/
+-- src/
|   +-- core/                         # Transport-agnostic; the only deployment is the Worker.
|       +-- client.ts                 #   apiGet, cachedGet, ensureFreshAccessToken, peekTokenStatus
|       +-- config.ts                 #   GoCardlessConfig, API base/origin/prefix constants, TTL constants
|       +-- context.ts                #   GoCardlessContext bundle (config + tokenStore + cache + logger)
|       +-- gocardlessAuth.ts         #   mintNewTokens (token/new) + refreshAccessToken (token/refresh)
|       +-- log.ts                    #   Logger interface
|       +-- requisitions.ts           #   listRequisitions, getAgreement, getAccountMeta, consentExpiry
|       +-- responseCache.ts          #   ResponseCache interface + CacheEntry
|       +-- schemas.ts                #   Zod schemas for 7 tool inputs (NoArgs, GetBalances, GetStatementAmount, ListTransactions, CardBills, ApiGet)
|       +-- tokenStore.ts             #   StoredTokens + TokenStore interface
|       +-- toolRegistry.ts           #   buildToolRegistry, describeTools, invokeToolAsMcpResult
|       +-- dates.ts                  #   isoDate helper (UTC ISO string)
|       +-- tools/
|       |   +-- accounts.ts           #     gocardless_list_accounts handler
|       |   +-- balances.ts           #     gocardless_get_balances handler + balance-type semantics
|       |   +-- cardBills.ts          #     gocardless_card_bills -- card DD reader + groupCardPayments
|       |   +-- generic.ts            #     gocardless_api_get escape hatch
|       |   +-- status.ts             #     gocardless_status health report
|       |   +-- statementAmount.ts    #     gocardless_get_statement_amount + deriveStatementAmount
|       |   +-- transactions.ts       #     gocardless_list_transactions + fetchTransactions helper
|       +-- __tests__/
|           +-- cache.test.ts         #     cachedGet: live miss, cache-first, stale-on-429, force_refresh
|           +-- statementAmount.test.ts #   deriveStatementAmount: closingBooked, sign convention, unavailable
|           +-- tokenLifecycle.test.ts  #   ensureFreshAccessToken: 5 paths (mint, fresh, refresh, rejection, expired)
+-- worker/                           # Cloudflare Worker -- OAuth-protected MCP
    +-- wrangler.toml
    +-- tsconfig.json
    +-- src/
        +-- index.ts                  #   Composition root: OAuthProvider + DCR rate limit + hardening headers
        +-- env.ts                    #   Env type (KV bindings + secrets + DCR_RATELIMIT)
        +-- buildContext.ts           #   Per-request GoCardlessContext factory
        +-- html.ts                   #   Generic HTML response helpers
        +-- log.ts                    #   console.log logger
        +-- upstream/
        |   +-- tokenStore.ts         #     KVTokenStore (GC_KV, key gc:token)
        |   +-- responseCache.ts      #     KVResponseCache (DATA_CACHE, prefix cache:)
        +-- oauth/
        |   +-- authorize.ts          #     defaultHandler: routes /authorize + /
        |   +-- adminGate.ts          #     constant-time admin-secret check + URL redaction
        |   +-- consent.ts            #     HTML pages: admin-required + consent
        +-- mcp/
            +-- handler.ts            #     apiHandler: MCP transport + tool dispatch
```

## Tool surface

| Tool | What it does |
|---|---|
| `gocardless_status` | Health report. Shows the partner token status (auto-managed) and, per linked bank, the consent status, expiry date, and days remaining. Flags consents that need re-linking (EX/SU/RJ -- done in Actual Budget) or that expire within 14 days. Start here if other tools report consent problems. |
| `gocardless_list_accounts` | Lists every bank/card account already consented under the key (the ones Actual linked), grouped by bank, with account type (credit\_card/current/savings), currency, masked IBAN, and per-bank consent expiry. Use the returned `account_id` values with the other tools. |
| `gocardless_get_balances` | Returns all balance types for one account, each labelled with its Berlin Group meaning. For credit cards, `closingBooked` is the statement balance / amount due. Cache-first (6h freshness); pass `force_refresh: true` to fetch live (costs one rate-limit unit). |
| `gocardless_get_statement_amount` | For a credit card: the monthly statement amount due (= your payment, since you pay in full). Prefers the bank's `closingBooked` balance; when the bank omits it (most UK cards do), pass `statement_day` (the day of the month the statement closes) and it reconstructs the amount from the statement cycle's transactions (`balance now − transactions booked after the close`). `statement_day` is remembered per card. `method` reports `closingBooked` / `computed_from_transactions` / `unavailable`. Cache-first; `force_refresh: true` fetches live. |
| `gocardless_list_transactions` | Booked + pending transactions for an account over a date range (`date_from`/`date_to` YYYY-MM-DD; defaults to last 90 days), each tagged `booked`/`pending`. Cache-first (rate-limited, ~4/account/day shared with Actual); soft-capped at 500 rows with a `truncated` flag. |
| `gocardless_card_bills` | **The reliable way to get exact credit-card bills.** Reads credit-card Direct Debit payments off a current account -- each outgoing DD equals the exact statement balance that was collected. Sidesteps two UK Open Banking gaps: (1) UK cards don't expose a statement balance via the API, and (2) statement dates fluctuate (e.g. Barclaycard closes on approximately the 2nd Tuesday ±1 day), making the cycle-reconstruction in `gocardless_get_statement_amount` only approximate. Validated against a real statement PDF (a 14 Apr DD of £1,213.27 matched the cardholder's statement exactly). Parameters: `account_id` (optional -- omit to scan all current accounts), `months` (1--24, default 6), `force_refresh`. Output: one `CardGroup` per payee, amounts positive, newest payment first; `possibly_multiple_cards: true` when 2+ DDs land in a single month under the same payee (e.g. two Barclaycards both labelled "B/CARD REWARDS"). Per-account `stale`/`rate_limited` flags when the cache layer falls back. **Caveat**: amounts are bills already collected (last closed statement), not an upcoming not-yet-collected bill. |
| `gocardless_api_get` | Escape hatch: GET any `/api/v2/*` path. Bearer token injected automatically. Read-only. Hitting account-data paths directly spends the ~4/account/day rate budget -- prefer the typed tools. |

## Build status

Run before deploying:

```bash
npm install                # one-time
npm run build              # root TypeScript -> dist/
npm run worker:typecheck   # Worker TypeScript (--noEmit)
npm test                   # 12 tests: cache, statementAmount, tokenLifecycle
```

All four must pass clean (verified 2026-05-22 -- **12 tests green**; both `tsc` invocations exit 0).

## Wiring into Cowork / claude.ai

In Cowork team settings (or claude.ai -> Settings -> Connectors -> Add custom integration):

- **URL**: `https://gocardless-mcp.example.com/mcp`
- **Auth**: leave OAuth Client ID / Secret blank -- the connector performs Dynamic Client Registration automatically.

On first connect:

1. The client discovers `/.well-known/oauth-authorization-server`.
2. Registers itself via `/oauth/register` (RFC 7591). New `client_id` is recorded in `OAUTH_KV`.
3. Redirects your browser to `/authorize?response_type=code&client_id=...&code_challenge=...&...`.
4. **Your browser lands on the "admin secret required" page.** Manually append `&admin=<ADMIN_SECRET>` to the URL bar and reload (or use the form field on the page).
5. You'll see the consent screen showing the requesting client. Click **Approve**.
6. The Worker calls `completeAuthorization()`, redirects back to the client with an auth code.
7. The client exchanges the code at `/oauth/token` for an access token + refresh token.
8. Client now calls `/mcp` with `Authorization: Bearer <issued_token>`. Library validates and routes to `mcp/handler.ts`.

### Wiring into Claude Code

```bash
claude mcp add --transport http gocardless https://gocardless-mcp.example.com/mcp
```

Claude Code detects the 401 and initiates the OAuth dance on first use. Append `&admin=<ADMIN_SECRET>` to the `/authorize` URL when your browser lands on it.

### Retrieving the admin secret

```bash
cat ~/.cloudflare/gocardless-mcp-admin.txt
```

## Deployment runbook (Worker)

### First-time setup

Create the on-disk env file (chmod 600; never commit):

```
~/.cloudflare/gocardless-mcp.env
---
GOCARDLESS_SECRET_ID=<copied from Actual Budget account.sqlite secrets table>
GOCARDLESS_SECRET_KEY=<copied from Actual Budget account.sqlite secrets table>
```

```bash
cd worker

# Authenticate wrangler (uses ~/.cloudflare/config.json -- same as freeagent/snaptrade).
export CLOUDFLARE_API_TOKEN=$(jq -r '.api_token' ~/.cloudflare/config.json)
export CLOUDFLARE_ACCOUNT_ID=$(jq -r '.account_id' ~/.cloudflare/config.json)

# Create the three KV namespaces. Copy each printed id over the
# REPLACE_AFTER_KV_CREATE_* placeholder in wrangler.toml.
npx wrangler kv namespace create OAUTH_KV
npx wrangler kv namespace create GC_KV
npx wrangler kv namespace create DATA_CACHE

# Set secrets.
set -a; source ~/.cloudflare/gocardless-mcp.env; set +a
printf '%s' "$GOCARDLESS_SECRET_ID"  | npx wrangler secret put GOCARDLESS_SECRET_ID
printf '%s' "$GOCARDLESS_SECRET_KEY" | npx wrangler secret put GOCARDLESS_SECRET_KEY

# Admin secret -- create with umask 077 so it never exists 0644 even briefly.
( umask 077; openssl rand -hex 32 > ~/.cloudflare/gocardless-mcp-admin.txt )
cat ~/.cloudflare/gocardless-mcp-admin.txt | tr -d '\n' | npx wrangler secret put ADMIN_SECRET

# Deploy.
npx wrangler deploy
```

### WAF rate-limit rule (shared bucket)

The Cloudflare Free tier caps rate-limit rules at 1 per zone. The existing shared rule on `example.com` covers `freeagent-mcp.example.com` and `snaptrade-mcp.example.com`. Broaden its host expression to add `gocardless-mcp.example.com`:

```
http.host in {"freeagent-mcp.example.com" "snaptrade-mcp.example.com" "gocardless-mcp.example.com"}
```

This makes `gocardless-mcp` the third host sharing the IP-keyed rate-limit bucket. An in-Worker `DCR_RATELIMIT` binding (10 req/60s/IP, namespace `9102`) additionally gates `/oauth/register` at the Worker before the WAF.

### Regular updates

```bash
cd worker && npx wrangler deploy
```

### Rotating ADMIN_SECRET

```bash
( umask 077; openssl rand -hex 32 > ~/.cloudflare/gocardless-mcp-admin.txt )
cat ~/.cloudflare/gocardless-mcp-admin.txt | tr -d '\n' | npx wrangler secret put ADMIN_SECRET
# No deploy required -- secrets are read at request time.
```

Existing issued OAuth tokens remain valid; only the ability to attach new OAuth clients changes.

### Rotating GOCARDLESS_SECRET_KEY

The GoCardless key is shared with Actual Budget. Rotation requires updating Actual's configuration too -- coordinate both changes before deploying either.

```bash
# Update the on-disk backup first.
( umask 077; nano ~/.cloudflare/gocardless-mcp.env )
# Then push the new value to the Worker.
printf '%s' "$GOCARDLESS_NEW_SECRET_KEY" | npx wrangler secret put GOCARDLESS_SECRET_KEY
```

The old partner token in `GC_KV` will be rejected on first use. The Worker mints a new bundle automatically -- no further action needed.

### Revoking ALL issued OAuth clients (panic button)

```bash
npx wrangler kv key list --namespace-id=<OAUTH_KV_ID> | \
  jq -r '.[].name' | \
  xargs -I {} npx wrangler kv key delete --namespace-id=<OAUTH_KV_ID> "{}"
```

All clients will need to re-DCR + re-approve through the admin gate. The GoCardless partner token in `GC_KV` and the data cache in `DATA_CACHE` are NOT touched.

### What breaks when X is wiped

| Wiped | Symptom | Recovery |
|---|---|---|
| `OAUTH_KV` (library state) | All issued MCP tokens return 401; all registered clients gone. Cowork / Claude Code retry with auto-DCR on next call. | Operator re-approves through the admin gate on first reconnect. GoCardless token and cache untouched. |
| `GC_KV` (partner token `gc:token`) | Worker has issued OAuth tokens but every tool call triggers a fresh mint from secrets on the next request. | Automatic -- no manual intervention required. |
| `DATA_CACHE` (response cache) | All balance/statement calls go live on the next request. Rate-limit budget is spent immediately if several accounts are queried at once. | No manual intervention, but avoid querying all accounts simultaneously after a cold flush. |
| All three KVs | All clients 401 + cold cache + cold token. | Auto-recovers on first authorized request (mints token, rebuilds cache on first live fetch). |

## Known risks tracked

- **`GOCARDLESS_SECRET_KEY` is P0 and is shared with Actual Budget.** Stored as a Wrangler secret only. Leak = read access to every bank linked under this partner account. Rotate by updating Actual's config AND the Wrangler secret simultaneously. Never log or echo it.
- **Grandfathered key is a single point of failure.** If GoCardless ever sunsets the free Bank Account Data product, the migration path is Enable Banking -- only the `gocardlessAuth.ts` / `client.ts` adapter layer changes; the OAuth shell, tools, and cache are unaffected.
- **Rate budget is shared with Actual Budget's sync.** GoCardless free tier: approximately 4 successful data fetches per account per day per scope. A burst of `force_refresh` calls across multiple accounts can exhaust the day's budget and block Actual's next sync run. Prefer the cache-first default; use `force_refresh: true` sparingly.
- **Re-consent (PSD2 ~90 days) is managed in Actual, not here.** There is no bank-linking flow in v1. When a bank's consent expires or is suspended, re-linking must be done in Actual Budget. `gocardless_status` surfaces expiring consents 14 days in advance.
- **DCR is unauthenticated by spec (RFC 7591).** Registration grants no access; only `/authorize` completion does, and that requires the admin secret. Risk is KV bloat. Mitigated by `DCR_RATELIMIT` + the shared WAF rule.

## Known limitations

- **UK cards do not expose `closingBooked`.** Live probing confirmed UK issuers (Barclaycard, etc.) return `interimBooked`/`interimAvailable`, not the `closingBooked` statement balance. `gocardless_get_statement_amount` falls back to cycle reconstruction (`statement balance = current balance − transactions booked after the statement close`), which requires a `statement_day` per card and is only approximate because statement dates fluctuate (e.g. Barclaycard closes on approximately the 2nd Tuesday ±1 day). For exact bill amounts, use `gocardless_card_bills` instead -- it reads the Direct Debit payment off your current account, which is the exact statement balance collected and requires no date arithmetic.
- **PDF statements not available.** GoCardless Bank Account Data exposes balance figures and transaction lists only -- not PDF statement downloads.
- **No bank-linking flow in v1.** Consent management (PSD2 re-consent, adding new banks) is entirely delegated to Actual Budget. Adding a new bank account requires linking it in Actual first, then the account appears automatically in `gocardless_list_accounts`.
- **WAF rate-limit rule is shared with `freeagent-mcp` and `snaptrade-mcp`.** Cloudflare Free tier caps rate-limit rules at 1 per zone; the three servers share the bucket (keyed by IP + colo). Upgrading to Cloudflare Pro would allow per-server buckets.
- **Estimated current total requires same-currency balances.** `gocardless_get_statement_amount` computes `estimated_current_total` (closingBooked + nonInvoiced) only when both figures are the same currency. Mixed-currency cards return `null` for that field.

## Sources

- ADR-033 -- OAuth 2.1 Worker security posture (inherited from freeagent-mcp)
- [GoCardless Bank Account Data API docs](https://developer.gocardless.com/bank-account-data/overview)
- [GoCardless token lifecycle](https://developer.gocardless.com/bank-account-data/token-handling)
- [GoCardless requisition statuses](https://developer.gocardless.com/bank-account-data/statuses)
- [Berlin Group balance types](https://developer.gocardless.com/bank-account-data/balance-types)
- [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider) v0.7.0 -- OAuth 2.1 provider
- [MCP authorization spec](https://modelcontextprotocol.io/specification/draft/basic/authorization)
- Sibling MCPs: [`../freeagent-mcp/`](https://github.com/davetza/mcp-freeagent) (proven Worker pattern), [`../snaptrade-mcp/`](https://github.com/davetza/mcp-snaptrade) (OAuth shell cloned from here)
