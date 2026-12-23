/**
 * What a window shows of something that goes on moving: asked for again while
 * the window can be seen, and not at all while it is hidden, minimised or
 * covered (Chromium says `hidden` for each).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Wording } from "../../model/notice";
import { failureNotice } from "../failure";

export interface Polled<T> {
  /** The last answer, the one before while another question is asked. */
  readonly value: T | undefined;
  /** Why there is none yet: the readings go on, and `again` is one now. */
  readonly failure: Wording | undefined;
  readonly again: () => void;
}

/**
 * Asks now, and `everyMs` after each answer, one at a time; another `ask` is
 * another question, asked at once. Until something has been read a failure is
 * the surface's to show (`failure`); later ones are said over what is shown
 * (`onError`), under `unread`.
 */
export function usePolled<T>(
  ask: () => Promise<T>,
  {
    everyMs,
    unread,
    onError,
  }: {
    readonly everyMs: number;
    readonly unread: string;
    readonly onError: (failure: Wording) => void;
  },
): Polled<T> {
  const [value, setValue] = useState<T>();
  const [failure, setFailure] = useState<Wording>();
  const shown = useRef(false);
  const take = useRef<() => void>(undefined);
  useEffect(() => {
    let current = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      clearTimeout(timer);
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      void ask()
        .then(
          (answer) => {
            if (!current) return;
            shown.current = true;
            setValue(answer);
            setFailure(undefined);
          },
          (error: unknown) => {
            if (!current) return;
            const said = failureNotice(error, unread);
            if (shown.current) onError(said);
            else setFailure(said);
          },
        )
        .finally(() => {
          inFlight = false;
          if (current && document.visibilityState === "visible")
            timer = setTimeout(next, everyMs);
        });
    };
    const visibility = () => {
      if (document.visibilityState === "visible") next();
      else clearTimeout(timer);
    };
    take.current = next;
    setFailure(undefined);
    next();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [ask, everyMs, unread, onError]);
  const again = useCallback(() => {
    setFailure(undefined);
    take.current?.();
  }, []);
  return { value, failure, again };
}
