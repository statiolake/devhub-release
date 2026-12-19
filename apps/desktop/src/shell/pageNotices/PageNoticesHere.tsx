/**
 * The page notices of a document that says them itself
 * (`docs/page-notices.md`, "Where it is said"): a window of its own —
 * Settings, the Task Manager, the Token Manager — whose person is looking
 * at it and not at the notices of the window behind, and the phone, which
 * has no notification history.
 *
 * Each is the notice as a toast draws it (`NoticeParts`, on the float's
 * ground), for as long as its page declares it: no clock, its close where
 * the person may put it away (×, Escape). Nothing in these documents is a
 * live page, so the float stops nothing under it.
 *
 * `PageNoticesHere` is the window's top-right stack; `PageNoticeItems` is
 * the same notices for a stack of the document's own (the phone's, under
 * its bar). Whichever is used, `useSayPageNoticesHere` is called once by
 * what the document always draws.
 */

import { useEffect, useSyncExternalStore } from "react";
import { isImeComposing } from "../accessibility/ime";
import { isOneLine, NoticeClose, NoticeParts } from "../toasts/NoticeParts";
import {
  allPageNotices,
  pageOf,
  sayPageNoticesHere,
  watchPageNotices,
  type PageNotice,
} from "./registry";
import "../styles/toast.css";

/** The document's page notices are drawn in it from now on, while mounted. */
export function useSayPageNoticesHere(): void {
  useEffect(() => sayPageNoticesHere(), []);
}

/** Every page's notices now. */
export function usePageNoticesHere(): readonly PageNotice[] {
  return useSyncExternalStore(watchPageNotices, allPageNotices);
}

/** The window's stack, at its top right. */
export function PageNoticesHere() {
  useSayPageNoticesHere();
  const notices = usePageNoticesHere();
  if (notices.length === 0) return null;
  return (
    <section className="page-notices-here" aria-label="通知">
      <PageNoticeItems notices={notices} />
    </section>
  );
}

export function PageNoticeItems({
  notices,
}: {
  readonly notices: readonly PageNotice[];
}) {
  return (
    <>
      {notices.map((notice) => (
        <PageNoticeView
          key={`${pageOf(notice) ?? ""}\u0000${notice.key}`}
          notice={notice}
        />
      ))}
    </>
  );
}

function PageNoticeView({ notice }: { readonly notice: PageNotice }) {
  const actions = notice.actions ?? [];
  const content = {
    summary: notice.summary,
    detail: notice.detail,
    level: notice.level,
    actions: actions.map((one) => one.label),
  };
  const close = notice.close;
  return (
    <div
      className="notice toast"
      data-page-notice={notice.key}
      data-level={notice.level}
      data-quiet={isOneLine(content) ? "" : undefined}
      // A failure interrupts, since the person may be waiting on what it is
      // about; the rest does not.
      role={notice.level === "error" ? "alert" : "status"}
      onKeyDown={(event) => {
        if (close === undefined || event.key !== "Escape") return;
        if (isImeComposing(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <NoticeParts
        notice={content}
        onAct={(index) => {
          actions[index]?.run();
        }}
        end={close === undefined ? null : <NoticeClose onClose={close} />}
      />
    </div>
  );
}
