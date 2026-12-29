import { fireEvent } from "@testing-library/react";

/** The one finger or mouse of these tests, at a point of the window. */
const at = (clientX: number, clientY: number) => ({
  clientX,
  clientY,
  pointerId: 1,
});

/** The main button goes down on `target`. */
export const pressAt = (
  target: Element,
  x: number,
  y: number,
  over: PointerEventInit = {},
) => fireEvent.pointerDown(target, { button: 0, ...at(x, y), ...over });

/** The pointer moves over `target` with the button held. */
export const dragOver = (
  target: Element,
  x: number,
  y: number,
  over: PointerEventInit = {},
) => fireEvent.pointerMove(target, { buttons: 1, ...at(x, y), ...over });
