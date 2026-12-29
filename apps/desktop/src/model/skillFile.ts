/**
 * Where skill `name`'s SKILL.md is under a skill root (what Claude's
 * `--add-dir=` names), on this machine and on a host.
 */
export function skillFileIn(root: string, name: string): string {
  return `${root}/.claude/skills/${name}/SKILL.md`;
}

/** The argument that has Claude Code load the skills under `root`. */
export function skillsArgument(root: string): string {
  return `--add-dir=${root}`;
}
