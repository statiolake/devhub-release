/**
 * An Agent profile by its id, what is said when there is none, and which one
 * an Agent can be switched to.
 */

import { listed } from "./cutText.js";
import type { AgentProfileId } from "./ids.js";
import type { AgentProfile } from "./agentProfile.js";
import { ORCHESTRATOR_LAUNCH_ID } from "./agentProfile.js";
import type { Config } from "./config.js";
import type { ConfiguredAgentProfile } from "./configTables/agentProfiles.js";
import { orchestratorLaunchProfile } from "./orchestratorLaunch.js";
import { offeredProfiles } from "./purposeUsability.js";

/** The profile of the settings with `id`: what someone can name. */
export function settingsProfile(
  { agent_profiles }: Pick<Config, "agent_profiles">,
  id: string | undefined,
): ConfiguredAgentProfile | undefined {
  return agent_profiles.find((one) => one.id === id);
}

/**
 * The profile an Agent of `id` is launched from: one of the settings', or the
 * Orchestrator's own (`ORCHESTRATOR_LAUNCH_ID`), which `[orchestrator]` makes
 * and nobody can name.
 */
export function launchProfile(
  config: Pick<Config, "agent_profiles" | "orchestrator">,
  id: string,
): ConfiguredAgentProfile | undefined {
  return id === ORCHESTRATOR_LAUNCH_ID
    ? orchestratorLaunchProfile(config.orchestrator, config.agent_profiles)
    : settingsProfile(config, id);
}

/** That no profile has `id`; `known`: those there are, for whoever typed it. */
export function noSuchProfileWords(
  id: string,
  known?: readonly { readonly id: AgentProfileId }[],
): string {
  const those =
    known === undefined
      ? ""
      : `設定にあるプロファイルは ${profileNames(known)} です。`;
  return `「${id}」というエージェントプロファイルはありません。${those}`;
}

/** Why an Agent of one profile cannot go on under another: `cli`, another CLI's; `tools`, one of the two is bare and the other is not. */
export type SwitchProblem = "cli" | "tools";

/**
 * Why an Agent running from `from` cannot be switched to `to`; undefined: it
 * can. A session goes on only under the CLI that keeps it, and with the tools
 * it has. A `hidden` profile is only left out of the lists the person chooses
 * from (`switchChoices`): named, an Agent is switched to it as one is started
 * from it.
 */
export function switchProblem(
  from: Pick<AgentProfile, "kind" | "bare">,
  to: Pick<ConfiguredAgentProfile, "kind" | "bare">,
): SwitchProblem | undefined {
  if (to.kind !== from.kind) return "cli";
  return (to.bare === true) === from.bare ? undefined : "tools";
}

/** The profiles offered for a switch from `from`: each it can be switched to that is not hidden, and its own. */
export function switchChoices(
  { agent_profiles }: Pick<Config, "agent_profiles">,
  from: Pick<AgentProfile, "id" | "kind" | "bare">,
): readonly ConfiguredAgentProfile[] {
  const offered = new Set(offeredProfiles(agent_profiles));
  return agent_profiles.filter(
    (one) =>
      switchProblem(from, one) === undefined &&
      (offered.has(one) || one.id === from.id),
  );
}

/** The configured profiles, by name, in a sentence. */
export function profileNames(
  known: readonly { readonly id: AgentProfileId }[],
): string {
  return listed(known.map((one) => one.id));
}
