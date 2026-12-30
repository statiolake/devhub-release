/** What an Agent uses: its context, its prompt cache and its plan's limits. */

import { timeCount, type TimeUnit } from "./amounts.js";

/**
 * The latest reset of the windows used up: the CLI cannot go on before every
 * one of them has reset. One whose reset has passed at `now` has started again
 * since, and stops nothing; with no `now` known, every one counts.
 */
export function usedUpReset(
  windows: readonly UsageWindow[] | undefined,
  now: number | undefined,
): number | undefined {
  let latest: number | undefined;
  for (const window of windows ?? []) {
    if (window.resetsAt === undefined) continue;
    if (!usedUpTo(window, USED_UP_PERCENT, now ?? -Infinity)) continue;
    if (latest === undefined || window.resetsAt > latest)
      latest = window.resetsAt;
  }
  return latest;
}

/**
 * Tokens and money, as far as the CLI reports them. An absent field is "not
 * reported", never zero.
 */
export interface Usage {
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  /** Of the context window, what the conversation fills now. */
  readonly contextTokens: number | undefined;
  readonly contextWindow: number | undefined;
  readonly costUsd: number | undefined;
  /** One entry per window, each as last reported. */
  readonly rateLimits: readonly UsageWindow[] | undefined;
  /**
   * The main conversation's. Absent until the first response that reports cache
   * tokens, and for a CLI that does not.
   */
  readonly promptCache?: PromptCache | undefined;
}

/**
 * What a turn spent, by its own report `usage`: what the cache gave is left
 * out. Undefined: it said nothing of what it took in or gave out. A goal's
 * budget is counted in it, so a CLI whose turns say it can hold a goal to one.
 */
export function tokensSpent(
  usage: Pick<Usage, "inputTokens" | "outputTokens"> | undefined,
): number | undefined {
  const { inputTokens, outputTokens } = usage ?? {};
  return inputTokens === undefined && outputTokens === undefined
    ? undefined
    : (inputTokens ?? 0) + (outputTokens ?? 0);
}

export const NO_USAGE: Usage = {
  inputTokens: undefined,
  outputTokens: undefined,
  cachedInputTokens: undefined,
  contextTokens: undefined,
  contextWindow: undefined,
  costUsd: undefined,
  rateLimits: undefined,
};

/**
 * DevHub's own estimate of a conversation's prompt cache
 * (`main/agent/conversation/claude/promptCache.ts` says why the CLI's cannot be
 * had).
 */
export interface PromptCache {
  /** How long the cached prefix lives after it was last read or written. */
  readonly ttlSeconds: number;
  /**
   * Whether it was read off the response (`cache_creation`'s
   * `ephemeral_5m`/`ephemeral_1h` split) rather than assumed.
   */
  readonly ttlKnown: boolean;
  /**
   * In ms since the epoch; `undefined` when the last response reported no cache
   * tokens at all.
   */
  readonly expiresAt: number | undefined;
  /** Over the session, 0..1. */
  readonly hitRatio: number | undefined;
  readonly requests: number;
  /** Requests that re-processed a prefix the cache should still have held. */
  readonly misses: number;
  /** Tokens the next request writes again if the cache is cold by then. */
  readonly recacheTokens: number | undefined;
  /**
   * When DevHub will compact the idle conversation before the cache goes cold
   * (`[agents] auto_compact_before_cache_expiry`). Main's, added to the
   * reading, never the adapter's.
   */
  readonly autoCompactAt?: number | undefined;
}

/**
 * When the last response that wrote or read the cache came: the start of its
 * TTL.
 */
export function promptCacheWrittenAt(
  cache: PromptCache | undefined,
): number | undefined {
  return cache?.expiresAt === undefined
    ? undefined
    : cache.expiresAt - cache.ttlSeconds * 1000;
}

/** In ms, 0 once it has gone cold. */
export function promptCacheLeft(
  { expiresAt }: Pick<PromptCache, "expiresAt">,
  now: number,
): number | undefined {
  return expiresAt === undefined ? undefined : Math.max(0, expiresAt - now);
}

export interface PlanLimitWindow {
  /**
   * Its name (`usageWindow`), or the CLI's own word for it. The window's
   * identity; what a rule needs to know of it is in the fields below, never
   * read off this.
   */
  readonly window: string;
  /**
   * What the window counts, where it is only a part of the plan's use: one
   * model's, one surface's, a pool of models'. Absent: it is the account's
   * own, and full it stops everything the account runs (`accountWindows`).
   */
  readonly of?: string;
  /**
   * As the CLI says it (Codex's `windowDurationMins`), or documents it
   * (Claude's `five_hour` and `seven_day`); absent when it does not.
   */
  readonly durationMinutes?: number | undefined;
}

export interface UsageWindow extends PlanLimitWindow {
  /** 0–100. */
  readonly usedPercent?: number | undefined;
  /** Epoch milliseconds. */
  readonly resetsAt?: number | undefined;
}

