import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import type { Env } from "../env.js";
import { buildContext } from "../buildContext.js";
import { statelessMcpGetResponse } from "./statelessMcpGet.js";
import {
  buildToolRegistry,
  describeTools,
  invokeToolAsMcpResult,
} from "../../../src/core/toolRegistry.js";

/**
 * POST /mcp — the OAuth-protected MCP endpoint. The library validates the
 * bearer BEFORE we're called. GET is rejected with 405 — stateless JSON mode
 * has no server-initiated SSE. We rebuild the GoCardlessContext per request
 * (cheap KV binding lookups). Stateless + JSON response mode: one POST = one
 * JSON response.
 */
export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const blockedGet = statelessMcpGetResponse(request);
    if (blockedGet) return blockedGet;

    const gcCtx = buildContext(env);
    const tools = buildToolRegistry(gcCtx);

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    const server = new Server(
      { name: "gocardless-mcp", version: "0.1.0" },
      { capabilities: { tools: {} } },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: describeTools(tools),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: rawArgs } = req.params;
      return invokeToolAsMcpResult(tools, name, rawArgs, gcCtx.logger);
    });

    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
