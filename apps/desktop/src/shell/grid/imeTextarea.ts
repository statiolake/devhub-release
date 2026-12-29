/**
 * The hidden textarea an IME types into, placed so that what macOS asks of
 * it lines up with the preedit DevHub draws.
 *
 * macOS opens the IME's candidate window at the rect Chromium gives it for
 * the composition (`firstRectForCharacterRange`): the bounds of the
 * composition's characters as laid out in the textarea, or, between two
 * compositions, its caret. So the textarea is the preedit's twin, not a
 * marker beside it: its left edge on the preedit's first cell, its line on
 * the preedit's row and a row high, in the grid's font, on one line
 * (`white-space: pre`, wide enough never to scroll), and spaced
 * (`letter-spacing`) so its text ends where the preedit's last cell does —
 * a wide character on two cells, as the grid holds it. Each character's
 * rect, the converting clause's among them, then falls on the clause drawn,
 * and the caret is at offset 0 on the anchor when nothing is composed.
 *
 * It used to be a pixel wide and put after the preedit, its text to scroll
 * so the caret stayed at its left edge: in the terminal its text wrapped
 * instead (it had no `white-space: pre`), one character a line, and a rect
 * could be rows below the text; in either, a clause's rect was the
 * textarea's own font's and a scroll's, not the preedit's cells.
 *
 * Everything here is set synchronously, in the composition event's own
 * handler: Chromium reports the bounds after the event, and on an auto-
 * commit the next composition starts in the same task.
 */

import type { Size } from "../../model/geometry";
import { preeditLayout } from "./preeditLayout";

export interface ImeTextareaPlace {
  /** The preedit's first cell, in the textarea's parent's pixels. */
  readonly left: number;
  readonly top: number;
  readonly cell: Size;
  /** The preedit, `""` between compositions. */
  readonly text: string;
  /** The grid's CSS font. */
  readonly font: string;
  /** The text's natural width in `font`, if it can be measured. */
  readonly measure?: (text: string, font: string) => number | undefined;
}

/**
 * How long a preedit's anchor is predicted past a commit the program has
 * not echoed or drawn: one that does not echo it as text is believed then.
 */
export const PREDICTION_TTL_MS = 500;

let measuring: CanvasRenderingContext2D | null | undefined;

/** The text's width in `font`, as a canvas sets it (none where there is no canvas). */
export function canvasMeasure(text: string, font: string): number | undefined {
  if (measuring === undefined) {
    try {
      measuring =
        typeof OffscreenCanvas === "undefined"
          ? null
          : (new OffscreenCanvas(1, 1).getContext(
              "2d",
            ) as unknown as CanvasRenderingContext2D | null);
    } catch {
      measuring = null;
    }
  }
  if (measuring === null) return undefined;
  measuring.font = font;
  return measuring.measureText(text).width;
}

/** The spacing that makes `text` take its cells in the grid. */
export function imeLetterSpacing(
  text: string,
  cellWidth: number,
  natural: number | undefined,
): number {
  const count = [...text].length;
  if (count === 0 || natural === undefined) return 0;
  return (preeditLayout(text).cells * cellWidth - natural) / count;
}

export function placeImeTextarea(
  input: HTMLTextAreaElement,
  place: ImeTextareaPlace,
): void {
  const { cell, text, font } = place;
  const s = input.style;
  s.left = `${String(place.left)}px`;
  s.top = `${String(place.top)}px`;
  s.height = `${String(cell.height)}px`;
  // The shorthand resets the line's height: it goes first.
  if (s.font !== font) s.font = font;
  s.lineHeight = `${String(cell.height)}px`;
  // Its line, never wrapped or scrolled: a character's rect is its cell's.
  s.whiteSpace = "pre";
  const cells = preeditLayout(text).cells;
  s.width = `${String((cells + 2) * cell.width)}px`;
  const natural =
    text === "" ? undefined : (place.measure ?? canvasMeasure)(text, font);
  s.letterSpacing = `${String(imeLetterSpacing(text, cell.width, natural))}px`;
}
