/**
 * The page the application speaks from.
 *
 * Its own view, its own entry, its own root handler. Nothing else is drawn
 * here: no sidebar, no title bar, no surfaces, no model. It is the smallest
 * page DevHub has, and that is what makes it the right one to draw failures on
 * — it has nothing else that could fail while it is telling you something
 * failed.
 *
 * It holds nothing either. What is on screen is main's notice board
 * (`main/shell/noticeBoard.ts`): every notice DevHub raises, whoever raised
 * it, the notification history, and what each button does. This page draws
 * the toasts it is told and says what the person did with them.
 *
 * # `window.innerWidth` is not the window
 *
 * This page is a `WebContentsView`, and what it measures is its own box — one
 * frame stale after main calls `setBounds` on it. Nothing here reads it, and
 * nothing here should: where anything is, is `main/shell/windowLayout.ts`, and
 * a page that needs a number from it is told the number.
 *
 * # The whole contract, said once
 *
 * **Arriving from main**
 * - `devhub:notices` — the toasts on screen, oldest first, whole, whenever
 *   they change and in answer to `devhub:notices-listening`.
 * - `devhub:notice-settings` — how long a toast stays up
 *   (`general.notice_seconds`).
 * - `devhub:theme-changed` — the palette, handled outside React by
 *   `installPalette`, so the notices wear the Workbench's colours.
 *
 * **Leaving for main**
 * - `devhub:notice-act` — a button pressed on a toast: its id, and which.
 * - `devhub:notice-hide` — a toast put away (×, Escape), or its time up.
 * - `devhub:notice-seen` — the pointer or the keyboard reached a toast.
 * - `devhub:raise-failure` — what began *here*: this page's root handler.
 * - `devhub:toasts-size` — how much room the stack takes. This page's view is
 *   exactly that big, because a native view takes every click inside its
 *   bounds whether or not anything is painted there. See
 *   `main/shell/toastsView.ts`.
 * - `devhub:notices-listening` — sent once the listeners are in place.
 *
 * `Cmd+Q D` is main's: it puts away the newest toast on the board, and this
 * page is told the toasts without it.
 */

import { useEffect, useState } from "react";
import { DEFAULT_NOTICE_SECONDS, type ToastWire } from "../../ipc/contract";
import { devhub } from "./client";
import { ToastStack } from "./ToastStack";
import { useStackSize } from "./stackSize";

export function ToastsApp() {
  const [toasts, setToasts] = useState<readonly ToastWire[]>([]);
  useEffect(() => devhub().onNotices(setToasts), []);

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

  // After every listener above: effects run in order, so by now whatever main
  // sends is drawn. What it holds is sent in answer to this.
  useEffect(() => {
    devhub().reportListening();
  }, []);

  const measure = useStackSize(toasts.length);
  return (
    <ToastStack
      ref={measure}
      toasts={toasts}
      hideAfterSeconds={hideAfterSeconds}
      onDismiss={(id) => {
        devhub().hide(id, "person");
      }}
      onHide={(id) => {
        devhub().hide(id, "timeout");
      }}
      onSeen={(id) => {
        devhub().seen(id);
      }}
      onAct={(id, index) => {
        devhub().act(id, index);
      }}
      onCopy={(text) => devhub().writeClipboard(text)}
    />
  );
}
