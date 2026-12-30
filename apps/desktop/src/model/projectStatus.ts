/**
 * The lane (`STATUS_FIELD`) an Issue sits in on each GitHub Projects (v2)
 * board, as DevHub draws it.
 */

import { sameGitHubName } from "./github.js";
import { hasLetter } from "./letters.js";
import type { ItemBoard } from "./github.js";

/** The Project field whose option is a card's lane. */
export const STATUS_FIELD = "Status";

/**
 * The first letter of the status's last word: "In Progress" is P, 「進行中」 is
 * 進.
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

function boardName({ title, ref }: ItemBoard): string {
  return title?.trim() || ref;
}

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

export function projectsTooltip(boards: readonly ItemBoard[]): string {
  const parts = boards.map((l) => {
    const lane = l.lane?.trim();
    return lane ? `${boardName(l)} — ${lane}` : boardName(l);
  });
  return `Projects: ${parts.join("; ")}`;
}

export const PROJECT_SCOPE = "read:project";

export const CARD_ACCESS_WORDS = `トークンのスコープ（repo, ${PROJECT_SCOPE}）と、リポジトリ・Project へのアクセス`;

export const PROJECT_SCOPE_FIX = `\`gh auth refresh -s ${PROJECT_SCOPE}\` を実行してください`;

export const PROJECT_SCOPE_HINT = `Project を読めません。${PROJECT_SCOPE_FIX}`;

const COLOR_TOKENS: Readonly<Record<string, string>> = {
  GREEN: "--status-idle",
  BLUE: "--status-waiting",
  YELLOW: "--status-working",
  ORANGE: "--status-working",
  RED: "--severity-error",
  PINK: "--severity-error",
  PURPLE: "--status-done",
};

/** Undefined (muted): a colour GitHub does not name, or GRAY. */
export function laneColorToken(color: string | undefined): string | undefined {
  return color ? COLOR_TOKENS[color.toUpperCase()] : undefined;
}
