/**
 * A history of lines typed (`docs/keybindings.md` "Where it is typed"): the
 * command line's, which main keeps for the window, and the Editor's search
 * lines'. One rule for both: the newest last, an earlier copy of it gone.
 */

const HISTORY_SIZE = 100;

/** `history` with `text` last: an earlier copy goes, the oldest is dropped past 100; `""` adds nothing. */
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
