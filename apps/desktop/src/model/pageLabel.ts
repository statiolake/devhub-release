/**
 * What a terminal page is called on its tab (`docs/design-language.md`): the
 * title its program set, else what a person knows a terminal by. Read again
 * whenever any of the three facts changes (the PTY stream's `PtyEvent`
 * `changed`).
 */

import { baseName } from "./pathNames.js";

/** What a PTY says of itself. */
export interface PageFacts {
  /** Set by its program (OSC 0/2); "" none. */
  readonly title: string;
  /** The program in front (`vim`); "" when the system did not say. */
  readonly command: string;
  /** Its folder, as the program in front has it (OSC 7 where sent); "" unknown. */
  readonly cwd: string;
}

export function pageLabel(facts: PageFacts): string {
  const title = facts.title.trim();
  if (title !== "") return title;
  const folder = baseName(facts.cwd);
  const command = facts.command.trim();
  if (command !== "" && folder !== "") return `${command} · ${folder}`;
  return command !== "" ? command : folder;
}
