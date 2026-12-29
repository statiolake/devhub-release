/**
 * What the document does with a question that comes up by itself
 * (`model/quiet.ts`: it takes nothing the person was doing), said once for
 * all of them:
 *
 * - `Waits`: main's sheets and questions (`main/shell/modals.ts`). Main
 *   decides when the keyboard is one's and says so (`OpenModal.waits`); while
 *   the keys stay where they were its field takes no focus
 *   (`picker/initialFocus.ts`) and the panes' keys are not said to be off
 *   (`keysOffPanes.ts`).
 * - `onceQuiet`: what is drawn in a region of its own and takes its keyboard
 *   by itself, a card of a conversation, a pane's failure. The document hears
 *   every key that could be meant for that region.
 * - `usePressGuard`: the pointer, on any of them, and on what never takes the
 *   keyboard by itself (a browser page's question, a notice).
 */

import { madeByPointer } from "./pointerDrag";
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { Quiet, TYPING_QUIET_MS } from "../../model/quiet";

/** Whether the sheet drawn here leaves the focus where it is; false: it has it. */
export const Waits = createContext(false);

export function useWaits(): boolean {
  return useContext(Waits);
}

/**
 * Call `passed` once no key was pressed in the document for `TYPING_QUIET_MS`, a
 * composition being one long key. Returns how to stop waiting.
 */
export function onceQuiet(passed: () => void): () => void {
  let composing = false;
  const stop = () => {
    quiet.stop();
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("compositionstart", began, true);
    window.removeEventListener("compositionend", ended, true);
  };
  const quiet = new Quiet(() => {
    stop();
    passed();
  });
  const key = () => {
    if (!composing) quiet.key();
  };
  const began = () => {
    composing = true;
    quiet.stop();
  };
  const ended = () => {
    composing = false;
    quiet.key();
  };
  window.addEventListener("keydown", key, true);
  window.addEventListener("compositionstart", began, true);
  window.addEventListener("compositionend", ended, true);
  return stop;
}

/** Tell main of each composition in the document (`Modals.compositionChanged`). */
export function tellCompositions(bridge: {
  compositionChanged(composing: boolean): void;
}): void {
  const tell = (event: Event) => {
    bridge.compositionChanged(event.type === "compositionstart");
  };
  window.addEventListener("compositionstart", tell, true);
  window.addEventListener("compositionend", tell, true);
}

/** Whether an act now is too soon on what appeared by itself at `appeared` (`performance.now`): it was meant for what was there. */
export function cameTooEarly(appeared: number): boolean {
  return performance.now() - appeared < TYPING_QUIET_MS;
}

/** The handlers of `usePressGuard`, for the element that is the question. */
export interface PressGuard {
  readonly onPointerDownCapture?: (event: PointerEvent) => void;
  readonly onMouseDownCapture?: (event: MouseEvent) => void;
  readonly onClickCapture?: (event: MouseEvent) => void;
}

/**
 * A press on what came up by itself, in its first `TYPING_QUIET_MS`, was meant for
 * what was there: nothing of it is pressed, and nothing takes the focus. The
 * whole press is judged by when it began. `byItself`, read as it appears:
 * whether it did.
 */
export function usePressGuard(byItself = true): PressGuard {
  const guards = useRef(byItself);
  const appeared = useRef(performance.now());
  return useMemo(() => {
    if (!guards.current) return {};
    let early = false;
    const swallow = (event: MouseEvent) => {
      if (!early) return;
      event.preventDefault();
      event.stopPropagation();
    };
    return {
      onPointerDownCapture: (event) => {
        early = cameTooEarly(appeared.current);
        if (early) event.stopPropagation();
      },
      onMouseDownCapture: swallow,
      // A click the keyboard made, or a script, is no press.
      onClickCapture: (event) => {
        if (madeByPointer(event)) swallow(event);
      },
    };
  }, []);
}
