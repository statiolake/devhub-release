import type { Edges, Size } from "../model/geometry";

/**
 * The CSS `zoom` an element is drawn at (the Agent panes' zoom is one on
 * their region, `model/terminalZoom.ts`): how many of the window's pixels one
 * of the element's own is. Boxes (`getBoundingClientRect`), the pointer and
 * the wheel are in the window's pixels; what the element lays out and draws
 * (a cell, a style's length) is in its own.
 */
export function cssZoom(element: Element): number {
  const zoom = (element as { currentCSSZoom?: number }).currentCSSZoom;
  return zoom !== undefined && Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/** `length` of the window's pixels (how far the pointer went), in the element's own. */
export function ownPixels(element: Element, length: number): number {
  return length / cssZoom(element);
}

/**
 * The element's box, or `box` (a match's, the pointer's), in the element's
 * own pixels: what it is measured by wherever it meets a style's length, a
 * scroll offset, `offsetWidth` and its like, or a size in px. Boxes are told
 * against each other as they are.
 */
export function ownBox(
  element: Element,
  box: Edges & Size = element.getBoundingClientRect(),
): Edges & Size {
  const own = (length: number) => ownPixels(element, length);
  return {
    left: own(box.left),
    top: own(box.top),
    right: own(box.right),
    bottom: own(box.bottom),
    width: own(box.width),
    height: own(box.height),
  };
}

/** How many of the screen's pixels one of the window's is. */
export function screenDensity(): number {
  // 0 in a document no screen draws.
  return globalThis.devicePixelRatio || 1;
}

/** How many of the screen's pixels one of `element`'s own is: a zoomed one is drawn at its own density. */
export function devicePixels(element: Element): number {
  return screenDensity() * cssZoom(element);
}

/** `length` moved onto the edge of a pixel of a screen of `density`. */
export function onPixel(length: number, density: number): number {
  return Math.round(length * density) / density;
}

/** What the document's root says of the CSS property `name` (a token), or "" where there is no document. */
export function rootProperty(name: string): string {
  if (typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}
