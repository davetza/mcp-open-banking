import { test } from "node:test";
import assert from "node:assert/strict";

import { ensureFreshAccessToken } from "../client.js";
import { freshTokens, jsonResponse, makeCtx, mockFetch } from "./_helpers.js";

test("mints a fresh bundle from secrets when token store is empty", async () => {
  const ctx = makeCtx();
  const restore = mockFetch(async (url) => {
    assert.ok(url.endsWith("/token/new/"), `expected token/new, got ${url}`);
    return jsonResponse({ access: "AT1", access_expires: 86400, refresh: "RT1", refresh_expires: 2592000 });
  });
  try {
    assert.equal(await ensureFreshAccessToken(ctx), "AT1");
    const saved = await ctx.tokenStore.loadTokens();
    assert.equal(saved?.refreshToken, "RT1");
  } finally {
    restore();
  }
});

test("returns cached access token without any network call when fresh", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async () => {
    throw new Error("must not hit the network when the access token is fresh");
  });
  try {
    assert.equal(await ensureFreshAccessToken(ctx), "AT");
  } finally {
    restore();
  }
});

test("refreshes when access is stale but refresh is valid", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens({
    accessToken: "OLD",
    accessExpiresAt: new Date(Date.now() + 1000), // within refresh buffer => stale
    refreshToken: "RT",
    refreshExpiresAt: new Date(Date.now() + 30 * 86400_000),
  });
  const restore = mockFetch(async (url) => {
    assert.ok(url.endsWith("/token/refresh/"), `expected token/refresh, got ${url}`);
    return jsonResponse({ access: "NEW", access_expires: 86400 });
  });
  try {
    assert.equal(await ensureFreshAccessToken(ctx), "NEW");
    assert.equal((await ctx.tokenStore.loadTokens())?.refreshToken, "RT"); // refresh unchanged
  } finally {
    restore();
  }
});

test("re-mints from secrets when the refresh token is rejected", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens({
    accessToken: "OLD",
    accessExpiresAt: new Date(Date.now() + 1000),
    refreshToken: "BAD",
    refreshExpiresAt: new Date(Date.now() + 30 * 86400_000),
  });
  const restore = mockFetch(async (url) => {
    if (url.endsWith("/token/refresh/")) return jsonResponse({ summary: "invalid" }, 401);
    if (url.endsWith("/token/new/"))
      return jsonResponse({ access: "MINT", access_expires: 86400, refresh: "RT2", refresh_expires: 2592000 });
    throw new Error(`unexpected url ${url}`);
  });
  try {
    assert.equal(await ensureFreshAccessToken(ctx), "MINT");
    assert.equal((await ctx.tokenStore.loadTokens())?.refreshToken, "RT2");
  } finally {
    restore();
  }
});

test("re-mints when the cached refresh token has itself expired", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens({
    accessToken: "OLD",
    accessExpiresAt: new Date(Date.now() - 1000),
    refreshToken: "RTexpired",
    refreshExpiresAt: new Date(Date.now() - 1000), // refresh already expired
  });
  const restore = mockFetch(async (url) => {
    assert.ok(url.endsWith("/token/new/"), `expected token/new, got ${url}`);
    return jsonResponse({ access: "MINT2", access_expires: 86400, refresh: "RT3", refresh_expires: 2592000 });
  });
  try {
    assert.equal(await ensureFreshAccessToken(ctx), "MINT2");
  } finally {
    restore();
  }
});
