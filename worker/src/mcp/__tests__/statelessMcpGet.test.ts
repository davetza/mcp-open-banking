import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { statelessMcpGetResponse } from "../statelessMcpGet.js";

describe("statelessMcpGetResponse", () => {
  it("returns null for POST so the MCP handler can process JSON-RPC", () => {
    const req = new Request("https://example.test/mcp", {
      method: "POST",
      headers: { Accept: "application/json, text/event-stream" },
    });
    assert.equal(statelessMcpGetResponse(req), null);
  });

  it("returns 405 Method Not Allowed for GET with text/event-stream", async () => {
    const req = new Request("https://example.test/mcp", {
      method: "GET",
      headers: { Accept: "text/event-stream" },
    });
    const res = statelessMcpGetResponse(req);
    assert.ok(res);
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("Allow"), "POST");
    assert.match(res.headers.get("Content-Type") ?? "", /application\/json/);
    const body = (await res.json()) as {
      jsonrpc: string;
      error: { code: number; message: string };
      id: null;
    };
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.error.code, -32000);
    assert.equal(body.error.message, "Method not allowed.");
    assert.equal(body.id, null);
  });
});