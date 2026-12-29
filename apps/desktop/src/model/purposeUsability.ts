/**
 * Whether a profile can start a session now, for `[orchestrator.purposes]`
 * (`pickPurposeProfile`), from what DevHub already knows of its provider:
 *
 * - its start problem (the CLI not found, the profile not resolvable);
 * - the usage reader's note that the CLI is not on this Mac;
 * - a usage window at or over `threshold` percent, until its reset — the
 *   Task Manager's readings (Claude's 5-hour and weekly windows from
 *   `get_usage` and the stream's `rate_limit_event`; Codex's primary and
 *   secondary from `account/rateLimits/updated` and its reader);
 * - an agent of that provider stopped at a usage limit, until the limit is
 *   over (`limitOverAt`), whether or not DevHub goes on with it by itself;
 * - an agent of that provider stopped because its provider says it is not
 *   signed in (`AgentStop` `sign_in`), while it stands: a condition of the
 *   CLI as the limit is, so a member started afresh on it (「閉じて開き直す」)
 *   would stop the same way. A turn that failed for another reason is that
 *   turn's, not the CLI's: it makes nothing unusable.
 *
 * Subscriptions come before pay-per-use. `pickPurposeProfile` asks in two
 * passes over the whole chain: first `subscription`, where only the
 * profile's own plan counts (`viaApi` and extra usage ignored); then
 * `paid`, where Claude's paid routes count too:
 *
 * - the API key (`viaApi`: `[claude] api_switch`, a key readable and the
 *   hard monthly limit allowing it): windows and limit stops do not make it
 *   unusable, the session runs on the API key
 *   (`main/agent/claudeBilling.ts`);
 * - extra usage (`extraUsageRemains`: enabled and under its monthly limit, as
 *   the usage endpoint last said): a full window does not make it unusable,
 *   Claude Code goes on past the plan's limit by itself. A limit stop still
 *   does: it says extra usage did not cover that turn.
 *
 * Which of the two is taken follows `billingChoice`: the API first when
 * `api_before_extra_usage` (the default), else extra usage first
 * (`paidRouteFrom`). Start problems make a profile unusable in either pass.
 */

import type { AgentProfileKind } from "./agentProfile.js";
import type { Unusable } from "./orchestratorPurposes.js";
import { reasonIn, type Reason } from "./refusal.js";
import {
  usageShareWords,
  usageWindowWords,
  type UsageWindow,
  usedUpTo,
} from "./usage.js";

export interface UsabilityFacts {
  readonly provider: AgentProfileKind;
  /** Why the profile cannot be started here; undefined: it can. */
  readonly problem?: Reason;
  readonly cliNotFound?: boolean;
  readonly windows?: readonly UsageWindow[];
  /** When the limit of each agent of this provider stopped at one is over. */
  readonly limitStops?: readonly number[];
  /** An open agent of this provider stopped for want of a sign-in, by name; undefined: none. */
  readonly signedOut?: string;
  readonly threshold: number;
  readonly now: number;
  /** The provider runs on API billing where its subscription is out (Claude's fallback). */
  readonly viaApi?: boolean;
  /** Claude's extra usage covers what the plan's windows do not. */
  readonly extraUsageRemains?: boolean;
  /** `[claude] api_before_extra_usage`; default true. */
  readonly apiBeforeExtraUsage?: boolean;
}

/** A pass of `pickPurposeProfile`: the plans alone, then the paid routes too. */
export const PURPOSE_PASSES = ["subscription", "paid"] as const;
export type PurposePass = (typeof PURPOSE_PASSES)[number];
/** A paid route a profile is usable through, past its plan. */
export type PaidRoute = "api" | "extra-usage";

/** What stands in the way of a profile in a pass: why it cannot start, or, in the `paid` one, the paid route it can start by. */
export type PassUsability = Unusable | { readonly route: PaidRoute };

/**
 * Why the profile cannot start a session in `pass`; undefined: it can on its
 * plan. In the `paid` pass, a profile usable only through a paid route gives
 * that route (`paidRouteFrom`).
 */
export function purposeUsability(
  facts: UsabilityFacts,
  pass: PurposePass,
): PassUsability | undefined {
  const own = unusableFrom(facts, "subscription");
  if (own === undefined || pass === "subscription") return own;
  if (facts.problem !== undefined || facts.cliNotFound === true) return own;
  const route = paidRouteFrom(facts);
  return route === undefined ? own : { route };
}

/**
 * The paid route Claude would take past its plan now, in `billingChoice`'s
 * order; undefined: none. Extra usage does not cover a limit stop still ahead.
 */
export function paidRouteFrom(facts: UsabilityFacts): PaidRoute | undefined {
  const extraUsageRemains =
    facts.extraUsageRemains === true &&
    unusableFrom({ ...facts, windows: [] }, "subscription") === undefined;
  return paidRouteOf({
    viaApi: facts.viaApi === true,
    extraUsageRemains,
    apiBeforeExtraUsage: facts.apiBeforeExtraUsage !== false,
  });
}

/**
 * The paid route taken of those open: the API or the plan's extra usage,
 * the API first where the person has it so.
 */
export function paidRouteOf(
  open: Required<
    Pick<UsabilityFacts, "viaApi" | "extraUsageRemains" | "apiBeforeExtraUsage">
  >,
): PaidRoute | undefined {
  if (open.viaApi && open.apiBeforeExtraUsage) return "api";
  if (open.extraUsageRemains) return "extra-usage";
  return open.viaApi ? "api" : undefined;
}

/**
 * Why the profile cannot start a session now. `paid` (the default): through
 * any route, its plan or a paid one; `subscription`: on its plan alone.
 */
export function unusableFrom(
  facts: UsabilityFacts,
  pass: PurposePass = "paid",
): Unusable | undefined {
  const { provider, now } = facts;
  if (facts.problem !== undefined) return { provider, reason: facts.problem };
  if (facts.cliNotFound === true)
    return {
      provider,
      reason: {
        message: "its CLI is not installed",
        shown: "CLI がこのマシンにない",
      },
    };
  const paid = pass === "paid";
  if (paid && facts.viaApi === true) return undefined;
  if (facts.signedOut !== undefined)
    return {
      provider,
      reason: {
        message: `not signed in (${facts.signedOut} stands stopped for it)`,
        shown: `サインインしていない（「${facts.signedOut}」がそのために停止中）`,
      },
    };
  for (const window of paid && facts.extraUsageRemains === true
    ? []
    : (facts.windows ?? []))
    if (usedUpTo(window, facts.threshold, now))
      return {
        provider,
        reason: reasonIn(
          { message: window.window, shown: usageWindowWords(window) },
          (name) => `${name} ${usageShareWords(window.usedPercent)}`,
        ),
        ...(window.resetsAt === undefined ? {} : { until: window.resetsAt }),
      };
  const stops = (facts.limitStops ?? []).filter((at) => at > now);
  if (stops.length > 0)
    return {
      provider,
      reason: { message: "a usage limit was hit", shown: "使用上限に到達" },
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
