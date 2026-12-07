import type { GoCardlessContext } from "../context.js";
import { isoDate } from "../dates.js";
import type { CardBillsInput } from "../schemas.js";
import { listAccounts } from "./accounts.js";
import { describe, fetchTransactions, txnDate } from "./transactions.js";

/**
 * Reads credit-card Direct Debit payments off a current account. Each card DD =
 * the exact statement balance that was paid (the bank doesn't expose the
 * statement balance on the card itself, and statement dates fluctuate, so the
 * outgoing DD is the most reliable signal). Read-only.
 *
 * Caveat surfaced in output: a DD is the bill ALREADY COLLECTED (the most
 * recently closed statement), not a not-yet-collected upcoming bill.
 */

const DEFAULT_MONTHS = 6;

/** Data-driven issuer matchers (most specific first; generic catch-all last). */
interface IssuerMatcher {
  label: string;
  patterns: RegExp[];
}
const CARD_ISSUER_MATCHERS: IssuerMatcher[] = [
  { label: "Nationwide credit card", patterns: [/NATIONWIDE\s*C\/CARD/i] },
  { label: "Barclaycard", patterns: [/B\/CARD/i, /BARCLAYCARD/i] },
  { label: "American Express", patterns: [/AMERICAN\s*EXPRESS/i, /\bAMEX\b/i] },
  { label: "MBNA", patterns: [/\bMBNA\b/i] },
  { label: "Halifax credit card", patterns: [/HALIFAX\s*C\/CARD/i] },
  { label: "Sainsbury's credit card", patterns: [/SAINSBURY.?S?\s*C\/CARD/i] },
  // Generic catch-all for other issuers that label DDs "<NAME> C/CARD" / "credit card".
  { label: "credit card", patterns: [/\bC\/CARD\b/i, /CREDIT\s*CARD/i] },
];

/** Identify the card issuer for a transaction description, or null if not a card DD. */
export function classifyCardPayment(description: string | null): string | null {
  if (!description) return null;
  for (const m of CARD_ISSUER_MATCHERS) {
    if (m.patterns.some((p) => p.test(description))) return m.label;
  }
  return null;
}

function parseAmount(s: string | null | undefined): number | null {
  if (s === undefined || s === null || s === "") return null;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

export interface MatchedPayment {
  payee: string;
  issuer: string;
  date: string | null;
  /** Signed amount as reported (DDs out are negative). */
  amount: number;
  currency: string | null;
}

export interface CardBillPayment {
  date: string | null;
  /** Positive bill amount (magnitude of the DD). */
  amount: number;
}

export interface CardGroup {
  payee: string;
  issuer: string;
  currency: string | null;
  /** True when 2+ DDs land in a single month — likely separate cards sharing this payee text. */
  possibly_multiple_cards: boolean;
  latest: CardBillPayment | null;
  payment_count: number;
  payments: CardBillPayment[];
}

/**
 * Pure grouping: matched card-DD outflows -> one group per payee, amounts as
 * positive bills, newest first. Flags `possibly_multiple_cards` when a payee has
 * 2+ DDs in any single month (e.g. two Barclaycards both labelled "B/CARD
 * REWARDS") rather than silently merging them into a misleading single bill.
 */
export function groupCardPayments(matched: MatchedPayment[]): CardGroup[] {
  const groups = new Map<string, { issuer: string; currency: string | null; pays: CardBillPayment[] }>();

  for (const m of matched) {
    const key = m.payee;
    let g = groups.get(key);
    if (!g) {
      g = { issuer: m.issuer, currency: m.currency, pays: [] };
      groups.set(key, g);
    }
    g.pays.push({ date: m.date, amount: Math.abs(m.amount) });
  }

  const result: CardGroup[] = [];
  for (const [payee, g] of groups) {
    const payments = [...g.pays].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));

    // Multi-card detection: 2+ DDs in any single calendar month.
    const perMonth = new Map<string, number>();
    for (const p of payments) {
      const ym = p.date ? p.date.slice(0, 7) : "unknown";
      perMonth.set(ym, (perMonth.get(ym) ?? 0) + 1);
    }
    const possiblyMultiple = [...perMonth.values()].some((c) => c >= 2);

    result.push({
      payee,
      issuer: g.issuer,
      currency: g.currency,
      possibly_multiple_cards: possiblyMultiple,
      latest: payments[0] ?? null,
      payment_count: payments.length,
      payments,
    });
  }
  // Most-active payee first.
  result.sort((a, b) => b.payment_count - a.payment_count);
  return result;
}

function monthsAgoISO(months: number): string {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - months);
  return isoDate(d);
}

interface AccountBills {
  account_id: string;
  cards: CardGroup[];
  error?: string;
  cached?: boolean;
  fetched_at?: string;
  cache_age_seconds?: number;
  stale?: boolean;
  rate_limited?: boolean;
}

export async function cardBills(
  ctx: GoCardlessContext,
  input: CardBillsInput,
): Promise<{
  accounts: AccountBills[];
  caveat: string;
}> {
  const months = input.months ?? DEFAULT_MONTHS;
  const dateFrom = monthsAgoISO(months);

  // Determine which current account(s) to scan.
  let accountIds: string[];
  if (input.account_id) {
    accountIds = [input.account_id];
  } else {
    const accts = await listAccounts(ctx);
    accountIds = accts.banks.flatMap((b) =>
      b.accounts.filter((a) => a.type === "current").map((a) => a.account_id),
    );
  }

  const accounts: AccountBills[] = [];
  for (const accountId of accountIds) {
    try {
      const res = await fetchTransactions(ctx, accountId, dateFrom, undefined, input.force_refresh ?? false);
      const booked = res.data.transactions?.booked ?? [];
      const matched: MatchedPayment[] = [];
      for (const t of booked) {
        const desc = describe(t);
        const issuer = classifyCardPayment(desc);
        const amount = parseAmount(t.transactionAmount?.amount);
        // Card DDs are outflows (negative). Ignore inflows/refunds.
        if (issuer && desc && amount !== null && amount < 0) {
          matched.push({
            payee: desc,
            issuer,
            date: txnDate(t),
            amount,
            currency: t.transactionAmount?.currency ?? null,
          });
        }
      }
      accounts.push({
        account_id: accountId,
        cards: groupCardPayments(matched),
        cached: res.cached,
        fetched_at: res.fetched_at,
        cache_age_seconds: res.cache_age_seconds,
        ...(res.stale ? { stale: true } : {}),
        ...(res.rate_limited ? { rate_limited: true } : {}),
      });
    } catch (err) {
      accounts.push({
        account_id: accountId,
        cards: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    accounts,
    caveat:
      "Each amount is a Direct Debit already collected = the exact statement balance for the most " +
      "recently CLOSED statement, not a not-yet-collected upcoming bill. " +
      "When possibly_multiple_cards is true, two or more cards share this payee text (e.g. two " +
      "Barclaycards) — read the individual dated amounts rather than treating them as one card.",
  };
}
