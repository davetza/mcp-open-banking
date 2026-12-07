import { cachedGet, type CachedResult } from "../client.js";
import { DATA_CACHE_TTL_SECONDS } from "../config.js";
import type { GoCardlessContext } from "../context.js";
import type { GetBalancesInput } from "../schemas.js";

export interface RawBalance {
  balanceAmount?: { amount?: string; currency?: string };
  balanceType?: string;
  referenceDate?: string;
  creditLimitIncluded?: boolean;
}

export interface BalancesResponse {
  balances?: RawBalance[];
}

/** Statement balance for a credit card = invoiced-but-unpaid (what's due). */
export const STATEMENT_BALANCE_TYPE = "closingBooked";
/** Card spend accrued since the last statement (not yet invoiced). */
export const POST_STATEMENT_TYPE = "nonInvoiced";

/**
 * Friendly, model-readable meaning per Berlin Group balanceType. For credit
 * cards `closingBooked` is the statement balance / amount due (per GoCardless
 * docs: "includes invoiced, but not yet paid entries").
 */
export function balanceTypeMeaning(balanceType: string | undefined, isCard: boolean): string {
  switch (balanceType) {
    case "closingBooked":
      return isCard ? "statement balance / amount due (invoiced, not yet paid)" : "end-of-period booked balance";
    case "nonInvoiced":
      return "card spend since last statement (not yet invoiced)";
    case "expected":
      return "expected balance incl. pending items";
    case "interimAvailable":
      return isCard ? "available credit" : "available balance (intraday)";
    case "interimBooked":
      return "current booked balance (intraday)";
    case "forwardAvailable":
      return "forward-looking available balance";
    case "closingAvailable":
      return "available balance at end of period";
    case "openingBooked":
      return "balance at start of reporting period";
    case "previouslyClosedBooked":
      return "previous period's closing balance";
    case "information":
      return "informational balance";
    default:
      return balanceType ?? "unknown";
  }
}

/** Shared raw fetch (cache-first) used by both get_balances and get_statement_amount. */
export async function fetchAccountBalances(
  ctx: GoCardlessContext,
  accountId: string,
  forceRefresh = false,
): Promise<CachedResult<BalancesResponse>> {
  return cachedGet<BalancesResponse>(
    ctx,
    `/api/v2/accounts/${encodeURIComponent(accountId)}/balances/`,
    { freshTtlSeconds: DATA_CACHE_TTL_SECONDS, forceRefresh, accountId },
  );
}

export async function getBalances(
  ctx: GoCardlessContext,
  input: GetBalancesInput,
): Promise<{
  account_id: string;
  balances: {
    balance_type: string;
    amount: string | null;
    currency: string | null;
    reference_date: string | null;
    meaning: string;
  }[];
  cached: boolean;
  fetched_at: string;
  cache_age_seconds: number;
  stale?: boolean;
  rate_limited?: boolean;
}> {
  const res = await fetchAccountBalances(ctx, input.account_id, input.force_refresh ?? false);
  const raw = Array.isArray(res.data.balances) ? res.data.balances : [];

  // We don't always have the account type here; treat presence of nonInvoiced
  // or closingBooked-as-positive-on-card ambiguously — annotate generically and
  // let get_statement_amount handle card-specific interpretation.
  const looksLikeCard = raw.some((b) => b.balanceType === POST_STATEMENT_TYPE);

  return {
    account_id: input.account_id,
    balances: raw.map((b) => ({
      balance_type: b.balanceType ?? "unknown",
      amount: b.balanceAmount?.amount ?? null,
      currency: b.balanceAmount?.currency ?? null,
      reference_date: b.referenceDate ?? null,
      meaning: balanceTypeMeaning(b.balanceType, looksLikeCard),
    })),
    cached: res.cached,
    fetched_at: res.fetched_at,
    cache_age_seconds: res.cache_age_seconds,
    ...(res.stale ? { stale: true } : {}),
    ...(res.rate_limited ? { rate_limited: true } : {}),
  };
}
