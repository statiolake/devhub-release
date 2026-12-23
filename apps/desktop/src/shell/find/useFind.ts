/**
 * A page's find: whether its bar is open, and the find commands on it
 * (`finds.ts`). Closing gives the keyboard back to where it was when the bar
 * opened, else to the page's own input.
 */

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { FindAct } from "../../ipc/window";
import type { FindBarHandle } from "./FindBar";
import { registerFind } from "./finds";

export interface PageFinding {
  readonly finding: boolean;
  /** The bar's, while it is open. */
  readonly bar: RefObject<FindBarHandle | null>;
  readonly close: () => void;
  readonly act: (act: FindAct) => void;
}

export function useFind({
  element,
  shown,
  focus,
}: {
  /** Something of the page, for the region it is in. */
  readonly element: RefObject<HTMLElement | null>;
  /** The page is on screen and nothing of its own is over it. */
  readonly shown: boolean;
  /** Put the keyboard on the page's own input. */
  readonly focus: () => void;
}): PageFinding {
  const [finding, setFinding] = useState(false);
  const bar = useRef<FindBarHandle>(null);
  const before = useRef<HTMLElement | null>(null);
  // Opened: the keyboard goes to its field. One still leaving from the last
  // time is the same bar again, its words selected.
  useLayoutEffect(() => {
    if (finding) bar.current?.focus();
  }, [finding]);
  const act = useCallback(
    (asked: FindAct) => {
      if (asked !== "open") {
        bar.current?.step(asked === "next" ? 1 : -1);
        return;
      }
      if (finding) {
        bar.current?.focus();
        return;
      }
      const active = document.activeElement;
      before.current =
        active instanceof HTMLElement && element.current?.contains(active)
          ? active
          : null;
      setFinding(true);
    },
    [finding, element],
  );
  const close = useCallback(() => {
    setFinding(false);
    const was = before.current;
    before.current = null;
    if (was?.isConnected === true) was.focus();
    else focus();
  }, [focus]);
  useLayoutEffect(
    () =>
      shown
        ? registerFind({ element: () => element.current, open: finding, act })
        : undefined,
    [shown, finding, act, element],
  );
  return { finding, bar, close, act };
}
