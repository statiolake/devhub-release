/**
 * An Issue's place on GitHub Projects (v2) boards: the lane (the "Status"
 * single-select) it sits in, per board.
 *
 * Pure, and shared by main (which reads the lanes, `main/shell/githubItemParts.ts`) and the shell
 * (which draws the letter and the tooltip), so the two cannot disagree.
 */

import { sameGitHubName } from "./github.js";
import { hasLetter } from "./letters.js";
import type { ItemBoard } from "./github.js";

/** The Project field whose option is a card's lane. */
export const STATUS_FIELD = "Status";

/**
 * The first letter of the status's last word, upper-cased: "In Progress" is P.
 * Words split on whitespace, punctuation and symbols (so emoji are skipped). A
 * Japanese name has no spaces, so it is its first character. Undefined when
 * nothing letter-like is there.
 */
export function statusLetter(status: string | null): string | undefined {
  if (!status) return undefined;
  const words = status
    .split(/[\s\p{P}\p{S}]+/u)
    .filter((word) => hasLetter(word));
  const last = words[words.length - 1];
  if (last === undefined) return undefined;
  const first = Array.from(last).find((c) => hasLetter(c));
  return first?.toLocaleUpperCase();
}

/** What a Project is called: its title, or where GitHub gave none, its ref. */
function boardName({ title, ref }: ItemBoard): string {
  return title?.trim() || ref;
}

/** The board the badge speaks for: one named like the repository, else the first with a status. */
export function primaryLane(
  boards: readonly ItemBoard[],
  repository?: string,
): ItemBoard | undefined {
  const withStatus = boards.filter((l) => statusLetter(l.lane) !== undefined);
  const named = repository
    ? withStatus.find((l) => sameGitHubName(boardName(l), repository))
    : undefined;
  return named ?? withStatus[0];
}

/** "Projects: DevHub Roadmap — In Review; Triage". */
export function projectsTooltip(boards: readonly ItemBoard[]): string {
  const parts = boards.map((l) => {
    const lane = l.lane?.trim();
    return lane ? `${boardName(l)} — ${lane}` : boardName(l);
  });
  return `Projects: ${parts.join("; ")}`;
}

/** The scope of a GitHub token that reads Projects. */
export const PROJECT_SCOPE = "read:project";

/** What the person checks where GitHub does not show a card. */
export const CARD_ACCESS_WORDS = `トークンのスコープ（repo, ${PROJECT_SCOPE}）と、リポジトリ・Project へのアクセス`;

/** What gives `gh`'s token the scope that reads Projects. */
export const PROJECT_SCOPE_FIX = `\`gh auth refresh -s ${PROJECT_SCOPE}\` を実行してください`;

/** Shown in the tooltip when the token cannot read Projects. */
export const PROJECT_SCOPE_HINT = `Project を読めません。${PROJECT_SCOPE_FIX}`;

/** GitHub colour name to a theme token (CSS variable name). */
const COLOR_TOKENS: Readonly<Record<string, string>> = {
  GREEN: "--status-idle",
  BLUE: "--status-waiting",
  YELLOW: "--status-working",
  ORANGE: "--status-working",
  RED: "--severity-error",
  PINK: "--severity-error",
  PURPLE: "--status-done",
};

/** Token for a GitHub colour name; undefined (muted) when unknown or GRAY. */
export function laneColorToken(color: string | undefined): string | undefined {
  return color ? COLOR_TOKENS[color.toUpperCase()] : undefined;
}
