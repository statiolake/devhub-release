import { MINUTE_MS } from "../../../model/clock";
import { formatRate } from "../../../model/tokenFigures";
import type { PromptCacheWire } from "../../../ipc/appShell";
import { timeLength, tokenCount } from "../../../model/amounts";
import { promptCacheLeft } from "../../../model/usage";
import type { RowFact } from "./rowDescription";

const LOW_FRACTION = 0.2;

/** Never less than there is, in minutes until the last one. */
export function timeLeft(ms: number): string {
  const unit = ms <= MINUTE_MS ? 1_000 : MINUTE_MS;
  return timeLength(Math.ceil(ms / unit) * unit);
}

export function promptCacheFacts(
  cache: PromptCacheWire | undefined,
  now: number,
): RowFact[] {
  if (cache === undefined) return [];
  const stats = [
    cache.hitRatio === undefined
      ? undefined
      : `ヒット ${formatRate(cache.hitRatio)}`,
    `ミス ${cache.misses}`,
  ].filter((part): part is string => part !== undefined);
  const left = promptCacheLeft(cache, now) ?? 0;
  if (left > 0) {
    const low = left < cache.ttlSeconds * 1000 * LOW_FRACTION;
    const lifetime = `TTL ${timeLength(cache.ttlSeconds * 1000)}${cache.ttlKnown ? "" : "（推定）"}`;
    return [
      {
        icon: "checksPending",
        text: [
          `キャッシュ: 有効`,
          `残り ${timeLeft(left)}（${lifetime}）`,
          ...(cache.autoCompactAt === undefined
            ? []
            : [`${timeLeft(cache.autoCompactAt - now)}後に Auto-compact`]),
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
