import { listed } from "./cutText.js";
import type { AgentProfile } from "./agentProfile.js";
import { ORCHESTRATOR_LAUNCH_ID } from "./agentProfile.js";
import type { Config } from "./config.js";
import type { ConfiguredAgentProfile } from "./configTables/agentProfiles.js";
import { orchestratorLaunchProfile } from "./orchestratorLaunch.js";
import { offeredProfiles } from "./purposeUsability.js";

export function settingsProfile(
  { agent_profiles }: Pick<Config, "agent_profiles">,
  id: string | undefined,
): ConfiguredAgentProfile | undefined {
  return agent_profiles.find((one) => one.id === id);
}

export function launchProfile(
  config: Pick<Config, "agent_profiles" | "orchestrator">,
  id: string,
): ConfiguredAgentProfile | undefined {
  return id === ORCHESTRATOR_LAUNCH_ID
    ? orchestratorLaunchProfile(config.orchestrator, config.agent_profiles)
    : settingsProfile(config, id);
}

export function noSuchProfileWords(
  id: string,
  known?: readonly Pick<ConfiguredAgentProfile, "id">[],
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

/** Its own is among them even when it is hidden. */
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

export function profileNames(
  known: readonly Pick<ConfiguredAgentProfile, "id">[],
): string {
  return listed(known.map((one) => one.id));
}
