/** What the Orchestrator's own sessions are started with, from `[orchestrator]`. */

import type { OrchestratorConfig } from "./configTables/orchestrator.js";
import { ORCHESTRATOR_LAUNCH_ID, programOf } from "./agentProfile.js";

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
  profiles: readonly {
    readonly kind: string;
    readonly command: string;
  }[],
): {
  readonly id: string;
  readonly display_name: string;
  readonly kind: "claude";
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly secret_env: Readonly<Record<string, string>>;
  readonly presentation: "gui";
} {
  return {
    id: ORCHESTRATOR_LAUNCH_ID,
    display_name: "Orchestrator",
    kind: "claude",
    command:
      profiles.find((one) => one.kind === "claude")?.command ??
      programOf("claude"),
    args: [
      ...(config.model === undefined ? [] : ["--model", config.model]),
      ...(config.effort === undefined ? [] : ["--effort", config.effort]),
    ],
    env: { ...config.env },
    secret_env: { ...config.secret_env },
    presentation: "gui",
  };
}
