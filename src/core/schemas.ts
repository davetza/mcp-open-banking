import { z } from "zod";

import { ISO_DATE_RE } from "./dates.js";

/** GoCardless account UUID (from gocardless_list_accounts). */
const AccountId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "Account id must contain only A-Z, 0-9, '_', '-'.");

const ISODate = z.string().regex(ISO_DATE_RE, "Date must be YYYY-MM-DD.");

export const NoArgs = z.object({}).strict();

const ForceRefresh = z
  .boolean()
  .optional()
  .describe(
    "Bypass the cache and fetch live from the bank. Rate-limited (~4 live data fetches per account per day, shared with Actual's sync). Omit to serve cached data when fresh.",
  );

export const GetBalances = z
  .object({
    account_id: AccountId.describe("GoCardless account id (from gocardless_list_accounts)."),
    force_refresh: ForceRefresh,
  })
  .strict();

export const GetStatementAmount = z
  .object({
    account_id: AccountId.describe(
      "GoCardless credit-card account id (from gocardless_list_accounts).",
    ),
    statement_day: z
      .number()
      .int()
      .min(1)
      .max(31)
      .optional()
      .describe(
        "Day of the month this card's statement closes (1-31). Required to compute the amount due when the bank doesn't return a closingBooked balance. Remembered per card after the first call.",
      ),
    force_refresh: ForceRefresh,
  })
  .strict();

export const ListTransactions = z
  .object({
    account_id: AccountId.describe("GoCardless account id (from gocardless_list_accounts)."),
    date_from: ISODate.optional().describe(
      "Start date YYYY-MM-DD (inclusive). Defaults to ~90 days ago.",
    ),
    date_to: ISODate.optional().describe("End date YYYY-MM-DD (inclusive)."),
    max_results: z
      .number()
      .int()
      .min(1)
      .max(2000)
      .optional()
      .describe("Soft row cap; default 500. Response sets truncated=true if hit."),
    force_refresh: ForceRefresh,
  })
  .strict();

export const CardBills = z
  .object({
    account_id: AccountId.optional().describe(
      "Current account to read credit-card Direct Debits from (e.g. the account your cards are paid from). Omit to scan all current accounts.",
    ),
    months: z
      .number()
      .int()
      .min(1)
      .max(24)
      .optional()
      .describe("How many months of history to scan (default 6). The bank may return fewer."),
    force_refresh: ForceRefresh,
  })
  .strict();

export const ApiGet = z
  .object({
    path: z
      .string()
      .regex(
        /^\/[A-Za-z0-9_\-./?=&,%]+$/,
        "Path must start with '/' and contain only URL-safe characters.",
      )
      .refine((p) => !p.split(/[?#]/, 1)[0].split("/").includes(".."), {
        message: "Path must not contain '..' segments.",
      })
      .refine((p) => !p.startsWith("//"), { message: "Path must not start with '//'." })
      .refine((p) => !/%2e%2e/i.test(p), {
        message: "Path must not contain percent-encoded '..' segments.",
      })
      .describe(
        "GoCardless API path with leading slash, e.g. '/api/v2/accounts/{id}/balances/'. The Bearer token is injected automatically. Read-only (GET).",
      ),
  })
  .strict();

export type GetBalancesInput = z.infer<typeof GetBalances>;
export type GetStatementAmountInput = z.infer<typeof GetStatementAmount>;
export type ListTransactionsInput = z.infer<typeof ListTransactions>;
export type CardBillsInput = z.infer<typeof CardBills>;
export type ApiGetInput = z.infer<typeof ApiGet>;
