import { test } from "node:test";
import assert from "node:assert/strict";

import { cachedGet } from "../client.js";
import { freshTokens, jsonResponse, makeCtx, mockFetch } from "./_helpers.js";

const PATH = "/api/v2/accounts/x/balances/";
const OK_BODY = { balances: [{ balanceType: "closingBooked", balanceAmount: { amount: "1.00", currency: "GBP" } }] };

test("cache-first: live miss, then served from cache, then stale-on-429", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());

  let dataCalls = 0;
  let mode: "ok" | "429" = "ok";
  const restore = mockFetch(async (url) => {
    if (url.endsWith("/balances/")) {
      dataCalls += 1;
      if (mode === "429") return jsonResponse({ summary: "rate" }, 429, { "retry-after": "120" });
      return jsonResponse(OK_BODY);
    }
    throw new Error(`unexpected url ${url}`);
  });

  try {
    const r1 = await cachedGet<typeof OK_BODY>(ctx, PATH, { freshTtlSeconds: 3600 });
    assert.equal(r1.cached, false);
    assert.equal(dataCalls, 1);

    const r2 = await cachedGet<typeof OK_BODY>(ctx, PATH, { freshTtlSeconds: 3600 });
    assert.equal(r2.cached, true);
    assert.equal(dataCalls, 1); // served from cache, no new fetch

    // Force a live refresh but the bank is now rate-limiting -> serve stale.
    mode = "429";
    const r3 = await cachedGet<typeof OK_BODY>(ctx, PATH, { freshTtlSeconds: 3600, forceRefresh: true });
    assert.equal(r3.stale, true);
    assert.equal(r3.rate_limited, true);
    assert.equal(r3.retry_after_seconds, 120);
    assert.equal(r3.cached, true);
    assert.equal(dataCalls, 2);
  } finally {
    restore();
  }
});

test("expired freshness window triggers a live re-fetch", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());

  let dataCalls = 0;
  const restore = mockFetch(async (url) => {
    if (url.endsWith("/balances/")) {
      dataCalls += 1;
      return jsonResponse(OK_BODY);
    }
    throw new Error(`unexpected url ${url}`);
  });

  try {
    await cachedGet(ctx, PATH, { freshTtlSeconds: 3600 });
    assert.equal(dataCalls, 1);
    ctx.cache.backdate(PATH, 4000); // older than the 3600s window
    const r = await cachedGet(ctx, PATH, { freshTtlSeconds: 3600 });
    assert.equal(r.cached, false);
    assert.equal(dataCalls, 2);
  } finally {
    restore();
  }
});

test("rate-limited with no cache entry rethrows", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async (url) => {
    if (url.endsWith("/balances/")) return jsonResponse({ summary: "rate" }, 429);
    throw new Error(`unexpected url ${url}`);
  });
  try {
    await assert.rejects(() => cachedGet(ctx, PATH, { freshTtlSeconds: 3600 }), /rate-limit/i);
  } finally {
    restore();
  }
});
