/**
 * The Orchestrator's board as a navigation stack: a page under, and one pushed
 * over it.
 *
 * `push` is also where it rests; on `pop` the page over goes back off to the
 * right before it unmounts. The pane's width is the layout's and none of this
 * touches it: only the two layers move (`orchestratorScreen.css`, "the stack").
 */

import { focusIsOurs } from "../window/focusAt";
import type { NavigationDirection } from "../../model/navigationHistory";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { motionMs } from "../motion";

export type Nav = "idle" | "push" | "pop";

export interface NavStack<T> {
  /** Kept through a pop, so it slides out whole. */
  readonly shown: T | undefined;
  readonly nav: Nav;
  /**
   * The page over was there when the stack mounted (`initial`): it is shown as
   * it was left, with no slide in.
   */
  readonly restored: boolean;
  /**
   * The way the last move went when Back or Forward made it against the stack's
   * grain (an item pushed by Back, the page under shown by Forward): what Back
   * brings comes in from the leading edge, as a browser's does
   * (`orchestratorScreen.css`). Undefined for the ordinary push and pop.
   */
  readonly arrived: NavigationDirection | undefined;
  readonly open: (item: T, arrived?: "back") => void;
  /**
   * Focus goes back to what opened the page over, or to `returnTo` when another
   * item is the one to land on.
   */
  readonly close: (returnTo?: T, arrived?: "forward") => void;
}

/**
 * `findReturn` finds, on the page under, the element that opened an item: focus
 * goes back to it on return, but only when focus was in the pane, so nothing is
 * taken from elsewhere. `initial` is what was open when the pane was last left
 * (`orchestratorMemory.ts`).
 */
export function useNavStack<T>(
  pane: RefObject<HTMLElement | null>,
  findReturn: (item: T) => HTMLElement | null | undefined,
  initial?: T,
): NavStack<T> {
  const [shown, setShown] = useState<T | undefined>(initial);
  const [nav, setNav] = useState<Nav>(initial === undefined ? "idle" : "push");
  const [restored, setRestored] = useState(initial !== undefined);
  const [arrived, setArrived] = useState<NavigationDirection | undefined>(
    undefined,
  );
  const popTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returnTo = useRef<T | undefined>(undefined);
  const find = useRef(findReturn);
  find.current = findReturn;
  const open = useCallback((item: T, how?: "back") => {
    clearTimeout(popTimer.current);
    setArrived(how);
    returnTo.current = undefined;
    setRestored(false);
    setShown(item);
    setNav("push");
  }, []);
  const close = useCallback(
    (landOn?: T, how?: "forward") => {
      if (shown === undefined) return;
      setArrived(how);
      returnTo.current = focusIsOurs(pane.current)
        ? (landOn ?? shown)
        : undefined;
      setRestored(false);
      clearTimeout(popTimer.current);
      // As long as its animation runs (`orchestratorScreen.css`, "the stack").
      const over = motionMs("--motion-slow");
      if (over === 0) {
        setShown(undefined);
        setNav("idle");
        return;
      }
      setNav("pop");
      popTimer.current = setTimeout(() => {
        setShown(undefined);
        setNav("idle");
      }, over);
    },
    [shown, pane],
  );
  useEffect(() => () => clearTimeout(popTimer.current), []);
  useLayoutEffect(() => {
    if (nav === "push" || returnTo.current === undefined) return;
    const item = returnTo.current;
    returnTo.current = undefined;
    find.current(item)?.focus({ preventScroll: true });
  }, [nav]);
  return { shown, nav, restored, arrived, open, close };
}
