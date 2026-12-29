import { fireEvent } from "@testing-library/react";

/**
 * The scroller's geometry, as a browser keeps it: the position is clamped to
 * what the content allows. It starts at the end, and the surface is told so.
 */
export function scrollerGeometry(element: HTMLElement) {
  let height = 1_000;
  let view = 200;
  let top = height - view;
  const clamp = () => {
    top = Math.max(0, Math.min(top, height - view));
  };
  Object.defineProperty(element, "clientHeight", { get: () => view });
  Object.defineProperty(element, "scrollHeight", { get: () => height });
  Object.defineProperty(element, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = value;
      clamp();
    },
  });
  fireEvent.scroll(element);
  return {
    /** Content grows, and nothing has followed it yet. */
    grow(by: number) {
      height += by;
    },
    /** Content shrinks: the position is clamped, and a scroll is due. */
    shrink(by: number) {
      height -= by;
      clamp();
    },
    /** The view gets taller (the composer emptied by a send). */
    widenView(by: number) {
      view += by;
      clamp();
    },
    /** A scroll nobody made (anchoring, a clamp), read now. */
    moved(value = top) {
      top = value;
      clamp();
      fireEvent.scroll(element);
    },
    /** The person turning the wheel to `value`. */
    wheelTo(value: number) {
      fireEvent.wheel(element, { deltaY: value < top ? -100 : 100 });
      top = value;
      clamp();
      fireEvent.scroll(element);
    },
    get top() {
      return top;
    },
    bottom: () => height - view,
  };
}
