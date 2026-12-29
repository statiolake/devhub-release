/**
 * What an Agent uses: its context and its prompt cache, and the limits of the
 * plan it runs on, as its CLI or a reader of the plan's says them.
 */

/**
 * The reset of the window a usage limit stopped the CLI at, from the windows
 * it reports: one that is used up (100%). With more than one, the latest
 * reset, since the CLI cannot go on before every one of them has reset. One
 * whose reset has passed at `now` has started again since, and stops nothing;
 * with no `now` known, every one counts.
 */
export function usedUpReset(
  windows: readonly UsageWindow[] | undefined,
  now: number | undefined,
): number | undefined {
  let latest: number | undefined;
  for (const window of windows ?? []) {
    if (window.resetsAt === undefined) continue;
    if (!usedUpTo(window, 100, now ?? -Infinity)) continue;
    if (latest === undefined || window.resetsAt > latest)
      latest = window.resetsAt;
  }
  return latest;
}

/**
 * Tokens and money, as far as the CLI reports them. Every field is optional
 * because neither CLI reports all of them; an absent field is "not reported",
 * never zero.
 */
export interface Usage {
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  /** How much of the context window the conversation fills now. */
  readonly contextTokens: number | undefined;
  readonly contextWindow: number | undefined;
  readonly costUsd: number | undefined;
  /**
   * Every rate-limit window the CLI has reported — Claude's five-hour,
   * seven-day and per-model weeks, whichever the plan has, Codex's primary
   * and secondary — one entry per window, each as last reported.
   */
  readonly rateLimits: readonly UsageWindow[] | undefined;
  /**
   * The main conversation's prompt cache, as DevHub works it out from the
   * cache token counts of each API response. Absent until the first response
   * that reports them, and for a CLI that does not.
   */
  readonly promptCache?: PromptCache | undefined;
}

/** Nothing reported. */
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
 * A conversation's prompt cache: when it goes cold and how well it is used.
 *
 * Claude Code computes the same statistics for its status line
 * (`prompt_cache`, v2.1.251+), but a status line never runs in the `-p`
 * stream-json mode DevHub drives, so DevHub derives them itself from each
 * main-conversation response's `usage` — an estimate of the same thing,
 * computed the same way (see `main/agent/conversation/claude/promptCache.ts`).
 */
export interface PromptCache {
  /** How long the cached prefix lives after it was last read or written. */
  readonly ttlSeconds: number;
  /**
   * Whether the TTL was read off the response (`cache_creation`'s
   * `ephemeral_5m`/`ephemeral_1h` split) rather than assumed.
   */
  readonly ttlKnown: boolean;
  /**
   * When the cached prefix goes cold, in ms since the epoch; `undefined`
   * when the last response reported no cache tokens at all.
   */
  readonly expiresAt: number | undefined;
  /** Cache reads over all input tokens this session, 0..1. */
  readonly hitRatio: number | undefined;
  readonly requests: number;
  /** Requests that re-processed a prefix the cache should still have held. */
  readonly misses: number;
  /** Tokens the next request writes again if the cache is cold by then. */
  readonly recacheTokens: number | undefined;
  /**
   * When DevHub will compact the idle conversation before the cache goes
   * cold (`[agents] auto_compact_before_cache_expiry`); absent when it will
   * not. Main's, added to the reading, never the adapter's.
   */
  readonly autoCompactAt?: number | undefined;
}

/**
 * When the last response that wrote or read the cache came, in ms since the
 * epoch (the start of its TTL: `expiresAt` less `ttlSeconds`); undefined
 * while no response has, or the last one reported no cache tokens.
 */
export function promptCacheWrittenAt(
  cache: PromptCache | undefined,
): number | undefined {
  return cache?.expiresAt === undefined
    ? undefined
    : cache.expiresAt - cache.ttlSeconds * 1000;
}

/**
 * How long the cached prefix still lives at `now`, in ms: 0 once it has gone
 * cold. Undefined: there is none (`PromptCache.expiresAt`).
 */
export function promptCacheLeft(
  { expiresAt }: Pick<PromptCache, "expiresAt">,
  now: number,
): number | undefined {
  return expiresAt === undefined ? undefined : Math.max(0, expiresAt - now);
}

