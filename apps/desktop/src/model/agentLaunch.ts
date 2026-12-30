import type { StartModel } from "./agentModel.js";
import type { SessionId } from "./ids.js";
import type { Making } from "./making.js";

/**
 * What an Agent's launch is doing now, in the order it is done:
 *
 * - `connecting`: reaching its machine (another machine's only);
 * - `starting`: making its session and starting its CLI.
 */
export type AgentLaunchStep = "connecting" | "starting";

/**
 * An Agent that has not started (`docs/decisions/agents.md`, "A launch is a
 * state of the Agent"). Why it failed is `Agent.failure`'s, as anything that
 * keeps an Agent from its conversation is.
 */
export type AgentLaunch = Making<{
  readonly step: AgentLaunchStep;
  /**
   * A person asked for it, with no session to go on with: its
   * conversation is known to be empty, and is drawn so at once.
   */
  readonly blank?: true;
}>;

export interface OverProfile {
  /**
   * Arguments after the profile's own, for this Agent only: what a person
   * typed after `--` on the `devhub` command line. A page has nowhere to
   * type them.
   */
  readonly extraArgs: readonly string[];
  /**
   * The session to go on with instead of starting afresh: a past-session row of
   * the agent picker. Only main knows how the CLI is told, so this is the id
   * alone.
   */
  readonly resume?: SessionId;
  /** The model the Agent runs on, over its profile's own: a Claude profile only. */
  readonly model?: StartModel;
}

/**
 * What an Agent was asked for with, over its profile: what each try of its
 * launch is made from, with the profile as the settings have it then.
 */
export interface AgentAsk extends OverProfile {
  /**
   * A launch that failed leaves the Agent, saying why, for the person to try
   * again or close: they asked for it, or whoever did has gone on without
   * waiting (`AppCoordinator.launchAnswered`). Otherwise a program asked,
   * which is told and has the next word, and the Agent goes.
   */
  readonly stays: boolean;
  /**
   * A run of DevHub before this one asked for it: how far its launch got is
   * not known, so what it may have made on its machine is removed before the
   * next try, and when the Agent is closed.
   */
  readonly earlierRun?: true;
}

export const PLAIN_ASK: AgentAsk = { extraArgs: [], stays: true };

export function underWay(
  step: AgentLaunchStep,
  ask: AgentAsk | undefined,
): AgentLaunch {
  return {
    kind: "under_way",
    step,
    ...(ask?.stays === true && ask.resume === undefined ? { blank: true } : {}),
  };
}

export function sameLaunch(
  a: AgentLaunch | undefined,
  b: AgentLaunch | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.kind === "under_way"
    ? b.kind === "under_way" && a.step === b.step
    : b.kind === "failed";
}
