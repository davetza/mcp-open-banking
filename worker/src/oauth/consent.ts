import type { ClientInfo } from "@cloudflare/workers-oauth-provider";

const PAGE_STYLE =
  "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 40px; max-width: 640px; margin: 0 auto; line-height: 1.5; color: #111;";

function escape(s: string): string {
  return s.replace(/[<>&"']/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c] ?? c),
  );
}

/**
 * Page shown when /authorize is hit without (or with the wrong) admin secret.
 * Does not distinguish missing vs wrong. Returns 200 (the admin secret is an
 * out-of-band gate, not part of the OAuth spec).
 */
export function adminRequiredPage(currentUrl: string): Response {
  let inOAuthFlow = false;
  try {
    const u = new URL(currentUrl);
    inOAuthFlow = u.searchParams.get("response_type") === "code" && !!u.searchParams.get("client_id");
  } catch {
    /* inOAuthFlow stays false */
  }

  let hiddenInputs = "";
  if (inOAuthFlow) {
    const u = new URL(currentUrl);
    const seenKeys = new Set<string>();
    u.searchParams.forEach((_value, key) => {
      if (key === "admin" || seenKeys.has(key)) return;
      seenKeys.add(key);
      for (const value of u.searchParams.getAll(key)) {
        hiddenInputs += `  <input type="hidden" name="${escape(key)}" value="${escape(value)}">\n`;
      }
    });
  }

  const formBlock = inOAuthFlow
    ? `<p id="lead">An OAuth client is requesting authorization. Enter the admin secret to continue.</p>
<form method="get" action="/authorize" style="margin-top: 24px;">
${hiddenInputs}  <input type="password" name="admin" required autofocus
         autocomplete="one-time-code" data-1p-ignore data-lpignore="true"
         aria-label="Admin secret" aria-describedby="lead"
         placeholder="Admin secret"
         style="width: 100%; padding: 12px; font-size: 16px; border: 1px solid #ccc; border-radius: 6px; box-sizing: border-box; font-family: monospace;">
  <button type="submit"
          style="margin-top: 12px; background: #111; color: white; border: 0; padding: 12px 24px; font-size: 16px; border-radius: 6px; cursor: pointer;">
    Continue
  </button>
</form>
<p style="color: #888; font-size: 13px; margin-top: 24px;">If you are <em>not</em> the operator of this MCP server, you cannot proceed. This server is single-tenant.</p>`
    : `<p>This endpoint is the OAuth consent flow for the GoCardless bank-data MCP server. Reach it from an MCP client (Cowork, claude.ai, Claude Code) — it doesn't do anything useful on its own.</p>`;

  const body = `<!doctype html>
<html><body style="${PAGE_STYLE}">
<h1 style="color: #111;">GoCardless MCP Authorization</h1>
${formBlock}
</body></html>`;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'; script-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "Pragma": "no-cache",
    },
  });
}

interface ConsentScreenParams {
  client: ClientInfo;
  scope: string[];
  adminSecret: string;
  requestUrl: string;
}

export function consentPage(params: ConsentScreenParams): Response {
  const { client, scope, adminSecret, requestUrl } = params;
  const name = client.clientName ?? client.clientId;
  const redirects = client.redirectUris.map((u) => `<li><code>${escape(u)}</code></li>`).join("");
  const scopes = scope.length
    ? scope.map((s) => `<li><code>${escape(s)}</code></li>`).join("")
    : "<li>(none requested — implicit default scope)</li>";

  const body = `<!doctype html>
<html><body style="${PAGE_STYLE}">
<h1>Approve GoCardless MCP Access</h1>
<p>An OAuth client is requesting read-only access to your bank-data MCP server.</p>

<h3>Client</h3>
<p><strong>${escape(name)}</strong><br>
<span style="color: #666; font-size: 13px;">client_id: <code>${escape(client.clientId)}</code></span></p>

<h3>Redirect URIs registered for this client</h3>
<ul>${redirects}</ul>

<h3>Scopes requested</h3>
<ul>${scopes}</ul>

<form method="POST" action="${escape(requestUrl)}" style="margin-top: 32px;">
  <input type="hidden" name="admin" value="${escape(adminSecret)}">
  <button type="submit" style="background: #22c55e; color: white; border: 0; padding: 12px 24px; font-size: 16px; border-radius: 6px; cursor: pointer;">Approve</button>
</form>

<p style="color: #666; font-size: 13px; margin-top: 32px;">If you did not initiate this request, close this tab. No tokens will be issued.</p>
</body></html>`;

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "Pragma": "no-cache",
    },
  });
}
