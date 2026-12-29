/**
 * The Orchestrator screen's left pane as a navigation stack: a page under
 * (the board, the file tree) and one pushed over it (an escalation, a file).
 *
 * Where the stack is: on the page under (`idle`), a page pushed over it
 * (`push`, which is also where it rests), or the page over going back off to
 * the right (`pop`) before it unmounts. The pane's width is the layout's
 * (`.orchestrator-board`) and none of this touches it: only the two layers
 * move, by transform and opacity (`orchestratorScreen.css`, "the stack").
 */

import { isNowhere } from "../window/focusAt";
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

/** Whether focus is where the pane may move it: inside it, or nowhere. */
export function focusIsOurs(pane: HTMLElement | null): boolean {
  const active = document.activeElement;
  return pane !== null && (isNowhere(active) || pane.contains(active));
}

export interface NavStack<T> {
  /** What is on the page over, kept through a pop so it slides out whole. */
  readonly shown: T | undefined;
  readonly nav: Nav;
  /** What Back last left, for Forward. */
  readonly forward: T | undefined;
  /**
   * The page over was there when the stack mounted (`initial`): it is
   * where the pane was left, so it is shown as it was — no slide in.
   */
  readonly restored: boolean;
  /**
   * The way the last move went when Back or Forward made it against the
   * stack's grain — an item pushed by Back, the page under shown by
   * Forward — so the motion runs by direction, as a browser's does: what
   * Back brings comes in from the leading edge (`orchestratorScreen.css`).
   * Undefined for the ordinary push and pop.
   */
  readonly arrived: NavigationDirection | undefined;
  readonly open: (item: T, arrived?: "back") => void;
  /**
   * Back to the page under. Focus goes back to what opened the page over,
   * or to `returnTo` when another item is the one to land on.
   */
  readonly close: (returnTo?: T, arrived?: "forward") => void;
}

/**
 * One stack. `findReturn` finds, on the page under, the element that opened
 * an item (a card, a row): focus goes back to it on return — but only when
 * focus was in the pane, so nothing is taken from elsewhere. `initial` is
 * what was open over the page under when the pane was last left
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
  const [forward, setForward] = useState<T | undefined>(undefined);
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
    setForward(undefined);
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
      setForward(shown);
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
  // Back on the page under: focus goes to what opened the page over.
  useLayoutEffect(() => {
    if (nav === "push" || returnTo.current === undefined) return;
    const item = returnTo.current;
    returnTo.current = undefined;
    find.current(item)?.focus({ preventScroll: true });
  }, [nav]);
  return { shown, nav, forward, restored, arrived, open, close };
}
