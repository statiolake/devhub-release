/**
 * The mode machine (`docs/editor.md` "Modes").
 *
 * A transition the table does not have is a bug in the caller and throws.
 */

import type { EngineKeymapMode } from "./parser";
import { isTyping, isVisual, type Mode, type VisualMode } from "./types";

export type ModeEvent =
  | "escape"
  /** A command is over: visual mode ends after an operator or an action. */
  | "done"
  | "insert"
  | "replace"
  | VisualMode;

/**
 * A visual event leaves visual mode when it is the mode already (`v` in
 * characterwise visual mode).
 */
export function transition(mode: Mode, event: ModeEvent): Mode {
  switch (event) {
    case "escape":
    case "done":
      return "normal";
    case "insert":
    case "replace":
      if (isTyping(mode) || mode === "normal") {
        return event;
      }
      if (isVisual(mode)) return event;
      break;
    case "visual":
    case "visualLine":
    case "visualBlock":
      if (mode === event) return "normal";
      if (mode === "normal" || isVisual(mode)) return event;
      break;
  }
  throw new Error(`modes: no transition from ${mode} on ${event}`);
}

export function keymapMode(mode: Mode): EngineKeymapMode {
  return isVisual(mode) ? "visual" : mode;
}
