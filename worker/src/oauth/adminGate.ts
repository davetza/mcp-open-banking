/**
 * Admin-secret gate for /authorize.
 *
 * /authorize is reachable by anyone (it's advertised via the well-known OAuth
 * metadata). Without an extra gate, any visitor could complete consent and
 * attach themselves as an OAuth client to this single-tenant bank-data server.
 * The pre-shared ADMIN_SECRET (Wrangler secret) is appended as ?admin=<secret>
 * and constant-time-compared. Missing and wrong are indistinguishable.
 */
export function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function checkAdminSecret(provided: string | null, expected: string): boolean {
  if (!provided || !expected) return false;
  return constantTimeStringEqual(provided, expected);
}

/** Strip any case-variant `admin` query param before logging a URL. */
export function redactAdminParam(urlString: string): string {
  try {
    const u = new URL(urlString);
    const keysToRedact: string[] = [];
    u.searchParams.forEach((_value, key) => {
      if (key.toLowerCase() === "admin") keysToRedact.push(key);
    });
    for (const key of keysToRedact) u.searchParams.set(key, "<redacted>");
    return u.toString();
  } catch {
    return urlString.replace(/([?&])([Aa][Dd][Mm][Ii][Nn])=[^&]+/g, "$1$2=<redacted>");
  }
}
