/**
 * A window that is one page (the Task Manager, the Token Manager): its title
 * and tools, and the one place it says a failure — what it asked of main and
 * was refused, and anything the page let go of. It is said here, where the
 * person asked it, and not on the main window's notices, which may be behind.
 */

import { useEffect, useState, type ReactNode } from "react";
import type { Wording } from "../../model/notice";
import { failureNotice, subscribeToUnhandled } from "../failure";
import { StatusPage } from "../statusBar/registry";
import { PageNoticesHere } from "./PageNoticesHere";
import { usePageNotices } from "./registry";

/** Says a failure over the page, in place of the one before; nothing: none. */
export type SayFailed = (failure: Wording | undefined) => void;

export function OwnWindow({
  page,
  children,
}: {
  /** The page's name among those that have notices. */
  readonly page: string;
  readonly children: (say: SayFailed) => ReactNode;
}) {
  return (
    <StatusPage.Provider value={page}>
      <PageNoticesHere>
        <Page page={page}>{children}</Page>
      </PageNoticesHere>
    </StatusPage.Provider>
  );
}

function Page({ page, children }: Parameters<typeof OwnWindow>[0]) {
  const [failed, setFailed] = useState<Wording>();
  useEffect(
    () =>
      subscribeToUnhandled((error) => {
        setFailed(failureNotice(error));
      }),
    [],
  );
  usePageNotices(
    page,
    failed === undefined
      ? []
      : [
          {
            key: "failed",
            ...failed,
            close: () => {
              setFailed(undefined);
            },
          },
        ],
  );
  return <div className="tm-window">{children(setFailed)}</div>;
}

export function OwnWindowBar({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <header className="tm-toolbar">
      <h1 className="tm-title">{title}</h1>
      <div className="tm-tools">{children}</div>
    </header>
  );
}
