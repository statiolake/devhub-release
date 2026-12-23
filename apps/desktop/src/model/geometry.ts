/**
 * Where things are drawn, in CSS pixels (a DIP of the window, at its zoom):
 * the one set of shapes main, the pages and the Editor say a place in. What
 * the pixels are counted from — the window, a page, an element — is the
 * holder's to say.
 *
 * Alike and not of these: a pane's place in its tab, counted in cells
 * (`CellRect`, `model/layoutPlaces.ts`), how deep something is cut from each
 * side (`Insets`, `shell/window/paneScene.ts`), and what Chromium's debugger
 * says of an element, in the web page's own pixels
 * (`main/browser/pagePoint.ts`).
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A place by its corner and its size: how one is laid. */
export interface LayoutRect extends Point, Size {}

/** The same place by its four edges: how one is compared or clipped. */
export interface Edges {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export function edgesOf(rect: LayoutRect): Edges {
  return {
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
  };
}

export function sameRect(
  one: LayoutRect | undefined,
  other: LayoutRect,
): boolean {
  return (
    one !== undefined &&
    one.x === other.x &&
    one.y === other.y &&
    one.width === other.width &&
    one.height === other.height
  );
}

/** `rect` as the style of an element placed absolutely. */
export function placedAt(rect: LayoutRect): {
  readonly left: string;
  readonly top: string;
  readonly width: string;
  readonly height: string;
} {
  return {
    left: `${String(rect.x)}px`,
    top: `${String(rect.y)}px`,
    width: `${String(rect.width)}px`,
    height: `${String(rect.height)}px`,
  };
}
