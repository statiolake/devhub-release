/**
 * How what is typed in a one-line field is given: Return, which is then no
 * press of anything else, and never the one that takes an input method's
 * words. What it does is each field's own. (Given up: `leavesBy.ts`. A field
 * of several lines is sent by `submitsField`.)
 */

import type { KeyboardEvent } from "react";
import { isImeComposing } from "../../../model/ime";

/** Whether `event` gives what the field holds, which has then taken it. */
export function entersBy(event: KeyboardEvent): boolean {
  if (event.key !== "Enter" || isImeComposing(event.nativeEvent)) return false;
  event.preventDefault();
  return true;
}
