/**
 * How what stands over the page is left by the keyboard: Escape, once, for
 * a panel, a sheet, a popover, a card, a list, a notice, a question, an edit
 * given up and a picture opened large. The key is theirs alone (nothing under
 * them hears it: a turn is not interrupted by the Escape that closed a panel
 * over it), and never the one that gives up an input method's words, nor a
 * chord's. What leaving does, and where the keys go then, are each one's own.
 * (By the pointer: `window/outsidePress.ts`.)
 */

import type { KeyboardEvent } from "react";
import { isChord } from "../../../model/keyPress";
import { isImeComposing } from "../../../model/ime";

/** Whether `event` is the key that leaves. */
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
