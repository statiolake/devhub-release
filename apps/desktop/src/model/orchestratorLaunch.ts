/** What the Orchestrator's own sessions are started with, from `[orchestrator]`. */

import { RUNS_ON } from "./conversation.js";
import { CLAUDE_FLAGS } from "./cliDefaults.js";
import type { AgentId } from "./ids.js";
import type { OrchestratorConfig } from "./configTables/orchestrator.js";
import type { ConfiguredAgentProfile } from "./configTables/agentProfiles.js";
import { ORCHESTRATOR_LAUNCH_ID, programOf } from "./agentProfile.js";
import { ORCHESTRATOR_NAME } from "./windowTitles.js";

/**
 * What the orchestrator's sessions run: Claude Code — the command of the
 * first Claude profile (where the person's Claude is), else its kind's program —
 * with `--model` / `--effort` from `[orchestrator]` and its `env`, in
 * DevHub's conversation view. Nothing else of a profile is needed: what
 * `[orchestrator]` leaves out is filled in from `[agents.claude]` at the
 * launch, as for every profile (`withCliDefaults`).
 */
export function orchestratorLaunchProfile(
  config: Pick<OrchestratorConfig, "model" | "effort" | "env" | "secret_env">,
  profiles: readonly Pick<ConfiguredAgentProfile, "kind" | "command">[],
): ConfiguredAgentProfile {
  return {
    id: ORCHESTRATOR_LAUNCH_ID,
    display_name: ORCHESTRATOR_NAME,
    kind: "claude",
    command:
      profiles.find((one) => one.kind === "claude")?.command ??
      programOf("claude"),
    args: RUNS_ON.flatMap((which) => {
      const value = config[which];
      return value === undefined ? [] : [CLAUDE_FLAGS[which], value];
    }),
    env: { ...config.env },
    secret_env: { ...config.secret_env },
  };
}

/** Why the leader is not started: `running` is it already, and there is one. */
export function leaderRunningWords(running: AgentId): string {
  return `リーダーはもう動いています (${running})。動かせるのは 1 つだけなので、先に orchestrator stop で止めてください`;
}
