/**
 * A toast's time on screen.
 *
 * `general.notice_seconds` after it appears, or was last said again, it hides itself (it stays in the
 * notification history; see `main/shell/noticeBoard.ts`), `0` never. The clock stops while the
 * person is with it — the pointer over it, the keyboard in it, or words in it
 * selected (they are being copied) — and while it waits under a dialog or a
 * picker (`held`), where it cannot be read or pressed. After that it runs on
 * from where it stopped, with at least `RESUME_FLOOR_MS` left, so a toast does
 * not vanish the instant the pointer moves off it or the dialog closes.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
} from "react";

/** The least time left once the person moves away from a toast. */
export const RESUME_FLOOR_MS = 2_000;

export interface AutoHide {
  readonly ref: (element: HTMLElement | null) => void;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  readonly onFocus: () => void;
  readonly onBlur: (event: FocusEvent) => void;
}

export function useAutoHide(
  seconds: number,
  onHide: () => void,
  /** How many times it was said again: each starts the clock over. */
  again = 0,
  /** A dialog or a picker stands over it. */
  held = false,
): AutoHide {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState(false);
  const element = useRef<HTMLElement | null>(null);
  const hideRef = useRef(onHide);
  hideRef.current = onHide;
  const remaining = useRef(seconds * 1000);
  // A new setting starts the clock over, and so does its being said again.
  const run = `${String(seconds)} ${String(again)}`;
  const forRun = useRef(run);
  if (forRun.current !== run) {
    forRun.current = run;
    remaining.current = seconds * 1000;
  }

  // Words selected inside the toast hold it, wherever the pointer went after.
  useEffect(() => {
    const changed = () => {
      const selection = document.getSelection();
      const node = element.current;
      setSelected(
        node !== null &&
          selection !== null &&
          !selection.isCollapsed &&
          (node.contains(selection.anchorNode) ||
            node.contains(selection.focusNode)),
      );
    };
    document.addEventListener("selectionchange", changed);
    return () => {
      document.removeEventListener("selectionchange", changed);
    };
  }, []);

  const paused = hovered || focused || selected || held;
  const wasPaused = useRef(false);
  if (paused) wasPaused.current = true;
  useEffect(() => {
    if (seconds <= 0 || paused) return undefined;
    const started = Date.now();
    const timer = setTimeout(
      () => {
        hideRef.current();
      },
      wasPaused.current
        ? Math.max(RESUME_FLOOR_MS, remaining.current)
        : remaining.current,
    );
    return () => {
      clearTimeout(timer);
      // Not when the clock started over: what is left is the whole of it.
      if (forRun.current !== run) return;
      remaining.current -= Date.now() - started;
    };
  }, [paused, seconds, run]);

  return {
    ref: useCallback((node: HTMLElement | null) => {
      element.current = node;
    }, []),
    onPointerEnter: () => {
      setHovered(true);
    },
    onPointerLeave: () => {
      setHovered(false);
    },
    onFocus: () => {
      setFocused(true);
    },
    onBlur: (event) => {
      // Focus moving between the toast's own buttons is still in the toast.
      if (
        event.relatedTarget instanceof Node &&
        element.current?.contains(event.relatedTarget)
      ) {
        return;
      }
      setFocused(false);
    },
  };
}
