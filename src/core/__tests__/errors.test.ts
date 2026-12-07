import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";

import {
  apiGet,
  GoCardlessAuthError,
  GoCardlessConsentExpiredError,
  GoCardlessRateLimitError,
  GoCardlessUpstreamError,
} from "../client.js";
import {
  buildToolRegistry,
  invokeToolAsMcpResult,
  type ToolDef,
} from "../toolRegistry.js";
import { freshTokens, jsonResponse, makeCtx, mockFetch, silentLogger } from "./_helpers.js";

const DATA = "/api/v2/accounts/x/balances/";

// ---- error classification via apiGet (throwForStatus + 401 retry) ----

test("persistent 401 with consent-expired body -> GoCardlessConsentExpiredError", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async (url) => {
    if (url.includes("/token/new/"))
      return jsonResponse({ access: "F", access_expires: 86400, refresh: "R", refresh_expires: 2592000 });
    return jsonResponse({ detail: "Access to account has expired, please reconnect." }, 401);
  });
  try {
    await assert.rejects(() => apiGet(ctx, DATA), (e) => e instanceof GoCardlessConsentExpiredError);
  } finally {
    restore();
  }
});

test("persistent 401 without consent keywords -> GoCardlessAuthError", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async (url) => {
    if (url.includes("/token/new/"))
      return jsonResponse({ access: "F", access_expires: 86400, refresh: "R", refresh_expires: 2592000 });
    return jsonResponse({ detail: "Authentication credentials were not provided." }, 401);
  });
  try {
    await assert.rejects(() => apiGet(ctx, DATA), (e) => e instanceof GoCardlessAuthError);
  } finally {
    restore();
  }
});

test("first 401 triggers re-mint, second call succeeds -> returns data", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  let dataCalls = 0;
  const restore = mockFetch(async (url) => {
    if (url.includes("/token/new/"))
      return jsonResponse({ access: "FRESH", access_expires: 86400, refresh: "R2", refresh_expires: 2592000 });
    dataCalls += 1;
    return dataCalls === 1 ? jsonResponse({ detail: "bad token" }, 401) : jsonResponse({ balances: [] });
  });
  try {
    assert.deepEqual(await apiGet(ctx, DATA), { balances: [] });
    assert.equal(dataCalls, 2);
    assert.equal((await ctx.tokenStore.loadTokens())?.accessToken, "FRESH");
  } finally {
    restore();
  }
});

test("200 with empty body -> GoCardlessUpstreamError", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async () => new Response("", { status: 200 }));
  try {
    await assert.rejects(() => apiGet(ctx, DATA), (e) => e instanceof GoCardlessUpstreamError);
  } finally {
    restore();
  }
});

test("429 -> GoCardlessRateLimitError with retry-after", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async () => jsonResponse({ summary: "rate" }, 429, { "retry-after": "300" }));
  try {
    await assert.rejects(
      () => apiGet(ctx, DATA),
      (e) => e instanceof GoCardlessRateLimitError && e.retryAfterSeconds === 300,
    );
  } finally {
    restore();
  }
});

test("500 -> GoCardlessUpstreamError", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async () => jsonResponse({ summary: "boom" }, 500));
  try {
    await assert.rejects(() => apiGet(ctx, DATA), (e) => e instanceof GoCardlessUpstreamError);
  } finally {
    restore();
  }
});

// ---- MCP error -> payload mapping (the client-facing contract) ----

function throwingTool(err: unknown): ToolDef[] {
  return [{ name: "t", description: "", schema: z.object({}).strict(), invoke: async () => {
    throw err;
  } }];
}

test("unknown tool name -> isError with 'Unknown tool'", async () => {
  const result = await invokeToolAsMcpResult(buildToolRegistry(makeCtx()), "nope", {}, silentLogger);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Unknown tool/);
});

test("consent-expired error -> hint points to Actual Budget", async () => {
  const r = await invokeToolAsMcpResult(
    throwingTool(new GoCardlessConsentExpiredError("acc-1")),
    "t",
    {},
    silentLogger,
  );
  assert.equal(r.isError, true);
  assert.match(JSON.parse(r.content[0].text).hint, /Actual Budget/);
});

test("rate-limit error -> hint mentions the retry seconds", async () => {
  const r = await invokeToolAsMcpResult(
    throwingTool(new GoCardlessRateLimitError(300, "rate limited")),
    "t",
    {},
    silentLogger,
  );
  assert.match(JSON.parse(r.content[0].text).hint, /300/);
});

test("invalid input -> ZodError mapped to 'Invalid tool input'", async () => {
  // gocardless_get_balances requires account_id; passing {} fails schema parse.
  const r = await invokeToolAsMcpResult(
    buildToolRegistry(makeCtx()),
    "gocardless_get_balances",
    {},
    silentLogger,
  );
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Invalid tool input/);
});

test("plain Error -> message surfaced", async () => {
  const r = await invokeToolAsMcpResult(throwingTool(new Error("kaboom")), "t", {}, silentLogger);
  assert.match(r.content[0].text, /kaboom/);
});
