/**
 * The one place the application speaks for itself.
 *
 * Everything app-scoped is drawn here and nowhere else — a failed intent, a
 * `gh` that is not on the PATH, a network that dropped — because a condition
 * about the whole application has no other honest home. It used to have two
 * homes and neither was one: a caption at the foot of the Sidebar, which is a
 * list of workspaces and not an error area, and a banner across the top of the
 * Surface, which is about the workspace you are looking at. Failures about an
 * Agent or about one workspace are not here at all; they are drawn at their
 * subject, which is the rule `main/shell/agentFailure.ts` routes by.
 *
 * # Where it is drawn
 *
 * A notice is drawn by what main's board says of it and nothing else: its
 * level is the mark's icon and colour, an info with only its summary is one
 * line, and one bound to a condition (a page an Agent operates off screen,
 * a build under way) is there while the condition holds: no clock; put
 * away, it stays away while the condition holds (`noticeBoard.ts`, rule 8). Its parts are `NoticeParts`, the same the notification history
 * draws.
 *
 * In the window's document, over every region and under a dialog or a picker
 * (`--z-toast`, `tokens.css`):
 * the window is what it is drawn in, so a notice can be anywhere in it and
 * takes no room from anything under it. It stands beside the browsers' live
 * pages (`stackPlace`), never in the float layer, so a notice never makes
 * the page the person works in a still; only where the window leaves no
 * room beside them is the stack drawn in the float layer
 * (`window/floats.ts`), over a page that is then a still.
 *
 * It never covers where the person writes, the status bar or words they have
 * just asked for (`clearPlaces.ts`): where all of it does not fit beside
 * those, fewer notices are drawn and one line under them counts the rest.
 * The one the person is in stays, then the newest. One that waits is laid
 * out and not seen, its time waits with it, and it comes up as another goes.
 *
 * What is on it is main's (`main/shell/noticeBoard.ts`): a failure that
 * stands is one toast while it stands, so the stack cannot flap, and what a
 * button does is a closure there. This draws the list it is given, and says
 * which button was pressed on which toast.
 *
 * # How one leaves
 *
 * A notice main has taken off the board (its time ran out, the close button,
 * a fact that stopped standing: one way for all) stays drawn while it fades
 * (`useLingering` and `useLeave`, `motion.tsx`: the one way anything stays
 * for its leaving), taking no input; when it has gone the ones after it
 * glide into its place (`glide.ts`). Where nothing can animate it is gone
 * at once.
 */

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { NoticeTypedWire, ToastWire } from "../../ipc/notices";
import { drawnText, isOneLine } from "../../model/notice";
import type { PlacedChild } from "../../model/windowLayout";
import { isImeComposing } from "../../model/ime";
import { useGlide } from "../glide";
import { useLeave, useLingering, useNudge } from "../motion";
import { useAutoHide } from "./autoHide";
import { NoticeClose, NoticeParts } from "./NoticeParts";
import { stackPlace, type StackPlace } from "./besidePages";
import { clearPlacesNow, onClearPlaces } from "./clearPlaces";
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
  /** Off the board and fading. */
  readonly leaving: boolean;
  /** There is no room for it now: it is counted, not seen. */
  readonly waiting: boolean;
  readonly hideAfterSeconds: number;
  readonly held: boolean;
  readonly onDismiss: () => void;
  readonly onHide: () => void;
  readonly onSeen: () => void;
  readonly onAct: (index: number, typed?: NoticeTypedWire) => void;
  readonly onCopy: (text: string) => Promise<void>;
}) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  // A notice bound to a condition is not the clock's to put away: it is
  // there while the condition holds (`noticeBoard.ts`, rule 8).
  const clock = useAutoHide(
    !toast.bound && !leaving ? hideAfterSeconds : 0,
    onHide,
    toast.again,
    held || waiting,
  );
  const node = useRef<HTMLDivElement | null>(null);
  useLeave(node, leaving);
  // Said again while it is up: it answers where it stands, never twice.
  useNudge(() => node.current, toast.again ?? 0);
  const guard = usePressGuard();
  return (
    <div
      ref={(element) => {
        node.current = element;
        clock.ref(element);
      }}
      className="toast notice"
      data-toast={toast.id}
      data-level={noticeLevelOf(toast)}
      data-quiet={isOneLine(toast) ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      data-waiting={waiting ? "" : undefined}
      inert={leaving}
      // A failure interrupts, since the person may be waiting on what it is
      // about; a status does not.
      role={noticeLevelOf(toast) === "error" ? "alert" : "status"}
      // The person with it is the person seeing it, and the clock waits.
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
      // pointer is a notice a keyboard cannot answer. Escape closes the one
      // that has the focus; `Cmd+Q Shift+D` closes the newest without going there.
      tabIndex={0}
      {...guard}
      // A press on the words focuses the notice natively (it is the nearest
      // focusable ancestor), so Cmd+C here answers the selection made there.
      // Not focused from script: that matches :focus-visible and draws the
      // keyboard ring around the notice on every mouse click.
      onKeyDown={(event) => {
        if (isImeComposing(event.nativeEvent)) return;
        // Cmd+C copies the selected words, or the whole notice when nothing
        // is selected. Through main's clipboard: this view is not always the
        // one the menu's Copy reaches, and the page's own is refused without
        // the focus.
        if (
          event.metaKey &&
          !event.shiftKey &&
          !event.altKey &&
          event.key.toLowerCase() === "c"
        ) {
          event.preventDefault();
          const selected = window.getSelection()?.toString() ?? "";
          void onCopy(selected === "" ? drawnText(toast) : selected);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          dismiss.current();
        }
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
  /** The toasts on screen, oldest first, as main's board says them. */
  readonly toasts: readonly ToastWire[];
  /** `general.notice_seconds`: how long a toast stays up; `0` for ever. */
  readonly hideAfterSeconds: number;
  /** A dialog or a picker stands over the stack: the time of each waits. */
  readonly held?: boolean;
  /** The window's regions as they stand: the stack is placed again as they move. */
  readonly regions?: readonly PlacedChild[];
  /** The person put toast `id` away. */
  readonly onDismiss: (id: number) => void;
  /** Its time ran out: it stays in the notification history. */
  readonly onHide: (id: number) => void;
  /** The pointer or the keyboard reached it. */
  readonly onSeen: (id: number) => void;
  /** Button `index` of toast `id` was pressed. */
  readonly onAct: (id: number, index: number, typed?: NoticeTypedWire) => void;
  /** Put a notice's words on the clipboard (Cmd+C on a notice). */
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
  // What is on the board, and what has left it and is still fading.
  const drawn = useLingering(toasts, (toast) => String(toast.id));
  const stack = useRef<HTMLDivElement | null>(null);
  const shown = drawn.map((one) => one.item.id).join();
  const [{ right: beside, down, waiting }, setPlace] = useState<Place>(CORNER);
  useGlide(stack, ".toast", toastKey, `${shown}|${waiting.join()}`);
  // Its host first: the stack is in the document when it is measured.
  const host = useStackHost(beside === "over");
  useStackPlace(stack, shown, regions, down, setPlace);

  // Nothing at all when there is nothing to say: no box over the window's
  // corner to take a click for nothing.
  if (drawn.length === 0) return null;
  const waits = (toast: ToastWire) => waiting.includes(String(toast.id));
  const counted = drawn.filter((one) => !one.leaving && waits(one.item)).length;

  return createPortal(
    <div
      className="toast-stack"
      ref={stack}
      style={{
        ...(typeof beside === "number" ? { right: beside } : {}),
        ...(down === 0 ? {} : { marginTop: down }),
      }}
    >
      {drawn.map(({ item: toast, leaving }) => (
        <Toast
          // The entry's id: a fact standing is one entry, its words updated
          // in place, so the node that draws it stays.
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
        className="toast-counted"
        role="status"
        data-waiting={counted === 0 ? "" : undefined}
      >
        {`ほか ${String(counted)} 件の通知`}
      </div>
    </div>,
    host,
  );
}

/**
 * Where the stack is drawn: beside the pages, in the document's body; over
 * a page (`over`), in the float layer. One element, moved between the two,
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

/** Where the stack stands, and which notices there is no room for. */
interface Place extends Omit<StackPlace, "shown"> {
  readonly waiting: readonly string[];
}

/** The stack in its corner, with all of them on it. */
const CORNER: Place = { right: undefined, down: 0, waiting: [] };

/**
 * Where the stack stands beside the browsers' live pages and clear of what it
 * never covers (`stackPlace`): measured as the notices on it, those places,
 * the window or its regions move. `down`: how far under its corner it is
 * drawn now.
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
    // The keys went elsewhere. Not into a notice: it would move from under
    // the press that put them there.
    const focused = (event: FocusEvent) => {
      if (!stack.current?.contains(event.target as Node)) again();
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

/** The person has the pointer or the keys in it. */
function inUse(notice: HTMLElement): boolean {
  return notice.matches(":hover, :focus-within");
}
