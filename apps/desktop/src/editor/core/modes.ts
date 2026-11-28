/**
 * The mode machine (`docs/editor.md` "Modes"): a pure transition table.
 *
 * There is one mode per editor session. Operator-pending is the parser's
 * state, not a mode, and the command line is the page's. A transition the
 * table does not have is a bug in the caller and throws.
 */

import type { Mode } from "./types";

export type ModeEvent =
  /** `<Esc>` (also `<C-[>`, `<C-c>`): back to normal mode from anywhere. */
  | "escape"
  /** A command is over: visual mode ends after an operator or an action. */
  | "done"
  | "insert"
  | "replace"
  | "visual"
  | "visualLine"
  | "visualBlock";

const VISUAL: readonly Mode[] = ["visual", "visualLine", "visualBlock"];

/**
 * The mode after `event` in `mode`.
 *
 * - `escape` and `done` end in normal mode from every mode.
 * - `insert` / `replace` enter that mode from normal and visual modes, and
 *   switch between the two (`<Insert>` in insert mode).
 * - A visual event enters that visual mode from normal mode, switches
 *   between visual modes, and leaves visual mode when it is the mode
 *   already (`v` in characterwise visual mode).
 */
export function transition(mode: Mode, event: ModeEvent): Mode {
  switch (event) {
    case "escape":
    case "done":
      return "normal";
    case "insert":
    case "replace":
      if (mode === "insert" || mode === "replace" || mode === "normal") {
        return event;
      }
      if (VISUAL.includes(mode)) return event;
      break;
    case "visual":
    case "visualLine":
    case "visualBlock":
      if (mode === event) return "normal";
      if (mode === "normal" || VISUAL.includes(mode)) return event;
      break;
  }
  throw new Error(`modes: no transition from ${mode} on ${event}`);
}

/** The keymap table a mode reads (`parser.ts`): the three visual modes share one. */
export function keymapMode(
  mode: Mode,
): "normal" | "visual" | "insert" | "replace" {
  return VISUAL.includes(mode)
    ? "visual"
    : (mode as "normal" | "insert" | "replace");
}
