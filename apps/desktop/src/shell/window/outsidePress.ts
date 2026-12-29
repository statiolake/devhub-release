/**
 * How what stands over the page is left by the pointer: a press outside it.
 * (By the keyboard: `components/shell/leavesBy.ts`.)
 *
 * Outside is everywhere but
 * - in it, and in what stands over it: a float laid over a box of it is a part
 *   of it (`slotOrigin`), and one over the whole window (a picture opened
 *   large, a sheet) takes its presses for itself;
 * - on what opened it (`opener`): that press closes it, or moves it, by its
 *   own click. Closed by the press first, it would be opened again by the
 *   click after it.
 * The mouse's side buttons are no press: they are Back and Forward
 * (`historyButtons.ts`), which close what they leave. A finger's press is its
 * tap: one that scrolls has pressed nothing.
 */

import { useEffect, useRef, type RefObject } from "react";
import { historyDirectionOfButton } from "../historyButtons";
import { floatLayer, slotOrigin } from "./floats";
import { byFinger } from "../coarsePointer";

function outside(target: Element, inside: readonly (Element | null)[]) {
  const layer = floatLayer(target.ownerDocument);
  for (let at: Element | undefined = target; at !== undefined; ) {
    const here: Element = at;
    if (inside.some((box) => box?.contains(here) === true)) return false;
    if (!layer.contains(here)) return true;
    const origin = slotOrigin(here);
    if (origin === undefined) return false;
    at = origin;
  }
  return true;
}

/** While `open`, `leave` at a press outside `inside` and what `opener` says opened it. */
export function useOutsidePress(
  open: boolean,
  leave: () => void,
  inside: readonly RefObject<Element | null>[],
  opener?: (pressed: Element) => boolean,
): void {
  const now = useRef({ leave, inside, opener });
  useEffect(() => {
    now.current = { leave, inside, opener };
  });
  useEffect(() => {
    if (!open) return undefined;
    let finger = false;
    const pressed = ({ target, button }: MouseEvent) => {
      if (!(target instanceof Element)) return;
      if (historyDirectionOfButton(button) !== undefined) return;
      const { leave, inside, opener } = now.current;
      if (opener?.(target) === true) return;
      if (
        outside(
          target,
          inside.map((ref) => ref.current),
        )
      )
        leave();
    };
    const down = (event: PointerEvent) => {
      finger = byFinger(event);
      if (!finger) pressed(event);
    };
    const click = (event: MouseEvent) => {
      if (finger) pressed(event);
      finger = false;
    };
    // On its way down: nothing it lands on can keep it from being heard.
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click, true);
    };
  }, [open]);
}
