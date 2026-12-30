import type { AgentProfile } from "./agentProfile.js";

export const CONFIG_SKILL_NAME = "devhub-config";

/** The orchestrator alone is given it. */
export const ORCHESTRATOR_SKILL_NAME = "devhub-orchestrator";

/**
 * Under a skill root, what Claude's `--add-dir=` names; on this machine and on
 * a host.
 */
export function skillFileIn(root: string, name: string): string {
  return `${root}/.claude/skills/${name}/SKILL.md`;
}

/**
 * The argument `profile` is still to be given for its CLI to load the skills
 * under `root`: Claude Code alone takes one, and once.
 */
export function skillsArgumentFor(
  profile: Pick<AgentProfile, "kind" | "args">,
  root: string,
): string | undefined {
  const flag = skillsArgument(root);
  return profile.kind === "claude" && !profile.args.includes(flag)
    ? flag
    : undefined;
}

/** The `=` form: a bare `--add-dir` takes every directory after it. */
function skillsArgument(root: string): string {
  return `--add-dir=${root}`;
}
