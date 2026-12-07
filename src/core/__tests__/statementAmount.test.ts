import { test } from "node:test";
import assert from "node:assert/strict";

import { deriveStatementAmount } from "../tools/statementAmount.js";

test("card with closingBooked + nonInvoiced -> due + estimated total", () => {
  const r = deriveStatementAmount("acc1", [
    { balanceType: "closingBooked", balanceAmount: { amount: "1234.56", currency: "GBP" }, referenceDate: "2026-05-01" },
    { balanceType: "nonInvoiced", balanceAmount: { amount: "78.90", currency: "GBP" } },
    { balanceType: "interimAvailable", balanceAmount: { amount: "8765.44", currency: "GBP" } },
  ]);
  assert.equal(r.available, true);
  assert.equal(r.statement_amount_due, "1234.56");
  assert.equal(r.currency, "GBP");
  assert.equal(r.amount_due_abs, 1234.56);
  assert.equal(r.reference_date, "2026-05-01");
  assert.equal(r.post_statement_spend, "78.90");
  assert.equal(r.estimated_current_total, "1313.46");
});

test("negative sign convention -> abs magnitude exposed", () => {
  const r = deriveStatementAmount("acc2", [
    { balanceType: "closingBooked", balanceAmount: { amount: "-500.00", currency: "GBP" } },
  ]);
  assert.equal(r.available, true);
  assert.equal(r.statement_amount_due, "-500.00");
  assert.equal(r.amount_due_abs, 500);
  assert.equal(r.estimated_current_total, null); // no nonInvoiced
});

test("no closingBooked -> unavailable, lists balance types present", () => {
  const r = deriveStatementAmount("acc3", [
    { balanceType: "interimBooked", balanceAmount: { amount: "10.00", currency: "GBP" } },
    { balanceType: "expected", balanceAmount: { amount: "9.00", currency: "GBP" } },
  ]);
  assert.equal(r.available, false);
  assert.equal(r.statement_amount_due, null);
  assert.deepEqual(r.balance_types_present, ["interimBooked", "expected"]);
});

test("mixed currency -> no estimated current total", () => {
  const r = deriveStatementAmount("acc4", [
    { balanceType: "closingBooked", balanceAmount: { amount: "100.00", currency: "GBP" } },
    { balanceType: "nonInvoiced", balanceAmount: { amount: "5.00", currency: "EUR" } },
  ]);
  assert.equal(r.available, true);
  assert.equal(r.estimated_current_total, null);
});
