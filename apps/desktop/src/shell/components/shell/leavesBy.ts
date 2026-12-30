/**
 * How what stands over the page is left by the keyboard: Escape, once. The key
 * is its alone (nothing under it hears it: a turn is not interrupted by the
 * Escape that closed a panel over it), and never the one that gives up an input
 * method's words, nor a chord's.
 */

import type { KeyboardEvent } from "react";
import { isChord } from "../../../model/keyPress";
import { isImeComposing } from "../../../model/ime";

export function isLeaving(event: globalThis.KeyboardEvent): boolean {
  return event.key === "Escape" && !isChord(event) && !isImeComposing(event);
}

/** Whether `event` leaves what hears it, which has then taken it. */
export function leavesBy(event: KeyboardEvent): boolean {
  if (!isLeaving(event.nativeEvent)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}
