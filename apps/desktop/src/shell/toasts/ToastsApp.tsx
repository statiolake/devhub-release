/**
 * The page the application speaks from.
 *
 * Its own view, its own entry, its own root handler. Nothing else is drawn
 * here: no sidebar, no title bar, no surfaces, no model. It is the smallest
 * page DevHub has, and that is what makes it the right one to draw failures on
 * — it has nothing else that could fail while it is telling you something
 * failed.
 *
 *
 * # `window.innerWidth` is not the window
 *
 * This page is a `WebContentsView`, and what it measures is its own box — one
 * frame stale after main calls `setBounds` on it. Nothing here reads it, and
 * nothing here should: where anything is, is `main/shell/windowLayout.ts`, and
 * a page that needs a number from it is told the number.
 * # The whole contract, said once
 *
 * **Arriving from main**
 * - `devhub:native-error` — an app-scoped failure. Drawn, and *never raised
 *   again*: that is the page-side half of the one-way rule, and the half that
 *   stopped the echo. See `main/shell/publishAudience.ts`.
 * - `devhub:app-condition` — a standing condition going up, or its own source
 *   taking it down.
 * - `devhub:menu-command` — `dismiss_alert` (`Cmd+Q D`). Main sends it to
 *   the page that has notices, which is this one.
 * - `devhub:notice-history` — the notification history was opened (every
 *   entry seen), or an entry was chosen in it (its toast's action, if it is
 *   still in force).
 * - `devhub:notice-settings` — how long a toast stays up
 *   (`general.notice_seconds`).
 * - `devhub:action-started` — the person asked DevHub for something. One of
 *   the three rules that retire a failure, and the only one this page cannot
 *   see for itself: it has no model, so main says it.
 * - `devhub:theme-changed` — the palette, handled outside React by
 *   `installPalette`, so the notices wear the Workbench's colours.
 *
 * **Leaving for main**
 * - `devhub:raise-failure` — what began *here*: this page's root handler, and
 *   its own rejected calls. One way, so telling main cannot itself fail into
 *   the handler that told it.
 * - `devhub:toasts-size` — how much room the stack takes. This page's view is
 *   exactly that big, because a native view takes every click inside its
 *   bounds whether or not anything is painted there. See
 *   `main/shell/toastsView.ts`.
 * - `devhub:notice-retired` — a notice left the screen, and by which rule.
 *   Main publishes every notice and sees none of them go.
 * - `devhub:retry-app` — "Try Again". What it restarts is the App Shell page's
 *   projection, which is another page, so main is what joins the two ends.
 * - `devhub:condition-action` — a condition's own button (a Tailscale
 *   sign-in's "Open login.tailscale.com"), named, with the condition's source.
 * - `devhub:open-settings` — "Open Settings".
 * - `devhub:report-notice-history` — every notice that reached the screen
 *   this run, newest first, whenever that changes: the notification history
 *   main draws from the title bar's bell, and the bell's count.
 *
 * That is all of it. The snapshot is not in it, the appearance is not in it,
 * the workspaces are not in it: a notice is about DevHub, and nothing about
 * DevHub's model is needed to draw one.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { NoticeHistoryEntryWire } from "../../ipc/contract";
import {
  DEFAULT_NOTICE_SECONDS,
  type CenterEntry,
} from "../../model/noticeCenter";
import { devhub } from "./client";
import { useAppNotices, type Notice } from "../notices";
import { ToastStack } from "./ToastStack";

/**
 * What choosing an entry in the notification history does, as its toast's
 * own button said it: a condition's own action first, then Try Again, then
 * the settings. Only while what it reports is still in force; an entry that
 * has ended offers nothing, as its toast would not.
 */
export function noticeTarget(
  entry: CenterEntry<Notice>,
):
  | { readonly label: string; readonly run: (actions: TargetActions) => void }
  | undefined {
  if (!entry.current) return undefined;
  const { notice } = entry;
  const own = notice.condition?.actions[0];
  if (own !== undefined) {
    const source = notice.condition?.source ?? "";
    return {
      label: own.label,
      run: (actions) => {
        actions.conditionAction(source, own.action);
      },
    };
  }
  if (notice.actions.includes("retry"))
    return {
      label: "再試行",
      run: (actions) => {
        actions.retry(notice);
      },
    };
  if (notice.actions.includes("open_settings"))
    return {
      label: "設定を開く",
      run: (actions) => {
        actions.openSettings();
      },
    };
  if (notice.actions.includes("open_microphone_settings"))
    return {
      label: "マイクの設定を開く",
      run: (actions) => {
        actions.openMicrophoneSettings();
      },
    };
  return undefined;
}

