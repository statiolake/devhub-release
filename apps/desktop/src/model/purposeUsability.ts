/**
 * What DevHub knows of a profile's provider, from which it is told whether the
 * profile can start a session now (`docs/orchestrator.md`, "Usable
 * now").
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
  /** Why the profile cannot be started here. */
  readonly problem?: Reason;
  readonly cliNotFound?: boolean;
  readonly windows?: readonly UsageWindow[];
  readonly limitStops?: readonly number[];
  /**
   * An open agent of this provider stopped for want of a sign-in, by name. A
   * member started afresh on that CLI would stop the same way; a turn that
   * failed for another reason says nothing of the CLI.
   */
  readonly signedOut?: string;
  readonly threshold: number;
  readonly now: number;
  readonly viaApi?: boolean;
  readonly extraUsageRemains?: boolean;
  /** `[claude] api_before_extra_usage`: true when absent. */
  readonly apiBeforeExtraUsage?: boolean;
}

/** A pass of `pickPurposeProfile`. */
export const PURPOSE_PASSES = ["subscription", "paid"] as const;
export type PurposePass = (typeof PURPOSE_PASSES)[number];
export type PaidRoute = "api" | "extra-usage";

/** What a profile is, that cannot start on its plan. */
export type PassUsability =
  | { readonly kind: "unusable"; readonly unusable: Unusable }
  | { readonly kind: "paid"; readonly route: PaidRoute };

/**
 * Undefined: it can start on its plan. A profile usable only by a paid route
 * gives that route in the `paid` pass.
 */
export function purposeUsability(
  facts: UsabilityFacts,
  pass: PurposePass,
): PassUsability | undefined {
  const own = unusableFrom(facts, "subscription");
  if (own === undefined) return undefined;
  const unusable = { kind: "unusable", unusable: own } as const;
  if (pass === "subscription" || unstartable(facts) !== undefined)
    return unusable;
  const route = paidRouteFrom(facts);
  return route === undefined ? unusable : { kind: "paid", route };
}

/**
 * Extra usage does not cover a limit stop still ahead: the stop says so of that
 * turn.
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

export function paidRouteOf(
  open: Required<
    Pick<UsabilityFacts, "viaApi" | "extraUsageRemains" | "apiBeforeExtraUsage">
  >,
): PaidRoute | undefined {
  if (open.viaApi && open.apiBeforeExtraUsage) return "api";
  if (open.extraUsageRemains) return "extra-usage";
  return open.viaApi ? "api" : undefined;
}

/** Whatever pays for it. */
function unstartable(facts: UsabilityFacts): Unusable | undefined {
  const { provider } = facts;
  if (facts.problem !== undefined) return { provider, reason: facts.problem };
  if (facts.cliNotFound === true)
    return {
      provider,
      reason: {
        message: "its CLI is not installed",
        shown: "CLI がこのマシンにない",
      },
    };
  return undefined;
}

/**
 * Why the profile cannot start a session now by any route, or, in the
 * `subscription` pass, on its plan alone.
 */
export function unusableFrom(
  facts: UsabilityFacts,
  pass: PurposePass = "paid",
): Unusable | undefined {
  const { provider, now } = facts;
  const none = unstartable(facts);
  if (none !== undefined) return none;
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

export function offeredProfiles<T extends { readonly hidden?: boolean }>(
  profiles: readonly T[],
): readonly T[] {
  return profiles.filter((profile) => profile.hidden !== true);
}
