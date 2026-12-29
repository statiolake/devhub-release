/**
 * How big the Agent panes are drawn, as one number the person can change.
 *
 * The size itself is a setting (`[appearance] terminal_font_size`), and
 * `settings.toml` is the person's own file: DevHub reads it and never writes
 * it. So the zoom is not a second way to spell that setting. It is a **scale**
 * of everything those pages draw — glyphs, the row and the cell, paddings,
 * borders, the popups and menus, the cursor and the underlines — kept in
 * DevHub's own state file, as a percentage:
 *
 *     effective = layout at `terminal_font_size` × percent / 100
 *
 * It is applied as CSS `zoom` on the regions that draw the Agent panes (see
 * `docs/window-and-pages.md`, "The terminal zoom keys"), so a zoomed
 * pane is the unzoomed pane made bigger, and nothing inside it is a length
 * worked out at another size: the cell is measured once, at the region's
 * device pixels (the screen's density times the zoom, `grid/painter.ts`
 * `devicePixels`), and rounded once there. A zoom that grew the font alone would
 * grow the text inside rows, badges and frames that kept their pixel sizes.
 *
 * Two things fall out of keeping a scale rather than a size. Editing
 * `terminal_font_size` moves the zoomed size with it, because the person
 * changed what "normal" means and not what "a step up from normal" means. And
 * reset is `100` — there is nothing to remember about where the base was,
 * because the base was never copied anywhere.
 *
 * # The steps
 *
 * The browser's own ladder, from 67 % to 200 %: each step is one the eye
 * reads as a step (about a tenth at the small end, a quarter at the large),
 * and the percentages are the ones a page zoom already says. At the default
 * 13 px that is 8.7 px to 26 px of text — the 9–24 px the offset allowed,
 * and a little more each way. The ends are the clamp: there is no step
 * outside them, so no zoomed size outside 0.67× to 2× of whatever the
 * setting names (itself 9–24), which keeps every page drawable and every
 * pane at least a few cells wide.
 */
import { clamp } from "./clamp.js";

/** The terminal font size a setting may name (`configTables/appearance.ts`, `main/shell/snapshotWire.ts`). */
export const MIN_TERMINAL_FONT_SIZE = 9;
/** The largest. */
export const MAX_TERMINAL_FONT_SIZE = 24;

/** Every zoom there is, in percent, smallest first. */
export const TERMINAL_ZOOM_STEPS: readonly number[] = [
  67, 75, 80, 90, 100, 110, 125, 150, 175, 200,
];

/** No zoom: the pages at the size the settings name. */
export const TERMINAL_ZOOM_NONE = 100;

/**
 * What the person asked for.
 *
 * `reset` is not "zoom to the base size" — it is "forget the zoom", which is
 * the same thing said in the one place the base is not needed to say it.
 */
export type ZoomStep = "in" | "out" | "reset";

/** Whether a number is a zoom at all: one of the steps. */
export function isTerminalZoomPercent(value: number): boolean {
  return TERMINAL_ZOOM_STEPS.includes(value);
}

/** The zoom factor a percentage is (CSS `zoom`). */
export function terminalZoomFactor(percent: number): number {
  return isTerminalZoomPercent(percent) ? percent / 100 : 1;
}

/**
 * The zoom one step from here.
 *
 * At an end it stays there, and the first step the other way comes straight
 * back, because the step is an index into the ladder and the ladder ends.
 */
export function nextTerminalZoomPercent(
  percent: number,
  direction: ZoomStep,
): number {
  if (direction === "reset") return TERMINAL_ZOOM_NONE;
  const at = TERMINAL_ZOOM_STEPS.indexOf(percent);
  const from = at === -1 ? TERMINAL_ZOOM_STEPS.indexOf(TERMINAL_ZOOM_NONE) : at;
  const to = clamp(
    from + (direction === "in" ? 1 : -1),
    0,
    TERMINAL_ZOOM_STEPS.length - 1,
  );
  return TERMINAL_ZOOM_STEPS[to] ?? TERMINAL_ZOOM_NONE;
}

/**
 * The step nearest a scale: what a state file of version 9, which kept the
 * zoom as a pixel offset from the size, is moved to. The base it was an
 * offset from is not in the state file, so the default 13 px stands in.
 */
export function nearestTerminalZoomPercent(scale: number): number {
  let best = TERMINAL_ZOOM_NONE;
  for (const step of TERMINAL_ZOOM_STEPS) {
    if (Math.abs(step / 100 - scale) < Math.abs(best / 100 - scale)) {
      best = step;
    }
  }
  return best;
}

/** A version-9 offset in whole pixels, as the step it comes to: from the size version 9 began at, whatever the default is now. */
export function terminalZoomFromOffset(offset: number): number {
  const base = 13;
  return nearestTerminalZoomPercent((base + offset) / base);
}
