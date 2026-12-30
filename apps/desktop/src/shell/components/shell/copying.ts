/**
 * What a failure's buttons say once 「詳細をコピー」 is pressed: the copy
 * leaves the failure where it is, so its own button says it was done, in place,
 * and is itself again a moment later.
 */

import { useEffect, useState } from "react";
import type { NoticeButton, Wording } from "../../../model/notice";
import { failureNotice } from "../../failure";
import {
  COPIED_LABEL,
  COPIED_SHOWN_MS,
  COPY_FAILED,
} from "../../../model/noticeWords";

/**
 * What was copied last (`done`, to begin with), for as long as a copy says it
 * was done.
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
 * One that failed says nothing and goes to `fail`: "Copied" is never said of a
 * clipboard that was not written.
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

export const useCopySaying = (
  say: (failure: Wording) => void,
): ReturnType<typeof useCopy> =>
  useCopy((error) => {
    say(failureNotice(error, COPY_FAILED));
  });

export function useCopying(
  /** The button pressed already, as what draws them is made. */
  done?: number,
): {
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
