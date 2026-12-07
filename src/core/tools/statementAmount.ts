import type { GoCardlessContext } from "../context.js";
import { isoDate, lastStatementClosingDate } from "../dates.js";
import type { GetStatementAmountInput } from "../schemas.js";
import {
  fetchAccountBalances,
  POST_STATEMENT_TYPE,
  STATEMENT_BALANCE_TYPE,
  type RawBalance,
} from "./balances.js";
import { fetchTransactions, txnDate } from "./transactions.js";

export interface StatementAmountResult {
  account_id: string;
  available: boolean;
  statement_amount_due: string | null;
  amount_due_abs: number | null;
  currency: string | null;
  reference_date: string | null;
  post_statement_spend: string | null;
  estimated_current_total: string | null;
  balance_types_present: string[];
  note: string;
}

function parseAmount(s: string | null | undefined): number | null {
  if (s === undefined || s === null || s === "") return null;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pure derivation from a balances array via `closingBooked` (GoCardless's
 * statement balance: invoiced, not yet paid). Returns `available: false` if the
 * bank omits it — never substitutes the running balance. The cycle fallback in
 * getStatementAmount handles that case.
 */
export function deriveStatementAmount(accountId: string, raw: RawBalance[]): StatementAmountResult {
  const present = raw.map((b) => b.balanceType ?? "unknown");
  const closing = raw.find((b) => b.balanceType === STATEMENT_BALANCE_TYPE);
  const nonInvoiced = raw.find((b) => b.balanceType === POST_STATEMENT_TYPE);

  if (!closing) {
    return {
      account_id: accountId,
      available: false,
      statement_amount_due: null,
      amount_due_abs: null,
      currency: null,
      reference_date: null,
      post_statement_spend: nonInvoiced?.balanceAmount?.amount ?? null,
      estimated_current_total: null,
      balance_types_present: present,
      note: `Bank did not return a '${STATEMENT_BALANCE_TYPE}' balance for this account.`,
    };
  }

  const dueRaw = closing.balanceAmount?.amount ?? null;
  const dueNum = parseAmount(dueRaw);
  const currency = closing.balanceAmount?.currency ?? null;
  const postNum = parseAmount(nonInvoiced?.balanceAmount?.amount);

  let estimatedTotal: string | null = null;
  if (
    dueNum !== null &&
    postNum !== null &&
    (nonInvoiced?.balanceAmount?.currency ?? currency) === currency
  ) {
    estimatedTotal = (dueNum + postNum).toFixed(2);
  }

  return {
    account_id: accountId,
    available: true,
    statement_amount_due: dueRaw,
    amount_due_abs: dueNum === null ? null : Math.abs(dueNum),
    currency,
    reference_date: closing.referenceDate ?? null,
    post_statement_spend: nonInvoiced?.balanceAmount?.amount ?? null,
    estimated_current_total: estimatedTotal,
    balance_types_present: present,
    note:
      "statement_amount_due is the bank's closingBooked balance (invoiced, not yet paid). " +
      "Sign convention is bank-specific; amount_due_abs is the magnitude.",
  };
}

/** Balance types that represent a card's current outstanding (booked) balance. */
const CURRENT_BALANCE_PRIORITY = ["interimBooked", "expected", "closingBooked"] as const;

/** Pick the current outstanding balance to anchor the cycle reconstruction. */
export function extractCurrentBalance(
  raw: RawBalance[],
): { amount: number; currency: string | null } | null {
  for (const bt of CURRENT_BALANCE_PRIORITY) {
    const b = raw.find((x) => x.balanceType === bt);
    const n = parseAmount(b?.balanceAmount?.amount);
    if (n !== null) return { amount: n, currency: b?.balanceAmount?.currency ?? null };
  }
  return null;
}

const round2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * Reconstruct the card balance at the statement closing date and derive the
 * amount due. balance(D) = balance(now) − Σ(booked txns booked AFTER D). Those
 * later transactions belong to the next cycle, so removing them yields the
 * closing balance of the last statement. Sign-agnostic: it uses the actual
 * signed amounts, so it works whether the bank reports debt as +/−. amount_due
 * is the magnitude owed (0 if the card is in credit).
 */
export function computeStatementFromCycle(
  currentBalance: number,
  bookedTxns: { date: string | null; amount: number }[],
  statementDateISO: string,
): {
  statement_balance_signed: number;
  amount_due_abs: number;
  post_statement_txn_count: number;
  post_statement_sum: number;
} {
  const post = bookedTxns.filter((t) => t.date !== null && t.date > statementDateISO);
  const sum = post.reduce((acc, t) => acc + t.amount, 0);
  const balanceD = currentBalance - sum;
  // amount_due is the magnitude (works for either sign convention); the sign of
  // statement_balance_signed tells debt vs credit (negative = owed, for cards
  // like Barclaycard).
  return {
    statement_balance_signed: round2(balanceD),
    amount_due_abs: round2(Math.abs(balanceD)),
    post_statement_txn_count: post.length,
    post_statement_sum: round2(sum),
  };
}

const STATEMENT_DAY_TTL = 365 * 24 * 60 * 60;
function statementDayKey(accountId: string): string {
  return `setting:statement_day:${accountId}`;
}
async function loadStatementDay(ctx: GoCardlessContext, accountId: string): Promise<number | null> {
  const e = await ctx.cache.get<{ day: number }>(statementDayKey(accountId));
  return typeof e?.payload?.day === "number" ? e.payload.day : null;
}
async function saveStatementDay(ctx: GoCardlessContext, accountId: string, day: number): Promise<void> {
  await ctx.cache.put(statementDayKey(accountId), { day }, STATEMENT_DAY_TTL);
}

export interface StatementAmountToolResult {
  account_id: string;
  available: boolean;
  method: "closingBooked" | "computed_from_transactions" | "unavailable";
  amount_due: number | null;
  currency: string | null;
  statement_date: string | null;
  statement_day: number | null;
  statement_balance_signed: number | null;
  post_statement_txn_count: number | null;
  balance_types_present: string[];
  note: string;
  cached: boolean;
  fetched_at: string;
  cache_age_seconds: number;
  balances_fetched_at?: string;
  stale?: boolean;
  rate_limited?: boolean;
}

export async function getStatementAmount(
  ctx: GoCardlessContext,
  input: GetStatementAmountInput,
): Promise<StatementAmountToolResult> {
  const balRes = await fetchAccountBalances(ctx, input.account_id, input.force_refresh ?? false);
  const raw = Array.isArray(balRes.data.balances) ? balRes.data.balances : [];
  const present = raw.map((b) => b.balanceType ?? "unknown");

  // 1) Preferred path: the bank exposes closingBooked (the statement balance).
  const derived = deriveStatementAmount(input.account_id, raw);
  if (derived.available) {
    return {
      account_id: input.account_id,
      available: true,
      method: "closingBooked",
      amount_due: derived.amount_due_abs,
      currency: derived.currency,
      statement_date: derived.reference_date,
      statement_day: null,
      statement_balance_signed: parseAmount(derived.statement_amount_due),
      post_statement_txn_count: null,
      balance_types_present: present,
      note: derived.note + " Since you pay in full, this is your payment.",
      cached: balRes.cached,
      fetched_at: balRes.fetched_at,
      cache_age_seconds: balRes.cache_age_seconds,
      ...(balRes.stale ? { stale: true } : {}),
      ...(balRes.rate_limited ? { rate_limited: true } : {}),
    };
  }

  // 2) Fallback: reconstruct from the statement cycle (needs a statement_day).
  const statementDay = input.statement_day ?? (await loadStatementDay(ctx, input.account_id));
  if (!statementDay) {
    return {
      account_id: input.account_id,
      available: false,
      method: "unavailable",
      amount_due: null,
      currency: null,
      statement_date: null,
      statement_day: null,
      statement_balance_signed: null,
      post_statement_txn_count: null,
      balance_types_present: present,
      note:
        "This bank doesn't return a statement balance. To compute it from transactions, call again " +
        "with statement_day set to the day of the month this card's statement closes (1-31). " +
        `Balance types present: ${present.join(", ") || "none"}.`,
      cached: balRes.cached,
      fetched_at: balRes.fetched_at,
      cache_age_seconds: balRes.cache_age_seconds,
    };
  }
  if (input.statement_day) await saveStatementDay(ctx, input.account_id, input.statement_day);

  const current = extractCurrentBalance(raw);
  if (!current) {
    return {
      account_id: input.account_id,
      available: false,
      method: "unavailable",
      amount_due: null,
      currency: null,
      statement_date: null,
      statement_day: statementDay,
      statement_balance_signed: null,
      post_statement_txn_count: null,
      balance_types_present: present,
      note:
        "Cannot compute: this bank returned no current-balance type (interimBooked/expected/closingBooked) " +
        `to anchor the calculation. Balance types present: ${present.join(", ") || "none"}.`,
      cached: balRes.cached,
      fetched_at: balRes.fetched_at,
      cache_age_seconds: balRes.cache_age_seconds,
    };
  }

  const closingDate = lastStatementClosingDate(statementDay, new Date());
  const closingISO = isoDate(closingDate);
  const txnRes = await fetchTransactions(
    ctx,
    input.account_id,
    closingISO,
    undefined,
    input.force_refresh ?? false,
  );
  const booked = (txnRes.data.transactions?.booked ?? [])
    .map((t) => ({ date: txnDate(t), amount: parseAmount(t.transactionAmount?.amount) }))
    .filter((t): t is { date: string | null; amount: number } => t.amount !== null);

  const comp = computeStatementFromCycle(current.amount, booked, closingISO);

  return {
    account_id: input.account_id,
    available: true,
    method: "computed_from_transactions",
    amount_due: comp.amount_due_abs,
    currency: current.currency,
    statement_date: closingISO,
    statement_day: statementDay,
    statement_balance_signed: comp.statement_balance_signed,
    post_statement_txn_count: comp.post_statement_txn_count,
    balance_types_present: present,
    note:
      `Computed from the statement cycle: balance now (${current.amount} ${current.currency ?? ""}) ` +
      `minus ${comp.post_statement_txn_count} transaction(s) booked after the ${closingISO} statement ` +
      "close. Since you pay in full, amount_due is your payment. Assumes prior statements were paid in full.",
    cached: txnRes.cached,
    fetched_at: txnRes.fetched_at,
    cache_age_seconds: txnRes.cache_age_seconds,
    balances_fetched_at: balRes.fetched_at,
    ...(txnRes.stale || balRes.stale ? { stale: true } : {}),
    ...(txnRes.rate_limited || balRes.rate_limited ? { rate_limited: true } : {}),
  };
}
