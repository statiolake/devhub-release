/**
 * A page drawn at a CSS zoom, for a test: jsdom has none, so without this
 * nothing in the page is zoomed and a test says nothing of one.
 */

/** Every element is drawn at `zoom`, until what this returns is called. */
export function drawnAt(zoom: number): () => void {
  Object.defineProperty(Element.prototype, "currentCSSZoom", {
    configurable: true,
    value: zoom,
  });
  return () => {
    Reflect.deleteProperty(Element.prototype, "currentCSSZoom");
  };
}
