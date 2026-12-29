/**
 * What a failure's buttons say once 「詳細をコピー」 is pressed: the copy leaves
 * the failure where it is, so its own button says it was done, in place, and
 * is itself again a moment later. A notice's buttons (`toasts/NoticeParts.tsx`)
 * and a surface's (`SurfaceState.tsx`) alike.
 */

import { useEffect, useState } from "react";
import type { NoticeButton } from "../../../model/notice";
import { COPIED_LABEL, COPIED_SHOWN_MS } from "../../../model/noticeWords";

/**
 * What was copied last (`done`, to begin with), for as long as a copy says it
 * was done; and what says one was.
 */
export function useCopied<T>(
  done?: T,
): readonly [copied: T | undefined, say: (what: T) => void] {
  const [copied, setCopied] = useState(done);
  useEffect(() => {
    if (copied === undefined) return;
    const timer = setTimeout(() => {
      setCopied(undefined);
    }, COPIED_SHOWN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);
  return [copied, setCopied];
}

/**
 * One button's copy: `copied` for as long as it says it was done, from each
 * press on again. One that failed says nothing and goes to `fail`: "Copied"
 * is never said of a clipboard that was not written.
 */
export function useCopy(
  fail: (error: unknown) => void,
): readonly [copied: boolean, copy: (written: Promise<unknown>) => void] {
  const [copied, setCopied] = useCopied<object>();
  return [
    copied !== undefined,
    (written) => {
      void written.then(() => setCopied({}), fail);
    },
  ];
}

export function useCopying(
  /** The button pressed already, as what draws them is made. */
  done?: number,
): {
  /** What `button`, the one at `index`, says now. */
  readonly said: (button: NoticeButton, index: number) => string;
  readonly pressed: (button: NoticeButton, index: number) => void;
} {
  const [copied, setCopied] = useCopied(done);
  return {
    said: ({ label, copies }, index) =>
      copies === true && copied === index ? COPIED_LABEL : label,
    pressed: ({ copies }, index) => {
      if (copies === true) setCopied(index);
    },
  };
}