interface TargetActions {
  readonly conditionAction: (source: string, action: string) => void;
  readonly retry: (notice: Notice) => void;
  readonly openSettings: () => void;
  readonly openMicrophoneSettings: () => void;
}

/** The history as main is told it: newest first, what each said and offers. */
function historyWire(
  center: readonly CenterEntry<Notice>[],
): NoticeHistoryEntryWire[] {
  return center.map((entry) => {
    const target = noticeTarget(entry);
    return {
      key: entry.key,
      at: entry.at,
      summary: entry.notice.summary,
      ...(entry.notice.detail === undefined
        ? {}
        : { detail: entry.notice.detail }),
      live: entry.notice.live,
      ...(target === undefined ? {} : { target: target.label }),
      unread: !entry.read,
    };
  });
}
import { useStackSize } from "./stackSize";

export function ToastsApp() {
  const {
    notices,
    raiseFailure: drawFailure,
    observeCondition,
    clearFailure,
    dismiss,
    dismissNewest,
    hide,
    seen,
    center,
    readAll,
    retryTokenOf,
  } = useAppNotices(
    useCallback((retired) => {
      // `void` and not awaited: a retirement is a thing to write down, and a
      // page that waited on the write would make closing a toast depend on
      // main answering.
      void devhub().reportNoticeRetired(retired);
    }, []),
  );

  // Delivered for display, so it is drawn and nothing else. What arrived is
  // never raised again — see this file's header, and `publishAudience.ts` for
  // main's half of the same rule.
  useEffect(() => devhub().onNativeError(drawFailure), [drawFailure]);
  useEffect(
    () =>
      devhub().onAppCondition((condition) => {
        observeCondition(condition);
      }),
    [observeCondition],
  );

  // The person started another action. Failures are retired by it and
  // conditions are not: nobody asked for the condition, so their next click is
  // no evidence at all that it is over. See `notices.ts`.
  useEffect(() => devhub().onActionStarted(clearFailure), [clearFailure]);

  const [hideAfterSeconds, setHideAfterSeconds] = useState(
    DEFAULT_NOTICE_SECONDS,
  );
  useEffect(
    () =>
      devhub().onNoticeSettings((settings) => {
        setHideAfterSeconds(settings.hideAfterSeconds);
      }),
    [],
  );

  // `Cmd+Q D`. The chord layer is in main and the notice is here, so the
  // chord arrives as a message; a page with nothing on screen answers it
  // with nothing, which is what makes one chord right in every window.
  useEffect(
    () =>
      devhub().onMenuCommand((command) => {
        if (command === "dismiss_alert") dismissNewest();
      }),
    [dismissNewest],
  );

  // The notification history is this page's list, drawn by main from the
  // bell: told to main whenever it changes.
  useEffect(() => {
    devhub().reportNoticeHistory(historyWire(center));
  }, [center]);
  const latestCenter = useRef(center);
  latestCenter.current = center;

  // After every listener above: effects run in order, so by now whatever main
  // sends is drawn. What it held back until there was somebody to tell comes
  // in answer to this. See `reportListening` in `ipc/contract.ts`.
  useEffect(() => {
    devhub().reportListening();
  }, []);

  const measure = useStackSize(notices.length);
  const actions = {
    onRetry: (identity: string, token: string | undefined) => {
      devhub().retryApp(
        identity,
        retryTokenOf({ identity, retryToken: token }),
      );
    },
    onOpenSettings: () => {
      void devhub().openSettings();
    },
    onOpenMicrophoneSettings: () => {
      void devhub().openMicrophoneSettings();
    },
    onConditionAction: (source: string, action: string) => {
      devhub().conditionAction(source, action);
    },
    onCopy: (text: string) => devhub().writeClipboard(text),
  };
  const latestActions = useRef(actions);
  latestActions.current = actions;

  // The history opened (everything in it seen), or an entry chosen in it:
  // what its toast offered, if it still holds.
  useEffect(
    () =>
      devhub().onNoticeHistory((command) => {
        if (command.kind === "read") {
          readAll();
          return;
        }
        const entry = latestCenter.current.find(
          (each) => each.key === command.key,
        );
        if (entry === undefined) return;
        const actions = latestActions.current;
        noticeTarget(entry)?.run({
          conditionAction: actions.onConditionAction,
          retry: (notice) => {
            actions.onRetry(notice.identity, notice.retryToken);
          },
          openSettings: actions.onOpenSettings,
          openMicrophoneSettings: actions.onOpenMicrophoneSettings,
        });
      }),
    [readAll],
  );

  return (
    <ToastStack
      ref={measure}
      notices={notices}
      hideAfterSeconds={hideAfterSeconds}
      onDismiss={dismiss}
      onHide={hide}
      onSeen={seen}
      {...actions}
    />
  );
}
