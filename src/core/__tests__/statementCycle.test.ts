import { test } from "node:test";
import assert from "node:assert/strict";

import { isoDate, lastStatementClosingDate } from "../dates.js";
import { computeStatementFromCycle, extractCurrentBalance } from "../tools/statementAmount.js";

// ---- lastStatementClosingDate ----

test("statement day already passed this month -> this month", () => {
  assert.equal(isoDate(lastStatementClosingDate(5, new Date("2026-05-22T00:00:00Z"))), "2026-05-05");
});

test("statement day later this month -> previous month", () => {
  assert.equal(isoDate(lastStatementClosingDate(25, new Date("2026-05-22T00:00:00Z"))), "2026-04-25");
});

test("statement day == today -> today", () => {
  assert.equal(isoDate(lastStatementClosingDate(5, new Date("2026-05-05T12:00:00Z"))), "2026-05-05");
});

test("day 31 clamps to short previous month (Feb)", () => {
  assert.equal(isoDate(lastStatementClosingDate(31, new Date("2026-03-15T00:00:00Z"))), "2026-02-28");
});

test("day 31 on a 31-day month -> that day", () => {
  assert.equal(isoDate(lastStatementClosingDate(31, new Date("2026-05-31T00:00:00Z"))), "2026-05-31");
});

test("year rollover when previous month is December", () => {
  assert.equal(isoDate(lastStatementClosingDate(31, new Date("2026-01-15T00:00:00Z"))), "2025-12-31");
});

// ---- computeStatementFromCycle ----

test("negative-debt convention: subtracts post-statement charges", () => {
  // Owe 1049.44 now; 80 of that was charged after the 5th -> statement was 969.44.
  const r = computeStatementFromCycle(
    -1049.44,
    [
      { date: "2026-05-10", amount: -50 },
      { date: "2026-05-12", amount: -30 },
    ],
    "2026-05-05",
  );
  assert.equal(r.statement_balance_signed, -969.44);
  assert.equal(r.amount_due_abs, 969.44);
  assert.equal(r.post_statement_txn_count, 2);
  assert.equal(r.post_statement_sum, -80);
});

test("positive-debt convention also yields correct magnitude", () => {
  const r = computeStatementFromCycle(1049.44, [{ date: "2026-05-10", amount: 50 }], "2026-05-05");
  assert.equal(r.statement_balance_signed, 999.44);
  assert.equal(r.amount_due_abs, 999.44);
});

test("no activity since statement -> current balance is the statement balance", () => {
  const r = computeStatementFromCycle(-500, [], "2026-05-05");
  assert.equal(r.amount_due_abs, 500);
  assert.equal(r.post_statement_txn_count, 0);
});

test("transactions ON the statement date belong to the statement (not post)", () => {
  const r = computeStatementFromCycle(-100, [{ date: "2026-05-05", amount: -20 }], "2026-05-05");
  assert.equal(r.post_statement_txn_count, 0);
  assert.equal(r.amount_due_abs, 100);
});

test("card in credit -> magnitude reported, sign shows credit", () => {
  const r = computeStatementFromCycle(200, [], "2026-05-05");
  assert.equal(r.statement_balance_signed, 200); // positive in a negative-debt convention = credit
  assert.equal(r.amount_due_abs, 200);
});

// ---- extractCurrentBalance ----

test("extractCurrentBalance: prefers interimBooked", () => {
  const b = extractCurrentBalance([
    { balanceType: "interimCleared", balanceAmount: { amount: "1024.09", currency: "GBP" } },
    { balanceType: "interimBooked", balanceAmount: { amount: "-1049.44", currency: "GBP" } },
  ]);
  assert.deepEqual(b, { amount: -1049.44, currency: "GBP" });
});

test("extractCurrentBalance: falls back to expected then closingBooked", () => {
  assert.deepEqual(
    extractCurrentBalance([{ balanceType: "expected", balanceAmount: { amount: "-10.00", currency: "GBP" } }]),
    { amount: -10, currency: "GBP" },
  );
});

test("extractCurrentBalance: null when only available-type balances present", () => {
  const b = extractCurrentBalance([
    { balanceType: "interimAvailable", balanceAmount: { amount: "7568.36", currency: "GBP" } },
    { balanceType: "closingAvailable", balanceAmount: { amount: "-181.64", currency: "GBP" } },
  ]);
  assert.equal(b, null);
});
