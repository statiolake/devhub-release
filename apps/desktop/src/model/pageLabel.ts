/**
 * What a terminal page is called on its tab (`docs/decisions/layout.md`):
 * the title its program set, when it set one; else what a person knows a
 * terminal by — the program in front and its folder's name (`vim · devhub`,
 * `zsh · api`). Read again whenever any of the three changes (the PTY
 * stream says so: `PtyEvent` `changed`). One rule, here.
 */

/** What a PTY says of itself: the three things its label is made of. */
export interface PageFacts {
  /** The title its program set (OSC 0/2); "" none. */
  readonly title: string;
  /** The program in front, by name (`vim`); "" when the system did not say. */
  readonly command: string;
  /** Its folder, as the program in front has it (OSC 7 where sent); "" unknown. */
  readonly cwd: string;
}

export function pageLabel(facts: PageFacts): string {
  const title = facts.title.trim();
  if (title !== "") return title;
  const folder = folderName(facts.cwd);
  const command = facts.command.trim();
  if (command !== "" && folder !== "") return `${command} · ${folder}`;
  return command !== "" ? command : folder;
}

/** The last name of a path; `/` itself, and `~` for a home that says so. */
function folderName(path: string): string {
  const trimmed = path.replace(/\/+$/u, "");
  if (trimmed === "") return path.startsWith("/") ? "/" : "";
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}
