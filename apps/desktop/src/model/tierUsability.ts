/**
 * Whether a profile can start a session now, for `[orchestrator.tiers]`
 * (`pickTierProfile`), from what DevHub already knows of its provider:
 *
 * - its start problem (the CLI not found, the profile not resolvable);
 * - the usage reader's note that the CLI is not on this Mac;
 * - a usage window at or over `threshold` percent, until its reset — the
 *   Task Manager's readings (Claude's 5-hour and weekly windows from
 *   `get_usage` and the stream's `rate_limit_event`; Codex's primary and
 *   secondary from `account/rateLimits/updated` and its reader);
 * - an agent of that provider stopped at a usage limit, until the resume
 *   DevHub scheduled for it (`limitResume.ts`).
 *
 * With Claude's API backend on (`viaApi`, `[claude] api_switch` with a key
 * source named), Claude's subscription windows and limit stops do not make it
 * unusable: a session that would meet them runs on the Agent SDK backend with
 * the API key instead (`main/agent/claudeBilling.ts`). Its start problems
 * still do.
 *
 * While Claude's extra usage remains (`extraUsageRemains`: enabled, and
 * under its monthly limit if one is set, as the usage endpoint last said),
 * a full window does not make Claude unusable either: Claude Code goes on,
 * past the plan's limit, on extra usage by itself. A limit stop still does:
 * it says extra usage did not cover that turn.
 */

import type { Unusable } from "./orchestratorSettings.js";

export interface UsabilityFacts {
  readonly provider: string;
  /** Why the profile cannot be started here; undefined: it can. */
  readonly problem?: string;
  readonly cliNotFound?: boolean;
  readonly windows?: readonly {
    readonly window: string;
    readonly usedPercent?: number;
    readonly resetsAt?: number;
  }[];
  /** When each agent of this provider stopped at a limit resumes. */
  readonly limitStops?: readonly number[];
  readonly threshold: number;
  readonly now: number;
  /** The provider runs on API billing where its subscription is out (Claude's fallback). */
  readonly viaApi?: boolean;
  /** Claude's extra usage covers what the plan's windows do not. */
  readonly extraUsageRemains?: boolean;
}

export function unusableFrom(facts: UsabilityFacts): Unusable | undefined {
  const { provider, now } = facts;
  if (facts.problem !== undefined) return { provider, why: facts.problem };
  if (facts.cliNotFound === true)
    return { provider, why: "its CLI is not installed" };
  if (facts.viaApi === true) return undefined;
  for (const window of facts.extraUsageRemains === true
    ? []
    : (facts.windows ?? []))
    if (
      window.usedPercent !== undefined &&
      window.usedPercent >= facts.threshold &&
      (window.resetsAt === undefined || window.resetsAt > now)
    )
      return {
        provider,
        why: `${window.window} ${String(Math.round(window.usedPercent))}%`,
        ...(window.resetsAt === undefined ? {} : { until: window.resetsAt }),
      };
  const stops = (facts.limitStops ?? []).filter((at) => at > now);
  if (stops.length > 0)
    return {
      provider,
      why: "a usage limit was hit",
      until: Math.max(...stops),
    };
  return undefined;
}

/** The profiles the person's pickers and menus offer: never a hidden one. */
export function offeredProfiles<T extends { readonly hidden?: boolean }>(
  profiles: readonly T[],
): readonly T[] {
  return profiles.filter((profile) => profile.hidden !== true);
}
