import { z, ZodError } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import type { GoCardlessContext } from "./context.js";
import {
  GoCardlessAuthError,
  GoCardlessBadRequestError,
  GoCardlessConsentExpiredError,
  GoCardlessRateLimitError,
  GoCardlessUpstreamError,
} from "./client.js";
import { ApiGet, CardBills, GetBalances, GetStatementAmount, ListTransactions, NoArgs } from "./schemas.js";
import { gocardlessStatus } from "./tools/status.js";
import { listAccounts } from "./tools/accounts.js";
import { getBalances } from "./tools/balances.js";
import { getStatementAmount } from "./tools/statementAmount.js";
import { listTransactions } from "./tools/transactions.js";
import { cardBills } from "./tools/cardBills.js";
import { apiGetEscape } from "./tools/generic.js";

export interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodTypeAny;
  invoke: (rawArgs: unknown) => Promise<unknown>;
}

export interface ToolListing {
  name: string;
  description: string;
  inputSchema: object;
}

function tool<TSchema extends z.ZodTypeAny>(def: {
  name: string;
  description: string;
  schema: TSchema;
  handler: (input: z.infer<TSchema>) => Promise<unknown>;
}): ToolDef {
  return {
    name: def.name,
    description: def.description,
    schema: def.schema,
    invoke: async (rawArgs) => def.handler(def.schema.parse(rawArgs ?? {})),
  };
}

/**
 * Build the read-only tool registry. Single-tenant, no write operations, no
 * bank-linking flow in v1 (consent is managed in Actual Budget under the shared
 * key). Balances/statement tools are cache-first to respect the ~4/account/day
 * rate cap shared with Actual.
 */
export function buildToolRegistry(ctx: GoCardlessContext): ToolDef[] {
  return [
    tool({
      name: "gocardless_status",
      description:
        "Health report. Shows the partner token (auto-managed) and, per linked bank, the consent status + expiry + days remaining. Flags consents needing re-link (done in Actual Budget) or expiring within 14 days. Start here if other tools report consent problems.",
      schema: NoArgs,
      handler: async () => gocardlessStatus(ctx),
    }),
    tool({
      name: "gocardless_list_accounts",
      description:
        "List every bank/card account already consented under the key (the ones Actual linked), grouped by bank, with account type (credit_card/current/savings), currency, masked IBAN, and per-bank consent expiry. Use each account_id with the balance tools.",
      schema: NoArgs,
      handler: async () => listAccounts(ctx),
    }),
    tool({
      name: "gocardless_get_balances",
      description:
        "All balance types for one account (from gocardless_list_accounts), each labelled with its meaning. For credit cards, 'closingBooked' is the statement balance / amount due. Cache-first (serves data as of a timestamp); pass force_refresh:true to fetch live (rate-limited).",
      schema: GetBalances,
      handler: async (input) => getBalances(ctx, input),
    }),
    tool({
      name: "gocardless_get_statement_amount",
      description:
        "For a credit card: the monthly statement amount due (= your payment, since you pay in full). Prefers the bank's closingBooked balance; if the bank omits it (most UK cards do), pass statement_day (the day of month the statement closes) and it reconstructs the amount from the statement cycle's transactions. statement_day is remembered per card. `method` reports which path was used. Cache-first; force_refresh:true fetches live (rate-limited).",
      schema: GetStatementAmount,
      handler: async (input) => getStatementAmount(ctx, input),
    }),
    tool({
      name: "gocardless_list_transactions",
      description:
        "Booked + pending transactions for an account over a date range (date_from/date_to YYYY-MM-DD; defaults to last 90 days). Each row is tagged booked|pending. Cache-first (rate-limited, ~4/account/day shared with Actual); force_refresh:true fetches live. Soft-capped at 500 rows (truncated flag).",
      schema: ListTransactions,
      handler: async (input) => listTransactions(ctx, input),
    }),
    tool({
      name: "gocardless_card_bills",
      description:
        "The reliable way to get exact credit-card bills: reads the credit-card Direct Debit payments off a current account (each DD = the exact statement balance paid). Sidesteps the facts that UK cards don't expose a statement balance and that statement dates fluctuate. Omit account_id to scan all current accounts. Groups per card; amounts are positive bills, newest first; flags possibly_multiple_cards when two cards share a payee (e.g. two Barclaycards). NOTE: these are bills already collected (last closed statement), not upcoming ones. Cache-first (rate-limited, shared with Actual).",
      schema: CardBills,
      handler: async (input) => cardBills(ctx, input),
    }),
    tool({
      name: "gocardless_api_get",
      description:
        "Escape hatch: GET any GoCardless /api/v2/* path. Bearer token injected automatically. Read-only. Note: hitting account data scopes here spends the ~4/account/day rate budget directly — prefer the typed tools.",
      schema: ApiGet,
      handler: async (input) => apiGetEscape(ctx, input),
    }),
  ];
}

export function describeTools(tools: ToolDef[]): ToolListing[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: zodToJsonSchema(t.schema, { target: "openApi3" }) as object,
  }));
}

export async function invokeToolAsMcpResult(
  tools: ToolDef[],
  name: string,
  rawArgs: unknown,
  logger: { error: (m: string) => void },
): Promise<{ content: { type: "text"; text: string }[]; isError?: true }> {
  const def = tools.find((t) => t.name === name);
  if (!def) return errorPayload(`Unknown tool: ${name}`);
  try {
    return successPayload(await def.invoke(rawArgs));
  } catch (err) {
    logger.error(`Tool ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
    return classifyError(err);
  }
}

function errorPayload(
  message: string,
  hint?: string,
): { content: { type: "text"; text: string }[]; isError: true } {
  const body: Record<string, string> = { error: message };
  if (hint) body.hint = hint;
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}

function successPayload(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function classifyError(err: unknown): { content: { type: "text"; text: string }[]; isError: true } {
  if (err instanceof GoCardlessConsentExpiredError) {
    return errorPayload(
      err.message,
      "Open Actual Budget and re-link this bank to refresh the 90-day consent, then retry. Run gocardless_status to see which banks need re-linking.",
    );
  }
  if (err instanceof GoCardlessAuthError) {
    return errorPayload(
      err.message,
      "Server credential problem. Verify GOCARDLESS_SECRET_ID / GOCARDLESS_SECRET_KEY are set correctly.",
    );
  }
  if (err instanceof GoCardlessRateLimitError) {
    return errorPayload(
      err.message,
      err.retryAfterSeconds
        ? `Daily per-account quota hit. Wait ${err.retryAfterSeconds}s, or use cached data (omit force_refresh).`
        : "Daily per-account quota (~4/day, shared with Actual) likely hit. Use cached data (omit force_refresh) or retry tomorrow.",
    );
  }
  if (err instanceof GoCardlessBadRequestError) return errorPayload(err.message);
  if (err instanceof GoCardlessUpstreamError) return errorPayload(err.message);
  if (err instanceof ZodError) {
    return errorPayload(
      "Invalid tool input: " +
        err.issues.map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`).join("; "),
    );
  }
  if (err instanceof Error) return errorPayload(err.message);
  return errorPayload(String(err));
}
