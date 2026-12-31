/**
 * The one place the application speaks for itself: a failed intent, a `gh` that
 * is not on the PATH, a network that dropped. A failure about an Agent or about
 * one workspace is drawn at its subject instead (`main/shell/agentFailure.ts`
 * routes by that).
 *
 * It stands beside the browsers' live pages (`besidePages.ts`); only where the
 * window leaves no room beside them is it drawn in the float layer
 * (`docs/browser.md`).
 *
 * One that waits for room is laid out and not seen, so that its height is
 * known.
 */

import { othersWords } from "../../model/cutText";
import { leavesBy } from "../components/shell/leavesBy";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { NoticeTypedWire, ToastWire } from "../../ipc/notices";
import { drawnText, isOneLine } from "../../model/notice";
import type { PlacedChild } from "../../model/windowLayout";
import { platformChord } from "../../model/keyPress";
import { useGlide } from "../glide";
import { useLeave, useLingering, useNudge } from "../motion";
import { useAutoHide } from "./autoHide";
import { NoticeClose, NoticeParts, noticeRole } from "./NoticeParts";
import { stackPlace, type StackPlace } from "./besidePages";
import { clearPlacesNow, onClearPlaces } from "./clearPlaces";
import { isWithin } from "../window/focusAt";
import { onPagePlaces, pagePlacesNow } from "../pageHost/browserPlaces";
import { usePressGuard } from "../window/byItself";
import { floatLayer } from "../window/floats";
import { noticeLevelOf } from "../../model/notice";

function toastKey(element: HTMLElement): string | undefined {
  return element.dataset.waiting === undefined
    ? element.dataset.toast
    : undefined;
}

function Toast({
  toast,
  leaving,
  waiting,
  hideAfterSeconds,
  held,
  onDismiss,
  onHide,
  onSeen,
  onAct,
  onCopy,
}: {
  readonly toast: ToastWire;
  readonly leaving: boolean;
  /** There is no room for it now: it is counted, not seen. */
  readonly waiting: boolean;
  readonly hideAfterSeconds: number;
  readonly held: boolean;
  readonly onDismiss: () => void;
  readonly onHide: () => void;
  readonly onSeen: () => void;
  readonly onAct: (index: number, typed?: NoticeTypedWire) => void;
  readonly onCopy: ToastStackProps["onCopy"];
}) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const clock = useAutoHide(
    !toast.bound && !leaving ? hideAfterSeconds : 0,
    onHide,
    toast.again,
    held || waiting,
  );
  const node = useRef<HTMLDivElement | null>(null);
  useLeave(node, leaving);
  useNudge(() => node.current, toast.again ?? 0);
  const guard = usePressGuard();
  return (
    <div
      ref={(element) => {
        node.current = element;
        clock.ref(element);
      }}
      className="mac-float toast notice"
      data-shape="panel"
      data-toast={toast.id}
      data-level={noticeLevelOf(toast)}
      data-quiet={isOneLine(toast) ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      data-waiting={waiting ? "" : undefined}
      inert={leaving}
      role={noticeRole(toast)}
      onPointerEnter={() => {
        clock.onPointerEnter();
        onSeen();
      }}
      onPointerLeave={clock.onPointerLeave}
      onFocus={() => {
        clock.onFocus();
        onSeen();
      }}
      onBlur={clock.onBlur}
      // In the focus order, because a notice that can only be reached with the
      // pointer is a notice a keyboard cannot answer.
      tabIndex={0}
      {...guard}
      // A press on the words focuses the notice natively (it is the nearest
      // focusable ancestor), so Copy here answers the selection made there.
      // Not focused from script: that matches :focus-visible and draws the
      // keyboard ring around the notice on every mouse click.
      onKeyDown={(event) => {
        // The selected words, or the whole notice when nothing is selected.
        // Through main's clipboard: this view is not always the one the menu's
        // Copy reaches, and the page's own is refused without the focus.
        if (platformChord(event.nativeEvent, "c")) {
          event.preventDefault();
          const selected = window.getSelection()?.toString() ?? "";
          void onCopy(selected === "" ? drawnText(toast) : selected);
          return;
        }
        if (leavesBy(event)) dismiss.current();
      }}
    >
      <NoticeParts
        notice={toast}
        onAct={onAct}
        end={<NoticeClose onClose={onDismiss} />}
      />
    </div>
  );
}

export interface ToastStackProps {
  /** The toasts on screen, oldest first. */
  readonly toasts: readonly ToastWire[];
  readonly hideAfterSeconds: number;
  readonly held?: boolean;
  readonly regions?: readonly PlacedChild[];
  readonly onDismiss: (id: number) => void;
  readonly onHide: (id: number) => void;
  readonly onSeen: (id: number) => void;
  readonly onAct: (id: number, index: number, typed?: NoticeTypedWire) => void;
  readonly onCopy: (text: string) => Promise<void>;
}

