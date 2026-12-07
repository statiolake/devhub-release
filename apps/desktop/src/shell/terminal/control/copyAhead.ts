/**
 * The wheel over a tmux pane, drawn before tmux has scrolled
 * (`docs/terminal-mode.md`, "The wheel, drawn ahead").
 *
 * tmux scrolls a pane's copy mode, and only then can the page draw it: the
 * page's message to the pty host, tmux's turn of the binding, the mode's
 * state and rows read back, the frame to the page, the next animation frame
 * — two to four frames after the wheel, the first tick into copy mode more.
 * So the page keeps lines of the pane's history that tmux sent it (above
 * the live screen, and around copy mode's view: `HistoryLines`), and a
 * wheel whose binding is a plain scroll (`MouseBindings.wheel`) is drawn at
 * once from them: the grid takes the rows the scroll will show, and glides
 * there in the frame the wheel came in. tmux runs the binding as before;
 * its states and frames older than the turn drawn ahead are passed over,
 * and the one that has it is the picture already shown, or, if tmux did
 * otherwise, slid to from there.
 *
 * This file keeps the lines; `paneGrids.ts`'s `wheelAhead` draws with them.
 */

import type { HistoryLines, VtStyle } from "../../../ipc/terminalControl";

/** A line of a pane's history, as its grid row takes it. */
export interface HistoryLine {
  readonly chars: readonly string[];
  /** The grid's style ids (`GridState.hl`). */
  readonly hls: Int32Array;
  readonly wrapped: boolean;
}

/**
 * The lines of a pane's history the page has, counted as copy mode counts
 * them: line `history + y` is the screen's row `y`.
 */
export interface HistoryStore {
  /**
   * The history they are lines of: the live one's size when they were read
   * above the screen, or the copy mode's.
   */
  readonly history: number;
  readonly lines: Map<number, HistoryLine>;
}

/**
 * Lines tmux sent into a pane's store, each style made a grid style by
 * `hl` (by what it looks like: the engine they were read with numbers its
 * styles afresh each time).
 */
export function storeLines(
  store: HistoryStore,
  lines: HistoryLines,
  hl: (style: VtStyle) => number,
): void {
  const styles = new Map<number, number>();
  for (const [id, style] of lines.frame.styles) styles.set(id, hl(style));
  for (const row of lines.frame.dirty) {
    const hls = new Int32Array(row.cells.length);
    for (let x = 0; x < row.cells.length; x++) {
      const id = row.styles[x] ?? 0;
      hls[x] = id === 0 ? 0 : (styles.get(id) ?? 0);
    }
    store.lines.set(lines.first + row.y, {
      chars: row.cells,
      hls,
      wrapped: row.wrapped === true,
    });
  }
}

/**
 * Where a wheel's lines take a pane's view, as tmux's plain scroll does:
 * `scroll` lines back from the end of `history`, moved `lines` toward its
 * top (`up`) or its end, never past the top. None where tmux would do
 * something else than scroll: at the end, `copy-mode -e` leaves the mode.
 */
export function scrollTo(
  history: number,
  scroll: number,
  up: boolean,
  lines: number,
): number | undefined {
  const to = up ? Math.min(history, scroll + lines) : scroll - lines;
  if (to <= 0 || to === scroll) return undefined;
  return to;
}
