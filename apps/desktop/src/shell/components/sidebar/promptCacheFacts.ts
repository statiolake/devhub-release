import type { PromptCacheWire } from "../../../ipc/appShell";
import type { RowFact } from "./rowDescription";

/** Below this share of its TTL left, the cache line is drawn in the waiting colour. */
const LOW_FRACTION = 0.2;

function ttl(seconds: number): string {
  return seconds % 3600 === 0
    ? `${seconds / 3600}h`
    : `${Math.round(seconds / 60)}m`;
}

/** Time left, at the precision a countdown wants: minutes, then seconds in the last one. */
export function timeLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    : `${minutes}m`;
}

export function tokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

/**
 * An Agent's prompt cache, as the line its tooltip draws, at `now`.
 *
 * Warm: how long until it goes cold, against its TTL, and how well it has
 * been used. Cold: what the next message will cost to cache again. Nothing at
 * all for an Agent with no cache to speak of.
 */
export function promptCacheFacts(
  cache: PromptCacheWire | undefined,
  now: number,
): RowFact[] {
  if (cache === undefined) return [];
  const stats = [
    cache.hitRatio === undefined
      ? undefined
      : `ヒット ${Math.round(cache.hitRatio * 100)}%`,
    `ミス ${cache.misses}`,
  ].filter((part): part is string => part !== undefined);
  const left = cache.expiresAt === undefined ? 0 : cache.expiresAt - now;
  if (left > 0) {
    const low = left < cache.ttlSeconds * 1000 * LOW_FRACTION;
    const lifetime = `TTL ${ttl(cache.ttlSeconds)}${cache.ttlKnown ? "" : "（推定）"}`;
    return [
      {
        icon: "checksPending",
        text: [
          `キャッシュ: 有効`,
          `残り ${timeLeft(left)}（${lifetime}）`,
          ...(cache.autoCompactAt === undefined
            ? []
            : [`${timeLeft(cache.autoCompactAt - now)} 後に Auto-compact`]),
          ...stats,
        ].join(" · "),
        spoken: `Prompt cache 有効、残り ${timeLeft(left)}`,
        style: "muted",
        tone: low ? "waiting" : "unknown",
      },
    ];
  }
  return [
    {
      icon: "checksPending",
      text: [
        "キャッシュ: 失効",
        cache.recacheTokens === undefined
          ? undefined
          : `次のメッセージで ${tokenCount(cache.recacheTokens)} トークンを再キャッシュ`,
        ...stats,
      ]
        .filter((part): part is string => part !== undefined)
        .join(" · "),
      spoken: "Prompt cache 失効",
      style: "muted",
      tone: "unknown",
    },
  ];
}
