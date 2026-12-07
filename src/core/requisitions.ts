import { apiGet } from "./client.js";
import type { GoCardlessContext } from "./context.js";

/**
 * GoCardless requisition (a bank link / consent). In v1 we do NOT create these;
 * we read the ones already consented under the shared key (e.g. those Actual
 * Budget created). Each carries its own status + end-user-agreement clock.
 */
export interface Requisition {
  id: string;
  created: string;
  status: string; // CR | GC | UA | RJ | SA | GA | LN | SU | EX
  institution_id: string;
  agreement: string;
  reference: string;
  accounts: string[];
}

export interface EndUserAgreement {
  id: string;
  created: string;
  max_historical_days: number;
  access_valid_for_days: number;
  institution_id: string;
}

export interface AccountMeta {
  id: string;
  created?: string;
  last_accessed?: string;
  iban?: string;
  institution_id?: string;
  status?: string; // DISCOVERED | ERROR | EXPIRED | PROCESSING | READY | SUSPENDED
  owner_name?: string;
}

/** Human-readable mapping for GoCardless requisition status codes. */
export const REQUISITION_STATUS: Record<string, string> = {
  CR: "created",
  GC: "giving_consent",
  UA: "undergoing_authentication",
  RJ: "rejected",
  SA: "selecting_accounts",
  GA: "granting_access",
  LN: "linked",
  SU: "suspended",
  EX: "expired",
};

/** A requisition is healthy/usable only when fully linked. */
export function isLinked(status: string): boolean {
  return status === "LN";
}

/** EX/SU/RJ mean the user must re-link the bank (done in Actual for v1). */
export function needsRelink(status: string): boolean {
  return status === "EX" || status === "SU" || status === "RJ";
}

interface Paginated<T> {
  count: number;
  next: string | null;
  results: T[];
}

/** List requisitions (first page; personal use has only a handful). */
export async function listRequisitions(ctx: GoCardlessContext): Promise<Requisition[]> {
  const page = await apiGet<Paginated<Requisition>>(ctx, "/api/v2/requisitions/?limit=100");
  return Array.isArray(page.results) ? page.results : [];
}

/** Best-effort end-user agreement fetch (for the exact consent expiry date). */
export async function getAgreement(
  ctx: GoCardlessContext,
  agreementId: string,
): Promise<EndUserAgreement | null> {
  if (!agreementId) return null;
  try {
    return await apiGet<EndUserAgreement>(
      ctx,
      `/api/v2/agreements/enduser/${encodeURIComponent(agreementId)}/`,
    );
  } catch {
    return null;
  }
}

/** Account metadata (status/iban/institution). Not in the rate-limited data scope. */
export async function getAccountMeta(
  ctx: GoCardlessContext,
  accountId: string,
): Promise<AccountMeta> {
  return apiGet<AccountMeta>(
    ctx,
    `/api/v2/accounts/${encodeURIComponent(accountId)}/`,
    accountId,
  );
}

/** Best-effort institution display name (reference data; cached long). */
export async function getInstitutionName(
  ctx: GoCardlessContext,
  institutionId: string,
): Promise<string> {
  if (!institutionId) return "unknown";
  const cacheKey = `inst:${institutionId}`;
  const cached = await ctx.cache.get<{ name: string }>(cacheKey);
  if (cached) return cached.payload.name;
  try {
    const inst = await apiGet<{ id: string; name: string }>(
      ctx,
      `/api/v2/institutions/${encodeURIComponent(institutionId)}/`,
    );
    const name = inst.name ?? institutionId;
    await ctx.cache.put(cacheKey, { name }, 7 * 24 * 60 * 60);
    return name;
  } catch {
    return institutionId;
  }
}

/** Compute consent expiry from an agreement (created + access_valid_for_days). */
export function consentExpiry(agreement: EndUserAgreement | null): {
  expires_at: string | null;
  days_remaining: number | null;
} {
  if (!agreement) return { expires_at: null, days_remaining: null };
  const created = new Date(agreement.created).getTime();
  const expiresMs = created + agreement.access_valid_for_days * 24 * 60 * 60 * 1000;
  const daysRemaining = Math.floor((expiresMs - Date.now()) / (24 * 60 * 60 * 1000));
  return { expires_at: new Date(expiresMs).toISOString(), days_remaining: daysRemaining };
}
