/**
 * Transport-agnostic logger interface. The Worker impl writes to console.log
 * (picked up by `wrangler tail`). Never log secrets, tokens, or balance data.
 */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}
