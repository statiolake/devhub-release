/**
 * The page notices of a document that says them itself (`docs/page-notices.md`,
 * "Where it is said").
 *
 * `PageNoticesHere` puts them in a row under the window's page
 * (`keepsPlace.ts`); `PageNoticeItems` are for a stack of the document's own
 * (the phone's, under its bar), whose document calls `useSayPageNoticesHere`
 * once itself.
 */

import { leavesBy } from "../components/shell/leavesBy";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { buttonOf, isOneLine, noticeLevelOf } from "../../model/notice";
import { NoticeClose, NoticeParts, noticeRole } from "../toasts/NoticeParts";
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

/** While mounted. */
export function useSayPageNoticesHere(): void {
  useEffect(() => sayPageNoticesHere(), []);
}

export function usePageNoticesHere(): readonly PageNotice[] {
  return useSyncExternalStore(watchPageNotices, allPageNotices);
}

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
      className="mac-float notice toast"
      data-shape="panel"
      {...guard}
      data-page-notice={notice.key}
      data-level={level}
      data-quiet={isOneLine(notice) ? "" : undefined}
      role={noticeRole(notice)}
      onKeyDown={(event) => {
        if (close !== undefined && leavesBy(event)) close();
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
