import { GC_API_BASE, type GoCardlessConfig } from "./config.js";
import type { StoredTokens } from "./tokenStore.js";

const USER_AGENT = "gocardless-mcp/0.1.0";

/** Thrown when /token/refresh/ rejects the refresh token (expired/invalid). */
export class RefreshTokenRejectedError extends Error {
  readonly name = "RefreshTokenRejectedError" as const;
}

/** Thrown when /token/new/ rejects the secret_id/secret_key pair. */
export class SecretRejectedError extends Error {
  readonly name = "SecretRejectedError" as const;
}

interface NewTokenResponse {
  access: string;
  access_expires: number; // seconds, typically 86400
  refresh: string;
  refresh_expires: number; // seconds, typically 2592000
}

interface RefreshTokenResponse {
  access: string;
  access_expires: number;
}

/**
 * Mint a brand-new token bundle from the static secret_id/secret_key.
 * Always available (the secrets don't rotate), so this is the recovery path
 * whenever the cached refresh token has expired or been lost.
 */
export async function mintNewTokens(config: GoCardlessConfig): Promise<StoredTokens> {
  const response = await fetch(`${GC_API_BASE}/token/new/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({ secret_id: config.secretId, secret_key: config.secretKey }),
  });

  if (!response.ok) {
    const text = await response.text();
    if (response.status === 400 || response.status === 401) {
      throw new SecretRejectedError(
        `GoCardless rejected secret_id/secret_key (${response.status}). Verify GOCARDLESS_SECRET_ID/KEY.`,
      );
    }
    throw new Error(`GoCardless token/new failed (${response.status}): ${text.slice(0, 200)}`);
  }

  const data = (await response.json()) as NewTokenResponse;
  const now = Date.now();
  return {
    accessToken: data.access,
    accessExpiresAt: new Date(now + (data.access_expires ?? 86400) * 1000),
    refreshToken: data.refresh,
    refreshExpiresAt: new Date(now + (data.refresh_expires ?? 2592000) * 1000),
  };
}

/**
 * Refresh the access token using an existing refresh token. The refresh token
 * itself is NOT rotated by GoCardless, so we carry the prior refresh + its
 * expiry through unchanged.
 */
export async function refreshAccessToken(
  config: GoCardlessConfig,
  current: StoredTokens,
): Promise<StoredTokens> {
  const response = await fetch(`${GC_API_BASE}/token/refresh/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({ refresh: current.refreshToken }),
  });

  if (!response.ok) {
    const text = await response.text();
    if (response.status === 400 || response.status === 401) {
      throw new RefreshTokenRejectedError(
        `GoCardless rejected refresh token (${response.status}). Will re-mint from secrets.`,
      );
    }
    throw new Error(`GoCardless token/refresh failed (${response.status}): ${text.slice(0, 200)}`);
  }

  const data = (await response.json()) as RefreshTokenResponse;
  return {
    accessToken: data.access,
    accessExpiresAt: new Date(Date.now() + (data.access_expires ?? 86400) * 1000),
    refreshToken: current.refreshToken,
    refreshExpiresAt: current.refreshExpiresAt,
  };
}
