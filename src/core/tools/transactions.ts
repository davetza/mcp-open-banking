import { cachedGet, type CachedResult } from "../client.js";
import { DATA_CACHE_TTL_SECONDS } from "../config.js";
import type { GoCardlessContext } from "../context.js";
import { isoDate } from "../dates.js";
import { applyCap } from "../paginate.js";
import type { ListTransactionsInput } from "../schemas.js";

const DEFAULT_WINDOW_DAYS = 90;

export interface RawTxn {
  transactionId?: string;
  internalTransactionId?: string;
  bookingDate?: string;
  bookingDateTime?: string;
  valueDate?: string;
  transactionAmount?: { amount?: string; currency?: string };
  remittanceInformationUnstructured?: string;
  remittanceInformationUnstructuredArray?: string[];
  creditorName?: string;
  debtorName?: string;
}

export interface TransactionsResponse {
  transactions?: { booked?: RawTxn[]; pending?: RawTxn[] };
}

/** Preferred date for a transaction: booking date, else value date. */
export function txnDate(t: RawTxn): string | null {
  if (t.bookingDate) return t.bookingDate;
  if (t.bookingDateTime) return t.bookingDateTime.slice(0, 10);
  return t.valueDate ?? null;
}

export function describe(t: RawTxn): string | null {
  if (t.remittanceInformationUnstructured) return t.remittanceInformationUnstructured;
  if (t.remittanceInformationUnstructuredArray?.length) {
    return t.remittanceInformationUnstructuredArray.join(" ");
  }
  return t.creditorName ?? t.debtorName ?? null;
}

interface NormTxn {
  transaction_id: string | null;
  date: string | null;
  amount: string | null;
  currency: string | null;
  description: string | null;
  status: "booked" | "pending";
}

function normalize(t: RawTxn, status: "booked" | "pending"): NormTxn {
  return {
    transaction_id: t.transactionId ?? t.internalTransactionId ?? null,
    date: txnDate(t),
    amount: t.transactionAmount?.amount ?? null,
    currency: t.transactionAmount?.currency ?? null,
    description: describe(t),
    status,
  };
}

/** Cache-first transactions fetch. date_from/date_to are YYYY-MM-DD (inclusive). */
export async function fetchTransactions(
  ctx: GoCardlessContext,
  accountId: string,
  dateFrom?: string,
  dateTo?: string,
  forceRefresh = false,
): Promise<CachedResult<TransactionsResponse>> {
  const params = new URLSearchParams();
  if (dateFrom) params.set("date_from", dateFrom);
  if (dateTo) params.set("date_to", dateTo);
  const q = params.toString();
  const path = `/api/v2/accounts/${encodeURIComponent(accountId)}/transactions/${q ? `?${q}` : ""}`;
  return cachedGet<TransactionsResponse>(ctx, path, {
    freshTtlSeconds: DATA_CACHE_TTL_SECONDS,
    forceRefresh,
    accountId,
  });
}

export async function listTransactions(
  ctx: GoCardlessContext,
  input: ListTransactionsInput,
): Promise<{
  account_id: string;
  transactions: NormTxn[];
  booked_count: number;
  pending_count: number;
  truncated: boolean;
  cached: boolean;
  fetched_at: string;
  cache_age_seconds: number;
  stale?: boolean;
  rate_limited?: boolean;
}> {
  const dateFrom =
    input.date_from ?? isoDate(new Date(Date.now() - DEFAULT_WINDOW_DAYS * 24 * 60 * 60 * 1000));
  const res = await fetchTransactions(
    ctx,
    input.account_id,
    dateFrom,
    input.date_to,
    input.force_refresh ?? false,
  );
  const booked = (res.data.transactions?.booked ?? []).map((t) => normalize(t, "booked"));
  const pending = (res.data.transactions?.pending ?? []).map((t) => normalize(t, "pending"));
  // Booked first (most recent activity), then pending.
  const capped = applyCap([...booked, ...pending], { maxResults: input.max_results });
  return {
    account_id: input.account_id,
    transactions: capped.items,
    booked_count: booked.length,
    pending_count: pending.length,
    truncated: capped.truncated,
    cached: res.cached,
    fetched_at: res.fetched_at,
    cache_age_seconds: res.cache_age_seconds,
    ...(res.stale ? { stale: true } : {}),
    ...(res.rate_limited ? { rate_limited: true } : {}),
  };
}
