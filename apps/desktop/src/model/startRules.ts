/**
 * What a start of an Agent, or of the folder it works in, must meet by whose it
 * is: which profile it may run on, and what must be named. The command line
 * words the answers (`main/cli/tell/words/start.ts`, `words/profile.ts`).
 */

import type { AgentPresentation } from "./agentProfile.js";
import { turnReadable } from "./turns.js";

/** The leader's side (`TellCall.callerIsOrchestratorSide`), or anyone else's. */
export type StartSide = "leader" | "person";

/** `limited`: why a member on it would stop at once (`ProfileLeft.limited`). */
export interface MemberProfile<Limited> {
  readonly bare?: boolean;
  readonly presentation: AgentPresentation;
  readonly limited?: Limited;
}

export type MemberProfileProblem<Limited> =
  | { readonly kind: "bare" }
  | { readonly kind: "no_gui" }
  | { readonly kind: "limited"; readonly limited: Limited };

/**
 * GUI Agents only (`docs/orchestrator.md`). A session the leader's side goes on
 * with is held to this alone.
 */
export function leaderStarts(
  profile: Pick<MemberProfile<unknown>, "presentation">,
): boolean {
  return turnReadable(profile);
}

/** Undefined: it can. */
export function memberProfileProblem<Limited>(
  profile: MemberProfile<Limited>,
): MemberProfileProblem<Limited> | undefined {
  if (profile.bare === true) return { kind: "bare" };
  if (!leaderStarts(profile)) return { kind: "no_gui" };
  return profile.limited === undefined
    ? undefined
    : { kind: "limited", limited: profile.limited };
}

/**
 * The leader's side starts members, and chose the profile: every problem
 * counts. Of the person's own starts only one for a task is held to anything,
 * to a profile that is not bare: its limit is theirs to judge, and that a
 * terminal takes no task is `turnReadable`'s.
 */
export function startProfileProblem<Limited>(
  profile: MemberProfile<Limited>,
  side: StartSide,
  forTask: boolean,
): MemberProfileProblem<Limited> | undefined {
  const problem = memberProfileProblem(profile);
  return side === "leader" || (forTask && problem?.kind === "bare")
    ? problem
    : undefined;
}

/**
 * `agent` a new Agent, `branch` work on a branch of a clone, `worktree` a
 * folder beside it.
 */
export const START_NAMES = ["branch", "worktree", "agent"] as const;
export type StartName = (typeof START_NAMES)[number];

/**
 * What a start of `side` that `makes` these leaves unnamed and must not. The
 * leader's side names everything it makes (`docs/orchestrator.md`, "The
 * orchestrator names everything"); a start of the person's, under the
 * Orchestrator's management or not, may leave any of them to DevHub.
 */
export function unnamed(
  side: StartSide,
  makes: Readonly<Partial<Record<StartName, boolean>>>,
  given: Readonly<Partial<Record<StartName, string | undefined>>>,
): readonly StartName[] {
  if (side !== "leader") return [];
  return START_NAMES.filter(
    (one) => makes[one] === true && given[one] === undefined,
  );
}
