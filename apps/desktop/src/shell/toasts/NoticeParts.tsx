/**
 * What a notice is made of, drawn once: its mark, its summary, its detail
 * and its buttons (`docs/design-language.md`, "Notice and notice history").
 *
 * The notice on screen (`ToastStack.tsx`), its entry in the notification
 * history (`picker/NotificationHistory.tsx`) and a page's notice in a
 * window of its own or on the phone (`pageNotices/PageNoticesHere.tsx`)
 * are the same content with the same actions, so
 * all three draw these parts and differ only in what is at the summary's
 * end (`end`): the close on screen (`NoticeClose`), the time in the
 * history. The parts lay themselves on the grid of `.notice`
 * (`styles/toast.css`).
 */

import { Answers } from "../components/shell/Answers";
import { useEffect, useState } from "react";
import { COPIED_LABEL, COPY_DETAIL_LABEL } from "../../model/noticeWords";
import type { ReactNode } from "react";
import type { NoticeLevel } from "../../ipc/contract";

/** A notice's content, as main's board says it. */
export interface NoticeContent {
  readonly summary: string;
  readonly detail?: string;
  readonly level: NoticeLevel;
  /** The buttons' labels, in reading order; the notice's own answer last. */
  readonly actions: readonly string[];
}

/** An info with nothing but its summary: the one-line form. */
export function isOneLine(notice: NoticeContent): boolean {
  return (
    notice.level === "info" && !notice.detail && notice.actions.length === 0
  );
}

/** How long 詳細をコピー says it was done. */
const COPIED_SHOWN_MS = 2000;

export function NoticeParts({
  notice,
  end,
  onAct,
  done,
}: {
  readonly notice: NoticeContent;
  /** What is at the summary's end: the close, or the time. */
  readonly end: ReactNode;
  /** Button `index` was pressed. */
  readonly onAct: (index: number) => void;
  /** A button already pressed that left the notice as it was: it says so. */
  readonly done?: number;
}) {
  // 詳細をコピー leaves the notice where it is: its own button says it was
  // done, in place, and is itself again a moment later.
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
  const buttons = notice.actions.map((label, index) => (
    <button
      // The labels are the notice's own, in its order.
      key={`${String(index)}:${label}`}
      type="button"
      className="mac-button toast-action"
      onClick={() => {
        if (label === COPY_DETAIL_LABEL) setCopied(index);
        onAct(index);
      }}
    >
      {label === COPY_DETAIL_LABEL && copied === index ? COPIED_LABEL : label}
    </button>
  ));
  return (
    <>
      <span
        className={`toast-mark mac-severity mac-severity-${notice.level}`}
        aria-hidden="true"
      />
      <p className="toast-summary">{notice.summary}</p>
      {end}
      {/* The summary says what happened; the detail why, and what to do. */}
      {notice.detail ? <p className="toast-detail">{notice.detail}</p> : null}
      {/* The answers, on a row of their own (`Answers`): the notice's own
          answer is the one that goes on, and is its last (`NoticeBoard`);
          what comes before it (詳細をコピー, a second way) is beside it. */}
      {notice.actions.length === 0 ? null : (
        <Answers
          className="toast-actions"
          by={{
            alternative: buttons.slice(0, -1),
            default: buttons.at(-1),
          }}
        />
      )}
    </>
  );
}

/** The close at a notice's summary's end: the one small icon button. */
export function NoticeClose({ onClose }: { readonly onClose: () => void }) {
  return (
    <button
      type="button"
      className="mac-icon-button toast-close"
      aria-label="閉じる"
      onClick={onClose}
    >
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      </svg>
    </button>
  );
}
