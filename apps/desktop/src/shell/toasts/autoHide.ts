/**
 * A toast's time on screen (`docs/window-and-pages.md`, "The notices hide
 * themselves into the notification history"). The clock also stops under a
 * dialog or a picker (`held`), where the toast cannot be read or pressed.
 */

import { staysIn } from "../window/focusAt";
import { wordsSelected } from "../selection";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
} from "react";

/**
 * The least time left once the person moves away from a toast, or the dialog
 * closes: it does not vanish that instant.
 */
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
  again = 0,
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

  useEffect(() => {
    const changed = () => {
      const node = element.current;
      setSelected(node !== null && wordsSelected(node));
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
      if (staysIn(element.current, event)) return;
      setFocused(false);
    },
  };
}