/** `seenAt`: when DevHub last read it (epoch ms). */
export interface SeenUsageWindow extends UsageWindow {
  readonly seenAt?: number;
}

/**
 * What a CLI's account said when DevHub asked it
 * (`main/shell/usageReaders.ts`). That the sign-in has no limits (an API key,
 * Bedrock) is an answer, not a failure.
 */
export type UsageReading =
  | {
      readonly kind: "windows";
      readonly windows: readonly UsageWindow[];
      /** This month's, when the account said. */
      readonly extraUsage?: ExtraUsage;
    }
  | { readonly kind: "no_plan_limits" };

/**
 * A Pro or Max plan's extra usage ("usage credits", `/usage-credits`), as
 * Claude's usage endpoint (`GET /api/oauth/usage`, through `get_usage`'s
 * `rate_limits.extra_usage`) says it: what Claude Code spends by itself,
 * with no API key, once the plan's 5-hour or weekly limit is hit, up to the
 * monthly spend limit the person set. Amounts are in minor units of
 * `currency` (cents for USD), as the endpoint sends them.
 */
export interface ExtraUsage {
  /** false while extra usage cannot cover sends: off, out of balance, or at the limit. */
  readonly enabled: boolean;
  /** The monthly spend limit; undefined: none set (unlimited) or not said. */
  readonly monthlyLimit?: number | undefined;
  /** Spent this month. */
  readonly used?: number | undefined;
  /** 0–100 (above 100 once over), as the endpoint says it. */
  readonly utilization?: number | undefined;
  /** `USD`; undefined: not said (taken as USD). */
  readonly currency?: string | undefined;
}

export function extraUsageRemaining(extra: ExtraUsage): number | undefined {
  if (extra.monthlyLimit === undefined || extra.used === undefined)
    return undefined;
  return Math.max(0, extra.monthlyLimit - extra.used);
}

export function extraUsageRemains(extra: ExtraUsage | undefined): boolean {
  if (extra === undefined || !extra.enabled) return false;
  const remaining = extraUsageRemaining(extra);
  return remaining === undefined || remaining > 0;
}

export const FIVE_HOUR_MINUTES = 5 * 60;
export const WEEK_MINUTES = 7 * 24 * 60;

export const USED_UP_PERCENT = 100;

export type PlanWindow = "weekly" | "five-hour";

const PLAN_WINDOWS: Readonly<Record<PlanWindow, number>> = {
  weekly: WEEK_MINUTES,
  "five-hour": FIVE_HOUR_MINUTES,
};

/** Undefined: one of another length. */
export function planWindowOf(
  window: Pick<PlanLimitWindow, "durationMinutes">,
): PlanWindow | undefined {
  return (Object.keys(PLAN_WINDOWS) as PlanWindow[]).find(
    (which) => PLAN_WINDOWS[which] === window.durationMinutes,
  );
}

export function planWindowName(which: PlanWindow): string {
  return usageWindowWords(usageWindow(PLAN_WINDOWS[which]));
}

/**
 * Every decoder names a window by this: by its length in minutes, or by the
 * CLI's word for it where the CLI gives no length, and by what it counts, when
 * that is not all of the account's use (`5-hour`, `7-day Opus`).
 */
export function usageWindow(
  length: number | string | undefined,
  of?: string,
): PlanLimitWindow {
  const long = typeof length === "number" ? lengthName(length) : length;
  return {
    window: [long, of].filter((part) => part !== undefined).join(" "),
    ...(typeof length === "number" ? { durationMinutes: length } : {}),
    ...(of === undefined ? {} : { of }),
  };
}

/** Which window a reading is of, without the reading. */
export function planLimitWindow({
  window,
  durationMinutes,
  of,
}: PlanLimitWindow): PlanLimitWindow {
  return {
    window,
    ...(durationMinutes === undefined ? {} : { durationMinutes }),
    ...(of === undefined ? {} : { of }),
  };
}

function lengthName(minutes: number): string {
  const { count, unit } = lengthIn(minutes);
  return `${String(count)}-${unit}`;
}

/** In the largest unit it is a whole number of. */
function lengthIn(minutes: number): {
  readonly count: number;
  readonly unit: Exclude<TimeUnit, "second">;
} {
  if (minutes % 1440 === 0) return { count: minutes / 1440, unit: "day" };
  if (minutes % 60 === 0) return { count: minutes / 60, unit: "hour" };
  return { count: minutes, unit: "minute" };
}

/**
 * The account's own windows: one that counts a part of its use (a model's week,
 * a pool of models) stops only that part when full. The one reading for whether
 * a profile can start a session, whether Claude's Agents move to another
 * account or the API, and whether the orchestrator saves.
 */
export function accountWindows<T extends Pick<PlanLimitWindow, "of">>(
  windows: readonly T[] | undefined,
): readonly T[] {
  return (windows ?? []).filter((window) => window.of === undefined);
}

