function escape(s: string): string {
  return s.replace(/[<>&"']/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c] ?? c),
  );
}

const PAGE_STYLE =
  "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 40px; text-align: center; max-width: 600px; margin: 0 auto;";

export function errorPage(status: number, title: string, detail: string): Response {
  const body = `<!doctype html>
<html><body style="${PAGE_STYLE}">
<h1 style="color: #dc2626;">${escape(title)}</h1>
<p>${escape(detail)}</p>
<p style="color: #666; font-size: 14px;">You can close this tab.</p>
</body></html>`;
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