export function ToastStack({
  toasts,
  hideAfterSeconds,
  held = false,
  regions,
  onDismiss,
  onHide,
  onSeen,
  onAct,
  onCopy,
}: ToastStackProps) {
  const drawn = useLingering(toasts, (toast) => String(toast.id));
  const stack = useRef<HTMLDivElement | null>(null);
  const shown = drawn.map((one) => one.item.id).join();
  const [{ beside, down, waiting }, setPlace] = useState<Place>(CORNER);
  useGlide(stack, ".toast", toastKey, `${shown}|${waiting.join()}`);
  // Its host first: the stack is in the document when it is measured.
  const host = useStackHost(beside.kind === "over");
  useStackPlace(stack, shown, regions, down, setPlace);

  // No box over the window's corner to take a click for nothing.
  if (drawn.length === 0) return null;
  const waits = (toast: ToastWire) => waiting.includes(String(toast.id));
  const counted = drawn.filter((one) => !one.leaving && waits(one.item)).length;

  return createPortal(
    <div
      className="toast-stack"
      ref={stack}
      style={{
        ...(beside.kind === "beside" ? { right: beside.right } : {}),
        ...(down === 0 ? {} : { marginTop: down }),
      }}
    >
      {drawn.map(({ item: toast, leaving }) => (
        <Toast
          // A fact standing is one entry, its words updated in place, so the
          // node that draws it stays.
          key={toast.id}
          toast={toast}
          leaving={leaving}
          waiting={waits(toast)}
          hideAfterSeconds={hideAfterSeconds}
          held={held}
          onDismiss={() => {
            onDismiss(toast.id);
          }}
          onHide={() => {
            onHide(toast.id);
          }}
          onSeen={() => {
            onSeen(toast.id);
          }}
          onAct={(index, typed) => {
            onAct(toast.id, index, typed);
          }}
          onCopy={onCopy}
        />
      ))}
      <div
        className="mac-float toast-counted"
        data-shape="panel"
        role="status"
        data-waiting={counted === 0 ? "" : undefined}
      >
        {othersWords(counted, "件の通知")}
      </div>
    </div>,
    host,
  );
}

/**
 * One element, moved between the document's body and the float layer (`over`),
 * so the notices on it are the same nodes wherever it is.
 */
function useStackHost(over: boolean): HTMLElement {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "toast-host";
    return element;
  });
  useLayoutEffect(() => {
    (over ? floatLayer(document) : document.body).append(host);
  }, [host, over]);
  useLayoutEffect(
    () => () => {
      host.remove();
    },
    [host],
  );
  return host;
}

interface Place extends Omit<StackPlace, "shown"> {
  readonly waiting: readonly string[];
}

const CORNER: Place = { beside: { kind: "corner" }, down: 0, waiting: [] };

/**
 * `stackPlace`, measured again as the notices on it, those places, the window
 * or its regions move. `down`: how far under its corner it is drawn now.
 */
function useStackPlace(
  stack: RefObject<HTMLDivElement | null>,
  shown: string,
  regions: readonly PlacedChild[] | undefined,
  down: number,
  setPlace: (place: Place) => void,
): void {
  const [moved, setMoved] = useState(0);
  const drawn = useRef(down);
  useLayoutEffect(() => {
    drawn.current = down;
  }, [down]);
  useLayoutEffect(() => {
    const again = () => {
      setMoved((count) => count + 1);
    };
    const offs = [onPagePlaces(again), onClearPlaces(again)];
    window.addEventListener("resize", again);
    // The keys went elsewhere. Not into a notice: it would move from under the
    // press that put them there.
    const focused = (event: FocusEvent) => {
      if (!isWithin(stack.current, event.target)) again();
    };
    document.addEventListener("focusin", focused);
    return () => {
      for (const off of offs) off();
      window.removeEventListener("resize", again);
      document.removeEventListener("focusin", focused);
    };
  }, [stack]);
  useLayoutEffect(() => {
    const element = stack.current;
    if (element === null) {
      setPlace(CORNER);
      return;
    }
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const px = (value: string) => Number.parseFloat(value) || 0;
    const gutter = px(style.getPropertyValue("--gutter"));
    // The first to give its place first: the oldest, and last of all the one
    // the person is in.
    const notices = [
      ...element.querySelectorAll<HTMLElement>(":scope > .toast"),
    ].sort((a, b) => Number(inUse(a)) - Number(inUse(b)));
    const { clientWidth, clientHeight } = document.documentElement;
    const { shown: fit, ...place } = stackPlace(
      {
        y: box.top - drawn.current,
        width: box.width,
        heights: notices.map((one) => one.offsetHeight),
        gap: px(style.rowGap),
        counted:
          element.querySelector<HTMLElement>(":scope > .toast-counted")
            ?.offsetHeight ?? 0,
      },
      pagePlacesNow(),
      clearPlacesNow(element),
      { width: clientWidth, height: clientHeight },
      gutter,
    );
    setPlace({
      ...place,
      waiting: notices
        .slice(0, notices.length - fit)
        .map((one) => one.dataset.toast ?? ""),
    });
  }, [stack, shown, regions, moved, setPlace]);
}

function inUse(notice: HTMLElement): boolean {
  return notice.matches(":hover, :focus-within");
}
