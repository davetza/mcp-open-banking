import { test } from "node:test";
import assert from "node:assert/strict";

import { cardBills, classifyCardPayment, groupCardPayments, type MatchedPayment } from "../tools/cardBills.js";
import { freshTokens, jsonResponse, makeCtx, mockFetch } from "./_helpers.js";

// ---- classifyCardPayment ----

test("classifyCardPayment: known issuers", () => {
  assert.equal(classifyCardPayment("B/CARD REWARDS"), "Barclaycard");
  assert.equal(classifyCardPayment("BARCLAYCARD"), "Barclaycard");
  assert.equal(classifyCardPayment("NATIONWIDE C/CARD"), "Nationwide credit card");
  assert.equal(classifyCardPayment("AMERICAN EXPRESS"), "American Express");
  assert.equal(classifyCardPayment("AMEX"), "American Express");
  assert.equal(classifyCardPayment("HALIFAX C/CARD"), "Halifax credit card");
});

test("classifyCardPayment: case-insensitive", () => {
  assert.equal(classifyCardPayment("b/card rewards"), "Barclaycard");
});

test("classifyCardPayment: Nationwide matched before the generic C/CARD catch-all", () => {
  assert.equal(classifyCardPayment("NATIONWIDE C/CARD"), "Nationwide credit card");
});

test("classifyCardPayment: generic credit-card fallback", () => {
  assert.equal(classifyCardPayment("TESCO CREDIT CARD"), "credit card");
});

test("classifyCardPayment: non-card descriptions -> null", () => {
  for (const d of [
    "WAITROSE STORES   ANYTOWN",
    "ACME MTG", // mortgage
    "GOCARDLESS",
    "CITY COUNCIL", // council
    "OCTOPUS ENERGY",
    "SOUTHERN WATER",
    null,
    "",
  ]) {
    assert.equal(classifyCardPayment(d), null, `${d} should not be a card`);
  }
});

// ---- groupCardPayments (realistic UK bank shapes) ----

const SAMPLE: MatchedPayment[] = [
  { payee: "B/CARD REWARDS", issuer: "Barclaycard", date: "2026-05-18", amount: -412.5, currency: "GBP" },
  { payee: "B/CARD REWARDS", issuer: "Barclaycard", date: "2026-05-08", amount: -388.1, currency: "GBP" },
  { payee: "B/CARD REWARDS", issuer: "Barclaycard", date: "2026-04-14", amount: -121.3, currency: "GBP" },
  { payee: "B/CARD REWARDS", issuer: "Barclaycard", date: "2026-04-07", amount: -460.3, currency: "GBP" },
  { payee: "NATIONWIDE C/CARD", issuer: "Nationwide credit card", date: "2026-05-05", amount: -52.4, currency: "GBP" },
  { payee: "NATIONWIDE C/CARD", issuer: "Nationwide credit card", date: "2026-04-01", amount: -46.8, currency: "GBP" },
];

test("groupCardPayments: groups per payee, most-active first", () => {
  const groups = groupCardPayments(SAMPLE);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].payee, "B/CARD REWARDS"); // 4 payments -> first
  assert.equal(groups[0].payment_count, 4);
  assert.equal(groups[1].payee, "NATIONWIDE C/CARD");
  assert.equal(groups[1].payment_count, 2);
});

test("groupCardPayments: amounts positive, sorted newest first, latest correct", () => {
  const [bcard] = groupCardPayments(SAMPLE);
  assert.deepEqual(
    bcard.payments.map((p) => p.amount),
    [412.5, 388.1, 121.3, 460.3],
  );
  assert.ok(bcard.payments.every((p) => p.amount > 0));
  assert.deepEqual(bcard.latest, { date: "2026-05-18", amount: 412.5 });
});

