/** The canvases jsdom has no context for. */

import { vi } from "vitest";

/** A context that draws nothing, in which every text is `width` wide. */
export function drawsNothing(width: number): CanvasRenderingContext2D {
  const nothing = {} as CanvasRenderingContext2D;
  return new Proxy(nothing, {
    get: (_nothing, key) =>
      key === "measureText"
        ? () => ({ width })
        : key === "getImageData"
          ? () => ({ data: new Uint8ClampedArray(4) })
          : () => undefined,
    set: () => true,
  });
}

/** Every canvas of the document has this context, or none. */
export function everyCanvas(context: CanvasRenderingContext2D | null): void {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
}
