import type { GoCardlessConfig } from "../../src/core/config.js";
import type { GoCardlessContext } from "../../src/core/context.js";

import type { Env } from "./env.js";
import { KVTokenStore } from "./upstream/tokenStore.js";
import { KVResponseCache } from "./upstream/responseCache.js";
import { consoleLogger } from "./log.js";

function buildConfig(env: Env): GoCardlessConfig {
  return { secretId: env.GOCARDLESS_SECRET_ID, secretKey: env.GOCARDLESS_SECRET_KEY };
}

export function buildContext(env: Env): GoCardlessContext {
  return {
    config: buildConfig(env),
    tokenStore: new KVTokenStore(env.GC_KV),
    cache: new KVResponseCache(env.DATA_CACHE),
    logger: consoleLogger,
  };
}
