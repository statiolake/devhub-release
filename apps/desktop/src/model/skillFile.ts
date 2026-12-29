import type { AgentProfile } from "./agentProfile.js";

/** The skill every Agent is given that knows DevHub's settings. */
export const CONFIG_SKILL_NAME = "devhub-config";

/** The skill the orchestrator alone is given. */
export const ORCHESTRATOR_SKILL_NAME = "devhub-orchestrator";

/**
 * Where skill `name`'s SKILL.md is under a skill root (what Claude's
 * `--add-dir=` names), on this machine and on a host.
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

/** The argument that has Claude Code load the skills under `root`. */
function skillsArgument(root: string): string {
  return `--add-dir=${root}`;
}
