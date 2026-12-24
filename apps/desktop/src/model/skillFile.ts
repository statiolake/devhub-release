/**
 * Where skill `name`'s SKILL.md is under a skill root (what Claude's
 * `--add-dir=` names), on this machine and on a host.
 */
export function skillFileIn(root: string, name: string): string {
  return `${root}/.claude/skills/${name}/SKILL.md`;
}
