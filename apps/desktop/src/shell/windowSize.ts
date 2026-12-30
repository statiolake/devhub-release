import type { Size } from "../model/geometry";

/** In CSS pixels. */
export const windowSize = (): Size => ({
  width: window.innerWidth,
  height: window.innerHeight,
});
