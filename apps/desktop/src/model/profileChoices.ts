/**
 * A switch of profile, as the agent page offers it: the profiles of the
 * Agent's own CLI (`AgentProfiles.choicesFor`), each with what it
 * is for and what its CLI's plan has left as last read — what
 * `devhub --tell profile list` says of it, in the page's words. Another
 * CLI's profiles are never offered: a session goes on only under the CLI
 * that keeps it, so a profile of another CLI is a new Agent.
 *
 * Pure.
 */

import type { AgentProfileId } from "./ids.js";
import { clockTime, resetsWords } from "./clockTime.js";
import type { Unusable } from "./orchestratorPurposes.js";
import {
  NO_PLAN_LIMITS,
  usageShareWords,
  usageWindowWords,
  windowAt,
} from "./usage.js";

/** One profile the Agent can be switched to. */
export interface AgentProfileChoice {
  readonly id: AgentProfileId;
  readonly label: string;
  /** The profile the Agent runs from now. */
  readonly current: boolean;
  /** `[[agent_profiles]] description`: what it is good and bad at. */
  readonly description?: string;
  /**
   * What its CLI's plan has left, as last read: the reading and not its
   * words, which depend on when they are read (`profileLeftWords`).
   */
  readonly left: ProfileLeft;
}

/** What a profile's plan has left, and whether it can start a session now. */
export interface ProfileLeft {
  /**
   * What its CLI's plan has left, as the usage readout last read it
   * (`devhub --tell usage`; nothing is read for this): `windows`, each
   * plan window's share left (null: not known) and its reset; `none`, the
   * CLI has no plan limits here (an API key). Absent: not known — nothing
   * read yet, or a CLI DevHub reads no usage of.
   */
  readonly left?:
    | {
        readonly kind: "windows";
        readonly windows: readonly {
          readonly window: string;
          readonly percent: number | null;
          readonly resetsAt: number | null;
        }[];
      }
    | { readonly kind: "none" };
  /**
   * Why it cannot start a session now, as the purposes' pick and a member's
   * start read it (`purposeUsability`: a window at `[orchestrator]
   * usage_limit_percent`, an agent of it stopped at its limit, not
   * installed), with when it is expected back; absent: it can.
   */
  readonly limited?: Omit<Unusable, "provider">;
}

/**
 * What a profile's plan has left at `now`, in the page's words: each window's
 * share left and when it resets, no limits on an API key, and why it cannot
 * start when it cannot. A limit whose end has passed is over, and a window
 * whose reset has passed is whole again. Undefined: nothing is known.
 */
export function profileLeftWords(
  read: ProfileLeft,
  now: number,
): string | undefined {
  const parts: string[] = [];
  const { left, limited } = read;
  if (left?.kind === "none") parts.push(NO_PLAN_LIMITS);
  if (left?.kind === "windows")
    for (const one of left.windows) {
      const { usedPercent, resetsAt } = windowAt(
        {
          usedPercent: one.percent === null ? undefined : 100 - one.percent,
          resetsAt: one.resetsAt ?? undefined,
        },
        now,
      );
      parts.push(
        `${usageWindowWords(one.window)} 残り ${usageShareWords(usedPercent === undefined ? undefined : 100 - usedPercent)}${resetsAt === undefined ? "" : `（${resetsWords(resetsAt, now)}）`}`,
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