/** Which window of a plan's limits is meant (`usageWindow` makes one). */
export interface PlanLimitWindow {
  /**
   * Which window, by name (`usageWindow`): `5-hour`, `7-day Opus`, or the
   * CLI's own word for it. The window's identity; what a rule needs to know of
   * it is in the fields below, never read off this.
   */
  readonly window: string;
  /**
   * What the window counts, where it is only a part of the plan's use: one
   * model's, one surface's, a pool of models'. Absent: it is the account's
   * own, and full it stops everything the account runs (`accountWindows`).
   */
  readonly of?: string;
  /**
   * How long the window is, in minutes, as the CLI says it where it is
   * decoded (Codex's `windowDurationMins`, the documented length of Claude's
   * `five_hour` and `seven_day`); absent when the CLI does not say.
   */
  readonly durationMinutes?: number | undefined;
}

/** One window of a plan's limits and how much of it is used, as last read. */
export interface UsageWindow extends PlanLimitWindow {
  /** 0–100. */
  readonly usedPercent?: number | undefined;
  /** Epoch milliseconds. */
  readonly resetsAt?: number | undefined;
}

/** A window with when DevHub last read it (epoch ms). */
export interface SeenUsageWindow extends UsageWindow {
  readonly seenAt?: number;
}

/**
 * What a CLI's account said of its plan's limits when DevHub asked it
 * (`main/shell/usageReaders.ts`): the windows it has, or that the sign-in has
 * none — an API key, Bedrock — which is an answer, not a failure.
 */
