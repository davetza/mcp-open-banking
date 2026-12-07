/**
 * Stateless Streamable HTTP with `enableJsonResponse` has no server-initiated SSE
 * stream. Clients that open GET /mcp with Accept: text/event-stream otherwise
 * get a 200 stream that never closes; Workers cancel it → scriptThrewException
 * and tight client reconnect loops. MCP allows 405 when no GET stream is offered.
 */
export function statelessMcpGetResponse(request: Request): Response | null {
  if (request.method !== "GET") return null;
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    }),
    {
      status: 405,
      headers: {
        Allow: "POST",
        "Content-Type": "application/json",
      },
    },
  );
}