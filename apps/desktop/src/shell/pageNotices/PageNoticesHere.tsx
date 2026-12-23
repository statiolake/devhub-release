/**
 * The page notices of a document that says them itself
 * (`docs/page-notices.md`, "Where it is said"): a window of its own —
 * Settings, the Task Manager, the Token Manager — whose person is looking
 * at it and not at the notices of the window behind, and the phone, which
 * has no notification history.
 *
 * Each is the notice as a toast draws it (`NoticeParts`), for as long as
 * its page declares it: no clock, its close where the person may put it away
 * (×, Escape). One that stands until what it says is mended cannot float: it
 * would cover what mends it.
 *
 * `PageNoticesHere` is the window's page with its notices in a row of their
 * own under it, which covers nothing and moves nothing (`keepsPlace.ts`);
 * `PageNoticeItems` is
 * the same notices for a stack of the document's own (the phone's, under
 * its bar). Whichever is used, `useSayPageNoticesHere` is called once by
 * what the document always draws.
 */

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { isImeComposing } from "../../model/ime";
import { buttonOf, isOneLine, noticeLevelOf } from "../../model/notice";
import { NoticeClose, NoticeParts } from "../toasts/NoticeParts";
import {
  allPageNotices,
  noticePage,
  sayPageNoticesHere,
  watchPageNotices,
  type PageNotice,
} from "./registry";
import { copyDetail } from "./copyDetail";
import { useKeepsPlace } from "./keepsPlace";
import { usePressGuard } from "../window/byItself";
import "../styles/toast.css";

/** The document's page notices are drawn in it from now on, while mounted. */
export function useSayPageNoticesHere(): void {
  useEffect(() => sayPageNoticesHere(), []);
}

/** Every page's notices now. */
export function usePageNoticesHere(): readonly PageNotice[] {
  return useSyncExternalStore(watchPageNotices, allPageNotices);
}

/** The window's page, and under it its notices. */
export function PageNoticesHere({
  children,
}: {
  readonly children: ReactNode;
}) {
  useSayPageNoticesHere();
  const notices = usePageNoticesHere();
  const page = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLElement>(null);
  useKeepsPlace(page, row);
  return (
    <div className="page-with-notices">
      <div ref={page} className="page-over-notices">
        {children}
      </div>
      {notices.length === 0 ? null : (
        <section ref={row} className="page-notices-here" aria-label="通知">
          <PageNoticeItems notices={notices} />
        </section>
      )}
    </div>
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
          key={`${noticePage(notice) ?? ""}\u0000${notice.key}`}
          notice={notice}
        />
      ))}
    </>
  );
}

function PageNoticeView({ notice }: { readonly notice: PageNotice }) {
  const copy = copyDetail(notice);
  const actions = [
    ...(copy === undefined ? [] : [copy]),
    ...(notice.actions ?? []),
  ];
  const level = noticeLevelOf(notice);
  const close = notice.close;
  const guard = usePressGuard();
  return (
    <div
      className="notice toast"
      {...guard}
      data-page-notice={notice.key}
      data-level={level}
      data-quiet={isOneLine(notice) ? "" : undefined}
      // A failure interrupts, since the person may be waiting on what it is
      // about; the rest does not.
      role={level === "error" ? "alert" : "status"}
      onKeyDown={(event) => {
        if (close === undefined || event.key !== "Escape") return;
        if (isImeComposing(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <NoticeParts
        notice={{ ...notice, actions: actions.map(buttonOf) }}
        onAct={(index) => {
          actions[index]?.run();
        }}
        end={close === undefined ? null : <NoticeClose onClose={close} />}
      />
    </div>
  );
}