export type UsageReading =
  | {
      readonly kind: "windows";
      readonly windows: readonly UsageWindow[];
      /** The plan's extra usage this month, when the account said (Claude's `get_usage`). */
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

/** What is left under the monthly limit, in minor units; undefined: no limit, or not known. */
export function extraUsageRemaining(extra: ExtraUsage): number | undefined {
  if (extra.monthlyLimit === undefined || extra.used === undefined)
    return undefined;
  return Math.max(0, extra.monthlyLimit - extra.used);
}

/**
 * Whether Claude Code would go on, on extra usage, past the plan's limit:
 * it is enabled and, with a limit, some of it is left.
 */
export function extraUsageRemains(extra: ExtraUsage | undefined): boolean {
  if (extra === undefined || !extra.enabled) return false;
  const remaining = extraUsageRemaining(extra);
  return remaining === undefined || remaining > 0;
}

/** The lengths of the windows a rule asks for by their length. */
export const FIVE_HOUR_MINUTES = 5 * 60;
export const WEEK_MINUTES = 7 * 24 * 60;

/** The two windows a plan's account runs out of. */
export type PlanWindow = "weekly" | "five-hour";

const PLAN_WINDOWS: Readonly<Record<PlanWindow, number>> = {
  weekly: WEEK_MINUTES,
  "five-hour": FIVE_HOUR_MINUTES,
};

/** Which of the two `window` is; undefined: one of another length. */
export function planWindowOf(
  window: Pick<PlanLimitWindow, "durationMinutes">,
): PlanWindow | undefined {
  return (Object.keys(PLAN_WINDOWS) as PlanWindow[]).find(
    (which) => PLAN_WINDOWS[which] === window.durationMinutes,
  );
}

/** The one of the two as the person reads it: 「週間枠」. */
export function planWindowName(which: PlanWindow): string {
  return usageWindowWords(usageWindow(PLAN_WINDOWS[which]));
}

/**
 * Which window one is, as every decoder says it: by its length in minutes, or
 * by the CLI's word for it where the CLI gives no length, and by what it
 * counts, when that is not all of the account's use. Its name comes of those:
 * `5-hour`, `7-day`, `90-minute`, `7-day Opus`.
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

/** A length in the largest unit it is a whole number of. */
function lengthIn(minutes: number): {
  readonly count: number;
  readonly unit: keyof typeof LENGTH_UNITS;
} {
  if (minutes % 1440 === 0) return { count: minutes / 1440, unit: "day" };
  if (minutes % 60 === 0) return { count: minutes / 60, unit: "hour" };
  return { count: minutes, unit: "minute" };
}

/** The units a window's length is said in, each in the person's word. */
const LENGTH_UNITS = { minute: "分", hour: "時間", day: "日" } as const;

/**
 * The windows that say whether a CLI's account runs short: the account's own.
 * One that counts a part of its use (a model's week, a pool of models) stops
 * only that part when full. The one reading for whether a profile can start a
 * session, whether Claude's Agents move to another account or the API, and
 * whether the orchestrator saves.
 */
export function accountWindows<T extends Pick<PlanLimitWindow, "of">>(
  windows: readonly T[] | undefined,
): readonly T[] {
  return (windows ?? []).filter((window) => window.of === undefined);
}

/** What a window counts, where the CLI's word for it is none of the person's. */
const WINDOW_OF = {
  "overage-included": "Extra usage 込み",
  "OAuth apps": "OAuth アプリ",
} as const;

/** A part of an account's use DevHub has words of its own for (`WINDOW_OF`). */
export type WordedWindow = keyof typeof WINDOW_OF;

const windowOf = (of: string): string =>
  Object.hasOwn(WINDOW_OF, of) ? WINDOW_OF[of as WordedWindow] : of;

/**
 * A window as the person reads it, everywhere they do: `5-hour` →
 * `5 時間枠`, `7-day Opus` → `週間枠（Opus）`. The name itself is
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
    durationMinutes === WEEK_MINUTES
      ? "週間"
      : `${String(count)} ${LENGTH_UNITS[unit]}`;
  return `${span}枠${of === undefined ? "" : `（${windowOf(of)}）`}`;
}

/** A share of a window as the person reads it, used or left: `42%`; `estimate`: DevHub's own reckoning, not the CLI's word. */
export function usageShareWords(
  percent: number | undefined,
  { estimate = false }: { readonly estimate?: boolean } = {},
): string {
  return percent === undefined
    ? "不明"
    : `${estimate ? "~" : ""}${String(Math.round(percent))}%`;
}

/** How much of a window is left of what is used of it. */
export function percentLeft(
  usedPercent: number | undefined,
): number | undefined {
  return usedPercent === undefined ? undefined : Math.max(0, 100 - usedPercent);
}

/** The person's words for a sign-in whose plan has no windows (an API key, Bedrock). */
export const NO_PLAN_LIMITS = "使用上限なし";

/** Whether a window's reset has passed at `now`: it has started again since. */
export function hasReset(
  one: { readonly resetsAt?: number | undefined },
  now: number,
): boolean {
  return one.resetsAt !== undefined && one.resetsAt <= now;
}

/** Whether as much as `threshold` percent of a window is used in the period it is in at `now`. */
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
 * What a window's last reading says of it at `now`: one whose reset has
 * passed has started again since, so nothing of it is used and that reset is
 * no longer ahead. Every readout goes by this, so none says a limit is on
 * after it is over.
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
 * The windows known after a report: each window the report names replaces
 * the one of the same name, and a window it does not name stays as last seen
 * — a report that leaves a window out has not said it cleared.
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
 * How far apart two resets of one window may be said (see the top of this
 * file): far more than any source's rounding, far less than a window.
 */
export const SAME_RESET_MS = 10 * 60_000;

/** Two readings whose resets are within `SAME_RESET_MS`: one window. */
export function sameWindow(next: UsageWindow, current: UsageWindow): boolean {
  return (
    next.resetsAt !== undefined &&
    current.resetsAt !== undefined &&
    Math.abs(next.resetsAt - current.resetsAt) <= SAME_RESET_MS
  );
}

/** Whether `next` is the later reading of a window (`shell/usageLimits.ts`, "Which reading"). */
export function supersedes(next: UsageWindow, current: UsageWindow): boolean {
  if (next.resetsAt === undefined || current.resetsAt === undefined) {
    return true;
  }
  if (!sameWindow(next, current)) {
    return next.resetsAt > current.resetsAt;
  }
  return (next.usedPercent ?? 0) >= (current.usedPercent ?? 0);
}

/** How full the context window is, when the CLI has said: 0–100, or undefined. */
export function contextPercent(
  usage: Pick<Usage, "contextTokens" | "contextWindow">,
): number | undefined {
  return usage.contextTokens !== undefined &&
    usage.contextWindow !== undefined &&
    usage.contextWindow > 0
    ? Math.round((usage.contextTokens / usage.contextWindow) * 100)
    : undefined;
}
