/**
 * The page's last catch, and the only one React can reach.
 *
 * `window.error` and `unhandledrejection` catch everything that happens *in*
 * the page, but not a component that threw while rendering: React unmounts the
 * whole tree for that and rethrows, so the failure does arrive at the window
 * handler — with nothing left on screen to draw the answer it produces. A
 * blank window is the one failure DevHub cannot report, because the thing that
 * would report it has just been removed.
 *
 * So there is exactly one of these per page role, immediately inside the root,
 * and it does the two things the rest of the failure rule does everywhere
 * else: it says the failure began here, to main, which journals it and logs
 * it; and it draws it, because on this one path the page it would otherwise be
 * published to is the page that has stopped.
 *
 * It is not a recovery. The tree below it is gone and nothing here puts it
 * back — what is drawn says so, with the words of the failure and the line a
 * report needs. The way back is the one every page has, whichever page this
 * is: load it again (`reloadPage`). Main already treats a page loading afresh
 * as a new page — it detaches the old document's conversations and replaces
 * its terminal clients as the new one attaches — so what the page shows is
 * read again from main, and nothing the person had running is lost.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";
import type { AppErrorWire } from "../ipc/failure";
import type { Bridge } from "../ipc/calls";
import type { PAGE_CALLS } from "../ipc/page";
import { pageBridge } from "./bridge";
import { toPageCrashError } from "./failure";
import { Failure } from "./components/shell/SurfaceState";
import { reloadPage } from "./pageReload";
import { drawnFailure } from "../model/failure";

interface PageBoundaryProps {
  readonly children: ReactNode;
}

interface PageBoundaryState {
  readonly error: AppErrorWire | undefined;
}

export class PageBoundary extends Component<
  PageBoundaryProps,
  PageBoundaryState
> {
  override state: PageBoundaryState = { error: undefined };

  static getDerivedStateFromError(error: unknown): PageBoundaryState {
    return { error: toPageCrashError(error) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    // The component stack is the whole diagnosis and React hands it over
    // exactly once, here. It goes to main's log with the failure, because a
    // page that has stopped is not a place to keep a record.
    const failure = toPageCrashError(error);
    pageBridge<Bridge<typeof PAGE_CALLS>>("current").raiseFailure({
      ...failure,
      technical: [failure.technical, info.componentStack]
        .filter((part) => part !== undefined && part !== null && part !== "")
        .join("\n"),
    });
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    const drawn = drawnFailure(error);
    return (
      <section
        className="surface"
        aria-label="エラー表示"
        aria-live="assertive"
      >
        <Failure
          {...drawn}
          actions={{ primary: { label: "再読み込み", run: reloadPage } }}
          technical={[
            `${error.module} · ${error.code} · ${error.runtimeVersion}`,
            drawn.technical,
          ]
            .filter((part) => part !== undefined)
            .join("\n")}
        />
      </section>
    );
  }
}
