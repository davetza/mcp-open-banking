import { GoCardlessAuthError, peekTokenStatus } from "../client.js";
import type { GoCardlessContext } from "../context.js";
import {
  consentExpiry,
  getAgreement,
  getInstitutionName,
  isLinked,
  listRequisitions,
  type Requisition,
} from "../requisitions.js";

const EXPIRING_SOON_DAYS = 14;

/**
 * Health report. Surfaces the two independent clocks distinctly:
 *  - partner token (24h, auto-managed by this server — never needs the user)
 *  - per-bank consent (~90 days, re-linked in Actual Budget when expired)
 *
 * The shared key accumulates many stale/expired requisitions (years of Actual
 * re-links), so we report only the currently-LINKED banks (grouped, most-recent
 * consent per institution) plus a count of stale requisitions — not 40 actions.
 * Proactively flags consents expiring within 14 days.
 */
export async function gocardlessStatus(ctx: GoCardlessContext): Promise<{
  token_reachable: boolean;
  token: { has_token: boolean; access_expires_at: string | null };
  linked_banks: {
    institution: string;
    consent_expires_at: string | null;
    consent_days_remaining: number | null;
    expiring_soon: boolean;
    account_count: number;
  }[];
  stale_requisitions: number;
  action_required: string[];
}> {
  const tokenStatus = await peekTokenStatus(ctx);

  let requisitions: Requisition[];
  try {
    requisitions = await listRequisitions(ctx);
  } catch (err) {
    if (err instanceof GoCardlessAuthError) {
      return {
        token_reachable: false,
        token: { has_token: tokenStatus.has_token, access_expires_at: tokenStatus.access_expires_at },
        linked_banks: [],
        stale_requisitions: 0,
        action_required: [
          "GoCardless rejected the partner credentials. Verify GOCARDLESS_SECRET_ID/KEY are set correctly.",
        ],
      };
    }
    throw err;
  }

  const linked = requisitions.filter((r) => isLinked(r.status));
  const staleCount = requisitions.length - linked.length;

  // Most-recent linked requisition per institution.
  const byInst = new Map<string, Requisition>();
  for (const r of linked) {
    const cur = byInst.get(r.institution_id);
    if (!cur || new Date(r.created).getTime() > new Date(cur.created).getTime()) {
      byInst.set(r.institution_id, r);
    }
  }

  const actionRequired: string[] = [];
  const linkedBanks = await Promise.all(
    [...byInst.values()].map(async (req) => {
      const institution = await getInstitutionName(ctx, req.institution_id);
      const agreement = await getAgreement(ctx, req.agreement);
      const { expires_at, days_remaining } = consentExpiry(agreement);
      const expiringSoon = days_remaining !== null && days_remaining <= EXPIRING_SOON_DAYS;
      if (expiringSoon) {
        actionRequired.push(
          days_remaining !== null && days_remaining < 0
            ? `${institution} consent has expired — re-link in Actual Budget.`
            : `${institution} consent expires in ${days_remaining} day(s) — re-link in Actual Budget soon.`,
        );
      }
      // Count accounts across this institution's linked requisitions.
      const accountCount = new Set(
        linked.filter((r) => r.institution_id === req.institution_id).flatMap((r) => r.accounts ?? []),
      ).size;
      return {
        institution,
        consent_expires_at: expires_at,
        consent_days_remaining: days_remaining,
        expiring_soon: expiringSoon,
        account_count: accountCount,
      };
    }),
  );

  return {
    token_reachable: true,
    token: { has_token: tokenStatus.has_token, access_expires_at: tokenStatus.access_expires_at },
    linked_banks: linkedBanks,
    stale_requisitions: staleCount,
    action_required: actionRequired,
  };
}
