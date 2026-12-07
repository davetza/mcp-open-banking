import { apiGet } from "../client.js";
import type { GoCardlessContext } from "../context.js";
import type { ApiGetInput } from "../schemas.js";

/**
 * Read-only escape hatch: GET any /api/v2/* GoCardless path. The Zod schema
 * rejects `..` segments; client.ts resolves the path against the GoCardless
 * origin and rejects anything escaping /api/v2/. The Bearer token is injected
 * automatically.
 *
 * NOT cached and NOT rate-limit-aware — calling account data scopes here spends
 * the ~4/account/day budget directly. Prefer the typed tools for balances.
 */
export async function apiGetEscape(ctx: GoCardlessContext, input: ApiGetInput): Promise<unknown> {
  const path = input.path.startsWith("/") ? input.path : `/${input.path}`;
  return apiGet<unknown>(ctx, path);
}
