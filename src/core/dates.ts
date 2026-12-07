/** Days in a given month. monthIndex0 is 0-11. Year-aware (Feb). */
function daysInMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

/**
 * The most recent statement closing date on or before `today`, given the
 * day-of-month a card's statement closes. Clamps to month length, so a
 * statementDay of 31 resolves to the last day of a shorter month. Returns a
 * Date at UTC midnight.
 */
export function lastStatementClosingDate(statementDay: number, today: Date): Date {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const dayOfMonth = today.getUTCDate();

  const clampedThis = Math.min(statementDay, daysInMonth(y, m));
  if (clampedThis <= dayOfMonth) {
    return new Date(Date.UTC(y, m, clampedThis));
  }
  const pm = m === 0 ? 11 : m - 1;
  const py = m === 0 ? y - 1 : y;
  return new Date(Date.UTC(py, pm, Math.min(statementDay, daysInMonth(py, pm))));
}

/** YYYY-MM-DD (UTC) — the format GoCardless date_from/date_to expect. */
export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Matches YYYY-MM-DD. */
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
