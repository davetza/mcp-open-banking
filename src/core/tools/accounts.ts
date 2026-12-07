import { cachedGet } from "../client.js";
import { DETAILS_CACHE_TTL_SECONDS } from "../config.js";
import type { GoCardlessContext } from "../context.js";
import {
  consentExpiry,
  getAccountMeta,
  getAgreement,
  getInstitutionName,
  isLinked,
  listRequisitions,
  type Requisition,
} from "../requisitions.js";

interface AccountDetailsResponse {
  account?: {
    iban?: string;
    currency?: string;
    name?: string;
    ownerName?: string;
    product?: string;
    cashAccountType?: string;
  };
}

export type AccountType = "credit_card" | "current" | "savings" | "unknown";

/** Map GoCardless cashAccountType / product to a friendly account type. */
export function classifyAccountType(cashAccountType?: string, product?: string): AccountType {
  const t = (cashAccountType ?? "").toUpperCase();
  if (t === "CARD") return "credit_card";
  if (t === "CACC" || t === "TRAN") return "current";
  if (t === "SVGS") return "savings";
  const p = (product ?? "").toLowerCase();
  if (p.includes("credit") || p.includes("card")) return "credit_card";
  if (p.includes("saving")) return "savings";
  if (p.includes("current") || p.includes("checking")) return "current";
  return "unknown";
}

function maskIban(iban?: string): string | null {
  if (!iban) return null;
  if (iban.length <= 4) return iban;
  return `****${iban.slice(-4)}`;
}

/** Fetch (cached) details for one account and classify it. Best-effort. */
export async function classifyAccount(
  ctx: GoCardlessContext,
  accountId: string,
  forceRefresh = false,
): Promise<{
  type: AccountType;
  currency: string | null;
  name: string | null;
  iban_masked: string | null;
  details_available: boolean;
}> {
  try {
    const res = await cachedGet<AccountDetailsResponse>(
      ctx,
      `/api/v2/accounts/${encodeURIComponent(accountId)}/details/`,
      { freshTtlSeconds: DETAILS_CACHE_TTL_SECONDS, forceRefresh, accountId },
    );
    const a = res.data.account ?? {};
    return {
      type: classifyAccountType(a.cashAccountType, a.product),
      currency: a.currency ?? null,
      name: a.name ?? null,
      iban_masked: maskIban(a.iban),
      details_available: true,
    };
  } catch {
    return { type: "unknown", currency: null, name: null, iban_masked: null, details_available: false };
  }
}

/**
 * List every account across all requisitions consented under this key (the
 * ones Actual linked). Groups by bank, classifies each account, and surfaces
 * per-bank consent state + expiry so an expired link is visible, never silent.
 */
export async function listAccounts(ctx: GoCardlessContext): Promise<{
  banks: {
    institution: string;
    consent_expires_at: string | null;
    consent_days_remaining: number | null;
    accounts: {
      account_id: string;
      type: AccountType;
      currency: string | null;
      name: string | null;
      iban_masked: string | null;
      account_status: string | null;
    }[];
  }[];
  account_count: number;
}> {
  // Only LINKED requisitions matter; the key accumulates many stale/expired ones
  // (years of re-links). Group by institution, union account ids, and use the
  // most recent requisition's agreement for the consent expiry.
  const linked = (await listRequisitions(ctx)).filter((r) => isLinked(r.status));

  const byInst = new Map<string, { institutionId: string; latest: Requisition; accountIds: Set<string> }>();
  for (const r of linked) {
    const cur = byInst.get(r.institution_id);
    if (!cur) {
      byInst.set(r.institution_id, {
        institutionId: r.institution_id,
        latest: r,
        accountIds: new Set(r.accounts ?? []),
      });
    } else {
      for (const a of r.accounts ?? []) cur.accountIds.add(a);
      if (new Date(r.created).getTime() > new Date(cur.latest.created).getTime()) cur.latest = r;
    }
  }

  let accountCount = 0;
  const banks = await Promise.all(
    [...byInst.values()].map(async (g) => {
      const institution = await getInstitutionName(ctx, g.institutionId);
      const agreement = await getAgreement(ctx, g.latest.agreement);
      const { expires_at, days_remaining } = consentExpiry(agreement);

      const accounts = await Promise.all(
        [...g.accountIds].map(async (accountId) => {
          accountCount += 1;
          const meta = await getAccountMeta(ctx, accountId).catch(
            () => ({ status: undefined }) as { status?: string },
          );
          const cls = await classifyAccount(ctx, accountId);
          return {
            account_id: accountId,
            type: cls.type,
            currency: cls.currency,
            name: cls.name,
            iban_masked: cls.iban_masked,
            account_status: meta.status ?? null,
          };
        }),
      );

      return { institution, consent_expires_at: expires_at, consent_days_remaining: days_remaining, accounts };
    }),
  );

  return { banks, account_count: accountCount };
}
