/**
 * A press on what lies around a dialog, a sheet or a picture opened large
 * leaves it: a click that both began and ended there, so words dragged out
 * of it leave nothing. By the click, not the press: the press's click would
 * land on whatever is under it once it is gone.
 */

import { useRef, type MouseEvent } from "react";

/** What the element that covers the page is spread with. `around`: whether `target`, within it, is of the backdrop too. */
export function useBackdropPress(
  leave: () => void,
  around: (target: EventTarget) => boolean = () => false,
): {
  readonly onMouseDown: (event: MouseEvent) => void;
  readonly onClick: (event: MouseEvent) => void;
} {
  const pressed = useRef<EventTarget | null>(null);
  const on = ({ target, currentTarget }: MouseEvent) =>
    target === currentTarget || around(target);
  return {
    onMouseDown: (event) => {
      pressed.current = event.target;
      // What had the keys in it keeps them.
      if (on(event)) event.preventDefault();
    },
    onClick: (event) => {
      const from = pressed.current;
      pressed.current = null;
      if (from === event.target && on(event)) leave();
    },
  };
}
