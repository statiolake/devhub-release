/**
 * What a start of an Agent, or of the folder it works in, must meet by whose
 * it is: which profile it may run on, and what must be named. The one rule of
 * each; the command line words the answers (`main/cli/tell/words/start.ts`,
 * `words/profile.ts`).
 */

import type { AgentPresentation } from "./agentProfile.js";
import { turnReadable } from "./turns.js";

/** Whose a start is: the leader's side (`TellCall.callerIsOrchestratorSide`), or anyone else's. */
export type StartSide = "leader" | "person";

/** What decides whether a member can run on a profile; `limited`: why it would stop at once. */
export interface MemberProfile<Limited> {
  readonly bare?: boolean;
  readonly presentation: AgentPresentation;
  readonly limited?: Limited;
}

/** Why a member cannot run on a profile now. */
export type MemberProfileProblem<Limited> =
  | { readonly kind: "bare" }
  | { readonly kind: "no_gui" }
  | { readonly kind: "limited"; readonly limited: Limited };

/**
 * Whether the leader's side starts Agents of `profile` at all: GUI Agents
 * only, since DevHub reads, waits on and forks no other. A session it goes on
 * with is held to this alone.
 */
export function leaderStarts(
  profile: Pick<MemberProfile<unknown>, "presentation">,
): boolean {
  return turnReadable(profile);
}

/**
 * Why a member cannot run on `profile` now; undefined: it can. A bare profile
 * has no tools and so no `devhub` CLI: a member on it could never report. One
 * at its limit now (`ProfileLeft.limited`) would stop at once.
 */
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
 * Why a new Agent of `profile` is not started for `side`. The leader's side
 * starts members, and chose the profile: every problem counts. Of the
 * person's own starts only one for a task is held to anything, to a profile
 * that is not bare: its limit is theirs to judge, and that a terminal takes no
 * task is `turnReadable`'s.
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

/** What a start makes, and so what there is to name: `agent` a new Agent, `branch` work on a branch of a clone, `worktree` a folder beside it. */
export const START_NAMES = ["branch", "worktree", "agent"] as const;
export type StartName = (typeof START_NAMES)[number];

/**
 * What a start of `side` that `makes` these leaves unnamed and must not. The
 * leader's side names everything it makes, and DevHub derives none of it
 * (`docs/orchestrator.md`, "The orchestrator names everything"); a start of
 * the person's, under the Orchestrator's management or not, may leave any of
 * them to DevHub.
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
