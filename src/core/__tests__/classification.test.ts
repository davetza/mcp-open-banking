import { test } from "node:test";
import assert from "node:assert/strict";

import { classifyAccountType } from "../tools/accounts.js";
import { consentExpiry, needsRelink } from "../requisitions.js";

// ---- classifyAccountType (drives card-vs-current routing for the LLM) ----

test("classifyAccountType: cashAccountType codes", () => {
  assert.equal(classifyAccountType("CARD"), "credit_card");
  assert.equal(classifyAccountType("CACC"), "current");
  assert.equal(classifyAccountType("TRAN"), "current");
  assert.equal(classifyAccountType("SVGS"), "savings");
});

test("classifyAccountType: code match is case-insensitive", () => {
  assert.equal(classifyAccountType("card"), "credit_card");
});

test("classifyAccountType: product-string fallback when no code", () => {
  assert.equal(classifyAccountType(undefined, "Platinum Credit Card"), "credit_card");
  assert.equal(classifyAccountType(undefined, "Flexible Savings Account"), "savings");
  assert.equal(classifyAccountType(undefined, "Current Account"), "current");
});

test("classifyAccountType: cashAccountType wins over product", () => {
  assert.equal(classifyAccountType("SVGS", "credit card"), "savings");
});

test("classifyAccountType: unknown when nothing matches", () => {
  assert.equal(classifyAccountType("XYZW"), "unknown");
  assert.equal(classifyAccountType(), "unknown");
});

// ---- consentExpiry / needsRelink (the 90-day re-consent surface) ----

test("consentExpiry: null agreement -> both null", () => {
  const r = consentExpiry(null);
  assert.equal(r.expires_at, null);
  assert.equal(r.days_remaining, null);
});

test("consentExpiry: 90-day agreement created now -> ~90 days remaining", () => {
  const r = consentExpiry({
    id: "a",
    created: new Date().toISOString(),
    max_historical_days: 180,
    access_valid_for_days: 90,
    institution_id: "X",
  });
  assert.ok(r.days_remaining !== null && r.days_remaining >= 89 && r.days_remaining <= 90);
  assert.ok(r.expires_at !== null);
});

test("consentExpiry: expired agreement -> negative days_remaining", () => {
  const r = consentExpiry({
    id: "a",
    created: new Date(Date.now() - 100 * 86400_000).toISOString(),
    max_historical_days: 180,
    access_valid_for_days: 90,
    institution_id: "X",
  });
  assert.ok(r.days_remaining !== null && r.days_remaining < 0);
});

test("needsRelink: EX/SU/RJ require re-link; healthy/in-progress do not", () => {
  for (const s of ["EX", "SU", "RJ"]) assert.equal(needsRelink(s), true, s);
  for (const s of ["LN", "CR", "GA", "UNKNOWN"]) assert.equal(needsRelink(s), false, s);
});