test("groupCardPayments: flags two cards sharing one payee (2+ DDs in a month)", () => {
  const groups = groupCardPayments(SAMPLE);
  const bcard = groups.find((g) => g.payee === "B/CARD REWARDS")!;
  const nationwide = groups.find((g) => g.payee === "NATIONWIDE C/CARD")!;
  assert.equal(bcard.possibly_multiple_cards, true); // 2 in May, 2 in April
  assert.equal(nationwide.possibly_multiple_cards, false); // 1/month
});

test("groupCardPayments: empty input -> no groups", () => {
  assert.deepEqual(groupCardPayments([]), []);
});

// ---- cardBills orchestration (fetch-mocked) ----

const TXN_RESPONSE = {
  transactions: {
    booked: [
      { transactionId: "1", bookingDate: "2026-05-18", transactionAmount: { amount: "-412.5", currency: "GBP" }, remittanceInformationUnstructured: "B/CARD REWARDS" },
      { transactionId: "2", bookingDate: "2026-05-08", transactionAmount: { amount: "-388.1", currency: "GBP" }, remittanceInformationUnstructured: "B/CARD REWARDS" },
      // Positive amount (a refund/cashback): a card payee but an INFLOW -> must be excluded.
      { transactionId: "3", bookingDate: "2026-05-10", transactionAmount: { amount: "45.00", currency: "GBP" }, remittanceInformationUnstructured: "BARCLAYCARD REFUND" },
      { transactionId: "4", bookingDate: "2026-05-05", transactionAmount: { amount: "-52.4", currency: "GBP" }, remittanceInformationUnstructured: "NATIONWIDE C/CARD" },
      // Non-card outflow -> must be excluded.
      { transactionId: "5", bookingDate: "2026-05-11", transactionAmount: { amount: "-18.20", currency: "GBP" }, remittanceInformationUnstructured: "WAITROSE STORES ANYTOWN" },
    ],
    pending: [],
  },
};

test("cardBills: excludes inflows and non-card txns; groups card DDs with currency", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async (url) => {
    if (url.includes("/token/")) return jsonResponse({ access: "AT", access_expires: 86400, refresh: "RT", refresh_expires: 2592000 });
    if (url.includes("/transactions/")) return jsonResponse(TXN_RESPONSE);
    throw new Error(`unexpected url ${url}`);
  });
  try {
    const res = await cardBills(ctx, { account_id: "acc-fd" });
    assert.equal(res.accounts.length, 1);
    const cards = res.accounts[0].cards;

    // Refund (positive) and Waitrose (non-card) are excluded.
    assert.ok(!cards.some((c) => c.payee === "BARCLAYCARD REFUND"));
    assert.ok(!cards.some((c) => c.payee === "WAITROSE STORES ANYTOWN"));

    const bcard = cards.find((c) => c.payee === "B/CARD REWARDS")!;
    const nationwide = cards.find((c) => c.payee === "NATIONWIDE C/CARD")!;
    assert.equal(bcard.payment_count, 2); // refund not counted
    assert.equal(bcard.currency, "GBP");
    assert.deepEqual(bcard.latest, { date: "2026-05-18", amount: 412.5 });
    assert.ok(bcard.payments.every((p) => p.amount > 0));
    assert.equal(nationwide.latest!.amount, 52.4);
  } finally {
    restore();
  }
});

test("cardBills: surfaces a per-account error instead of throwing", async () => {
  const ctx = makeCtx();
  await ctx.tokenStore.saveTokens(freshTokens());
  const restore = mockFetch(async (url) => {
    if (url.includes("/token/")) return jsonResponse({ access: "AT", access_expires: 86400, refresh: "RT", refresh_expires: 2592000 });
    if (url.includes("/transactions/")) return jsonResponse({ summary: "server boom" }, 500);
    throw new Error(`unexpected url ${url}`);
  });
  try {
    const res = await cardBills(ctx, { account_id: "acc-bad" });
    assert.equal(res.accounts.length, 1);
    assert.ok(res.accounts[0].error);
    assert.deepEqual(res.accounts[0].cards, []);
  } finally {
    restore();
  }
});
