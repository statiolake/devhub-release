/**
 * Where things are drawn, in CSS pixels (a DIP of the window, at its zoom):
 * the one set of shapes main, the pages and the Editor say a place in. What
 * the pixels are counted from — the window, a page, an element — is the
 * holder's to say.
 *
 * Alike and not of these: a pane's place in its tab, counted in cells
 * (`CellRect`, `model/layoutPlaces.ts`), how deep something is cut from each
 * side (`Cuts`, `shell/window/paneScene.ts`), and what Chromium's debugger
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

/** A terminal's size, in cells. */
export interface GridSize {
  readonly cols: number;
  readonly rows: number;
}

export function sameGrid(a: GridSize, b: GridSize): boolean {
  return a.cols === b.cols && a.rows === b.rows;
}

/** Whether two points are one; two that are nowhere are too. */
export function samePoint(a: Point | undefined, b: Point | undefined): boolean {
  return a?.x === b?.x && a?.y === b?.y;
}

export function sameSize(a: Size, b: Size): boolean {
  return a.width === b.width && a.height === b.height;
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

/** Where a box's top left corner is put, as CSS says it. */
export type Corner = Pick<Edges, "left" | "top">;

/** Where an element's box is, in whole pixels: what main lays something over. */
export function wholeRect(box: Size & Corner): LayoutRect {
  return {
    x: Math.round(box.left),
    y: Math.round(box.top),
    width: Math.round(box.width),
    height: Math.round(box.height),
  };
}

/** All of something `size` big, counted from its own corner. */
export function wholeOf({ width, height }: Size): LayoutRect {
  return { x: 0, y: 0, width, height };
}

/** Whether `box` has no area: an element not laid out measures so, and is nowhere; a picture that says so has no size of its own. */
export function hasNoArea({ width, height }: Size): boolean {
  return width <= 0 || height <= 0;
}

export function edgesOf(rect: LayoutRect): Edges {
  return {
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
  };
}

/** Whether `point` is over `rect`: its far edges are the next one's. */
export function within(point: Point, rect: LayoutRect): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  );
}

export function sameRect(
  one: LayoutRect | undefined,
  other: LayoutRect,
): boolean {
  return one !== undefined && samePoint(one, other) && sameSize(one, other);
}

export function sameEdges(a: Edges, b: Edges): boolean {
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom
  );
}

/** Whether two boxes share any area. */
export function boxesOverlap(a: LayoutRect, b: LayoutRect): boolean {
  return edgesOverlap(edgesOf(a), edgesOf(b));
}

/** The same of two boxes known by their edges. */
export function edgesOverlap(a: Edges, b: Edges): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/** Whether `inner` lies wholly in `outer`. */
export function liesWithin(inner: Edges, outer: Edges): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.right <= outer.right &&
    inner.bottom <= outer.bottom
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
