/**
 * A switch of profile, as the agent page offers it: what each profile the Agent
 * can be switched to is for, and what its CLI's plan has left, in the page's
 * words.
 */

import type { AgentProfileId } from "./ids.js";
import { clockTime, resetsWords } from "./clockTime.js";
import type { Unusable } from "./orchestratorPurposes.js";
import {
  NO_PLAN_LIMITS,
  percentLeft,
  usageShareWords,
  type UsageReading,
  usageWindowWords,
  windowAt,
} from "./usage.js";

export interface AgentProfileChoice {
  readonly id: AgentProfileId;
  readonly label: string;
  readonly current: boolean;
  readonly description?: string;
  /**
   * The reading and not its words, which depend on when they are read
   * (`profileLeftWords`).
   */
  readonly left: ProfileLeft;
}

export interface ProfileLeft {
  /**
   * As the usage readout last read it: nothing is read for this. Absent:
   * nothing read yet, or a CLI DevHub reads no usage of.
   */
  readonly left?: UsageReading;
  /** Why it cannot start a session now (`purposeUsability`); absent: it can. */
  readonly limited?: Omit<Unusable, "provider">;
}

/** Undefined: nothing is known. */
export function profileLeftWords(
  read: ProfileLeft,
  now: number,
): string | undefined {
  const parts: string[] = [];
  const { left, limited } = read;
  if (left?.kind === "no_plan_limits") parts.push(NO_PLAN_LIMITS);
  if (left?.kind === "windows")
    for (const one of left.windows) {
      const { usedPercent, resetsAt } = windowAt(one, now);
      parts.push(
        `${usageWindowWords(one)} 残り ${usageShareWords(percentLeft(usedPercent))}${resetsAt === undefined ? "" : `（${resetsWords(resetsAt, now)}）`}`,
      );
    }
  if (
    limited !== undefined &&
    (limited.until === undefined || limited.until > now)
  )
    parts.push(
      `いまは使えない: ${limited.reason.shown}${limited.until === undefined ? "" : `（${clockTime(limited.until, now)} まで）`}`,
    );
  return parts.length === 0 ? undefined : parts.join("、");
}