/** Where the CLI's word is none of the person's. */
const WINDOW_OF = {
  "overage-included": "Extra usage 込み",
  "OAuth apps": "OAuth アプリ",
} as const;

export type WordedWindow = keyof typeof WINDOW_OF;

const windowOf = (of: string): string =>
  Object.hasOwn(WINDOW_OF, of) ? WINDOW_OF[of as WordedWindow] : of;

/**
 * `5-hour` → `5 時間枠`, `7-day Opus` → `週間枠（Opus）`. The name itself is
 * `devhub --tell`'s; one whose length the CLI does not say is shown by it.
 */
export function usageWindowWords({
  window,
  durationMinutes,
  of,
}: PlanLimitWindow): string {
  if (durationMinutes === undefined) return window;
  const { count, unit } = lengthIn(durationMinutes);
  const span =
    durationMinutes === WEEK_MINUTES ? "週間" : timeCount(count, unit);
  return `${span}枠${of === undefined ? "" : `（${windowOf(of)}）`}`;
}

/** `estimate`: DevHub's own reckoning, not the CLI's word. */
export function usageShareWords(
  percent: number | undefined,
  { estimate = false }: { readonly estimate?: boolean } = {},
): string {
  return percent === undefined
    ? "不明"
    : `${estimate ? "~" : ""}${String(Math.round(percent))}%`;
}

export function percentLeft(
  usedPercent: number | undefined,
): number | undefined {
  return usedPercent === undefined ? undefined : Math.max(0, 100 - usedPercent);
}

/** Of an API key, Bedrock. */
export const NO_PLAN_LIMITS = "使用上限なし";

/** It has started again since. */
export function hasReset(
  one: { readonly resetsAt?: number | undefined },
  now: number,
): boolean {
  return one.resetsAt !== undefined && one.resetsAt <= now;
}

/** In the period it is in at `now`. */
export function usedUpTo<
  W extends Pick<UsageWindow, "usedPercent" | "resetsAt">,
>(
  window: W,
  threshold: number,
  now: number,
): window is W & { readonly usedPercent: number } {
  return (
    window.usedPercent !== undefined &&
    window.usedPercent >= threshold &&
    !hasReset(window, now)
  );
}

/**
 * What a window's last reading says of it at `now`. Every readout goes by this,
 * so none says a limit is on after it is over.
 */
export function windowAt(
  one: Pick<UsageWindow, "usedPercent" | "resetsAt">,
  now: number,
): Pick<UsageWindow, "usedPercent" | "resetsAt"> & { readonly reset: boolean } {
  return hasReset(one, now)
    ? { reset: true, usedPercent: 0, resetsAt: undefined }
    : { reset: false, usedPercent: one.usedPercent, resetsAt: one.resetsAt };
}

/**
 * A window `reported` leaves out stays as last seen: a report that leaves one
 * out has not said it cleared.
 */
export function withRateLimits(
  known: readonly UsageWindow[] | undefined,
  reported: readonly UsageWindow[],
): readonly UsageWindow[] {
  const byName = new Map((known ?? []).map((one) => [one.window, one]));
  for (const one of reported) byName.set(one.window, one);
  return [...byName.values()];
}

/**
 * How far apart two resets of one window may be said. The sources do not say
 * one reset the same way: Claude's usage endpoint answers `14:59:59.559705`,
 * with a fraction that differs from one request to the next, and its stream's
 * `rate_limit_event` whole seconds, `15:00:00`. Compared exactly, the reading
 * that said it latest would hold the window until it reset. Two windows of one
 * limit are hours apart.
 */
export const SAME_RESET_MS = 10 * 60_000;

export function sameWindow(next: UsageWindow, current: UsageWindow): boolean {
  return (
    next.resetsAt !== undefined &&
    current.resetsAt !== undefined &&
    Math.abs(next.resetsAt - current.resetsAt) <= SAME_RESET_MS
  );
}

/**
 * Whether `next` is the later reading of a window. That is by what they say and
 * not by when they came, since a conversation replays its journal when DevHub
 * starts: a later window resets later, and within one usage only grows. A
 * reading that does not say when it resets cannot be compared, and then the one
 * that came last wins.
 */
export function supersedes(next: UsageWindow, current: UsageWindow): boolean {
  if (next.resetsAt === undefined || current.resetsAt === undefined) {
    return true;
  }
  if (!sameWindow(next, current)) {
    return next.resetsAt > current.resetsAt;
  }
  return (next.usedPercent ?? 0) >= (current.usedPercent ?? 0);
}

/** 0–100; undefined: the CLI has not said. */
export function contextPercent(
  usage: Pick<Usage, "contextTokens" | "contextWindow">,
): number | undefined {
  return usage.contextTokens !== undefined &&
    usage.contextWindow !== undefined &&
    usage.contextWindow > 0
    ? Math.round((usage.contextTokens / usage.contextWindow) * 100)
    : undefined;
}
