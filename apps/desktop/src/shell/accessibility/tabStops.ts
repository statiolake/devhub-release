/** What Tab goes to in `within`, in its order: not what may not have the keys, nor a roving tabindex's other members (`-1`). */
import type { KeyboardEvent } from "react";
import { isChord } from "../../model/keyPress";
import { mayHaveKeys } from "../window/focusAt";
import { ringPlace } from "../../model/ringPlace";
export function tabStops(within: Element): HTMLElement[] {
  return [
    ...within.querySelectorAll<HTMLElement>(
      "a[href], button, input, select, textarea, summary, [tabindex]",
    ),
  ].filter(
    (one) =>
      mayHaveKeys(one) &&
      !(one.getAttribute("tabindex") ?? "0").startsWith("-"),
  );
}

/**
 * Tab in what stands over the rest (`aria-modal`: a dialog, a panel, a picture
 * opened large, a phone's sheet) goes round its own stops: what is behind has
 * no keys while it is up. Whether `event` was that.
 */
export function keepsTabWithin(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.key !== "Tab" || isChord(event)) return false;
  const stops = tabStops(event.currentTarget);
  event.preventDefault();
  const at = stops.indexOf(document.activeElement as HTMLElement);
  // From no stop (the content's own home), to the first or the last.
  const next = event.shiftKey
    ? stops.at(at <= 0 ? -1 : at - 1)
    : stops[ringPlace(at + 1, stops.length)];
  next?.focus();
  return true;
}
