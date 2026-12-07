import type { Logger } from "../../src/core/log.js";

/** Workers logger writes to console; picked up by `wrangler tail`. */
export const consoleLogger: Logger = {
  info: (m) => console.log(`[gocardless-mcp info] ${m}`),
  warn: (m) => console.warn(`[gocardless-mcp warn] ${m}`),
  error: (m) => console.error(`[gocardless-mcp error] ${m}`),
};
