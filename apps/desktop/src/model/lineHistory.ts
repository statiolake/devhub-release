/**
 * A history of lines typed (`docs/keybindings.md`, "Where it is typed"), one
 * rule for each: the newest last, an earlier copy of it gone.
 */

const HISTORY_SIZE = 100;

export function pushHistory(
  history: readonly string[],
  text: string,
): readonly string[] {
  if (text === "") return history;
  const next = [...history.filter((h) => h !== text), text];
  return next.length > HISTORY_SIZE
    ? next.slice(next.length - HISTORY_SIZE)
    : next;
}

/**
 * `at`: the line of the history put in the field; `draft`: what was typed there
 * before the first of them was.
 */
export interface RecalledLine {
  readonly at: number;
  readonly draft: string;
}

/** A line edited is a new one. */
export const stillRecalled = (
  history: readonly string[],
  recalled: RecalledLine | undefined,
  now: string,
): recalled is RecalledLine =>
  recalled !== undefined && history[recalled.at] === now;

/**
 * The line typed before the one in the field, which holds `now` (`by` -1), or
 * after it (1): past the newest, what was typed there first. `undefined`: there
 * is none that way.
 */
export function recallLine(
  history: readonly string[],
  before: RecalledLine | undefined,
  now: string,
  by: 1 | -1,
):
  | { readonly text: string; readonly recalled: RecalledLine | undefined }
  | undefined {
  const from = stillRecalled(history, before, now) ? before : undefined;
  if (from === undefined && by > 0) return undefined;
  let at = (from?.at ?? history.length) + by;
  // A line that failed is in the field already, and the newest typed.
  if (from === undefined && history[at] === now) at += by;
  if (at < 0) return undefined;
  const draft = from?.draft ?? now;
  const line = history[at];
  return line === undefined
    ? { text: draft, recalled: undefined }
    : { text: line, recalled: { at, draft } };
}
