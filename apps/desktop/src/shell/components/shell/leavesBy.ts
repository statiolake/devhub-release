/**
 * How what stands over the page is left by the keyboard: Escape, once, for
 * a panel, a sheet, a popover, a card and a picture opened large. The key is
 * theirs alone (nothing under them hears it: a turn is not interrupted by the
 * Escape that closed a panel over it), and never the one that gives up an
 * input method's words. What leaving does, and where the keys go then, are
 * each one's own.
 */

import type { KeyboardEvent } from "react";
import { isImeComposing } from "../../../model/ime";

/** Whether `event` leaves what hears it, which has then taken it. */
export function leavesBy(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || isImeComposing(event.nativeEvent)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}
