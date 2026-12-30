import type { Usage } from "./usage.js";
import type { PromptCache } from "./usage.js";

export const aPromptCache = (over: Partial<PromptCache> = {}): PromptCache => ({
  ttlSeconds: 300,
  ttlKnown: true,
  expiresAt: 400_000,
  hitRatio: undefined,
  requests: 1,
  misses: 0,
  recacheTokens: undefined,
  ...over,
});

export const aUsage = (over: Partial<Usage> = {}): Usage => ({
  inputTokens: undefined,
  outputTokens: undefined,
  cachedInputTokens: undefined,
  contextTokens: undefined,
  contextWindow: undefined,
  costUsd: undefined,
  rateLimits: undefined,
  ...over,
});
