import { Hono } from "hono";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

import type { Env } from "../env.js";
import { errorPage } from "../html.js";
import { consoleLogger } from "../log.js";

import { adminRequiredPage, consentPage } from "./consent.js";
import { checkAdminSecret, redactAdminParam } from "./adminGate.js";

/**
 * defaultHandler for @cloudflare/workers-oauth-provider.
 *
 *   GET  /authorize  -> consent screen (admin-gated)
 *   POST /authorize  -> completeAuthorization (admin-gated)
 *   GET  /           -> public health check
 *
 * The library owns the well-known metadata, /oauth/token, /oauth/register.
 * Anything matching apiRoute (/mcp) bypasses this handler.
 *
 * v1 has NO inner OAuth dance and NO /connected page: bank linking + consent
 * is managed in Actual Budget under the shared key. This server only reads.
 */

interface ExtendedEnv extends Env {
  OAUTH_PROVIDER: OAuthHelpers;
}

const app = new Hono<{ Bindings: ExtendedEnv }>();

app.get("/authorize", async (c) => {
  const url = new URL(c.req.url);
  const adminProvided = url.searchParams.get("admin");
  const adminCorrect = checkAdminSecret(adminProvided, c.env.ADMIN_SECRET);

  consoleLogger.info(
    `GET /authorize from ${c.req.header("cf-connecting-ip") ?? "?"} url=${redactAdminParam(c.req.url)}`,
  );

  if (!adminCorrect) return adminRequiredPage(c.req.url);

  let authRequest;
  try {
    authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  } catch (err) {
    consoleLogger.warn(
      `parseAuthRequest failed: ${redactAdminParam(err instanceof Error ? err.message : String(err))}`,
    );
    return errorPage(
      400,
      "Invalid OAuth Request",
      "The OAuth authorization request could not be parsed. Re-initiate from your MCP client.",
    );
  }

  const client = await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);
  if (!client) {
    return errorPage(400, "Unknown Client", `No registered OAuth client with id ${authRequest.clientId}.`);
  }

  return consentPage({
    client,
    scope: authRequest.scope ?? [],
    adminSecret: adminProvided!,
    requestUrl: c.req.url,
  });
});

app.post("/authorize", async (c) => {
  const form = await c.req.formData().catch(() => new FormData());
  const adminFromForm = (form.get("admin") as string | null) ?? null;
  const adminFromQuery = new URL(c.req.url).searchParams.get("admin");
  const adminProvided = adminFromForm ?? adminFromQuery;

  if (!checkAdminSecret(adminProvided, c.env.ADMIN_SECRET)) {
    consoleLogger.warn(`POST /authorize without valid admin secret — refused`);
    return adminRequiredPage(c.req.url);
  }

  let authRequest;
  try {
    authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  } catch (err) {
    consoleLogger.warn(
      `POST parseAuthRequest failed: ${redactAdminParam(err instanceof Error ? err.message : String(err))}`,
    );
    return errorPage(
      400,
      "Invalid OAuth Request",
      "The OAuth authorization request could not be parsed. Re-initiate from your MCP client.",
    );
  }

  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: authRequest,
    userId: "david",
    metadata: {
      issued_at: new Date().toISOString(),
      client_name: (await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId))?.clientName,
    },
    scope: authRequest.scope ?? ["gocardless.read"],
    props: { tenant: "david" },
  });

  consoleLogger.info(
    `Consent approved for client=${authRequest.clientId} → redirecting to ${new URL(redirectTo).origin}/...`,
  );

  return Response.redirect(redirectTo, 302);
});

app.get("/", (c) =>
  c.text(
    "gocardless-mcp (OAuth 2.1 protected, read-only)\n" +
      "Endpoints:\n" +
      "  POST /mcp                                  — MCP Streamable HTTP (requires OAuth bearer)\n" +
      "  GET  /authorize?admin=...                  — Consent screen (admin-gated)\n" +
      "  POST /authorize?admin=...                  — Approve client (admin-gated)\n" +
      "  GET  /.well-known/oauth-authorization-server — RFC 8414 metadata (library)\n" +
      "  GET  /.well-known/oauth-protected-resource — RFC 9728 metadata (library)\n" +
      "  POST /oauth/token                          — Token endpoint (library)\n" +
      "  POST /oauth/register                       — Dynamic Client Registration (library)\n",
    200,
  ),
);

app.all("*", (c) => c.text("Not found", 404));

export default app;
