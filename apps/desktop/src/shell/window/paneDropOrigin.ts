/**
 * Where a dropped pane starts from (`docs/design-language.md`, "Motion":
 * "The pane is dropped: it travels from the ghost's rectangle to its
 * place").
 *
 * A drop is a command: the layout it makes comes back from main as any
 * other change does, and the panes are moved there by the one motion
 * (`paneGlide.ts`). What that motion cannot know is that the pane was last
 * seen under the pointer, as its ghost. The drag says so here as it ends
 * (`pane/PaneApp.tsx`), and the motion that draws the layout the drop made
 * takes it, once, as where that pane is seen.
 */

import type { Rect } from "../grid/paneMotion";

/**
 * How long a drop's layout may take to come back. A drop that changed
 * nothing (the pane's own place) leaves the note untaken; past this it is
 * no longer about the next change.
 */
export const DROP_SETTLE_MS = 1000;

interface DropOrigin {
  readonly pane: string;
  readonly rect: Rect;
  readonly at: number;
}

let noted: DropOrigin | undefined;

/** The drag of `pane` ended in a drop, its ghost at `rect` (the window's). */
export function noteDropOrigin(pane: string, rect: Rect, now: number): void {
  noted = { pane, rect, at: now };
}

/** A drag began, or ended without a drop: nothing is to travel. */
export function forgetDropOrigin(): void {
  noted = undefined;
}

/**
 * The ghost's rectangle of the pane just dropped, if the change being drawn
 * at `now` is the one its drop made. Taken once.
 */
export function takeDropOrigin(
  now: number,
): { readonly pane: string; readonly rect: Rect } | undefined {
  const one = noted;
  noted = undefined;
  if (one === undefined || now - one.at > DROP_SETTLE_MS) return undefined;
  return { pane: one.pane, rect: one.rect };
}
