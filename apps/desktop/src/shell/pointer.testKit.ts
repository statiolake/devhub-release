import { act, fireEvent } from "@testing-library/react";

/** The one finger or mouse of these tests, at a point of the window. */
const at = (clientX: number, clientY: number) => ({
  clientX,
  clientY,
  pointerId: 1,
});

export const pressAt = (
  target: Element | Window,
  x: number,
  y: number,
  over: PointerEventInit = {},
) => fireEvent.pointerDown(target, { button: 0, ...at(x, y), ...over });

/** No button is down. */
export const hoverAt = (target: Element, x: number, y: number) =>
  fireEvent.pointerMove(target, at(x, y));

export const dragOver = (
  target: Element | Window,
  x: number,
  y: number,
  over: PointerEventInit = {},
) => fireEvent.pointerMove(target, { buttons: 1, ...at(x, y), ...over });

export const liftAt = (
  target: Element | Window,
  x: number,
  y: number,
  over: PointerEventInit = {},
) => fireEvent.pointerUp(target, { button: 0, ...at(x, y), ...over });

/**
 * What else a pointer that has pressed does, `target` hearing each event in
 * turn: what they changed is drawn after the last.
 */
export const pointerDoes = (
  target: EventTarget,
  ...events: readonly (readonly [type: string, more?: PointerEventInit])[]
): void => {
  act(() => {
    for (const [type, more] of events)
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          buttons: type === "pointermove" ? 1 : 0,
          bubbles: true,
          ...more,
        }),
      );
  });
};
