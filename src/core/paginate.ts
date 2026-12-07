/**
 * Soft row-cap helper for list responses. GoCardless returns all matching rows
 * in one response (bounded by the date range), so no pagination machinery is
 * needed — but we still want a row cap with a truncation flag so the model gets
 * a clear signal when output is cut.
 */
export interface CapOptions {
  /** Soft row cap. Default 500. Sets truncated=true if reached. */
  maxResults?: number;
}

export interface CappedResult<TItem> {
  items: TItem[];
  truncated: boolean;
}

const DEFAULT_MAX_RESULTS = 500;

export function applyCap<T>(items: T[], opts: CapOptions = {}): CappedResult<T> {
  const cap = opts.maxResults ?? DEFAULT_MAX_RESULTS;
  if (items.length <= cap) return { items, truncated: false };
  return { items: items.slice(0, cap), truncated: true };
}
