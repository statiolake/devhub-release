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
 * In the window's document, over every region and every browser's page
 * (`--z-toast`, `tokens.css`): the window is what it is drawn in, so a notice
 * can be anywhere in it and takes no room from anything under it.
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

import { useRef } from "react";
import type { ToastWire } from "../../ipc/contract";
import { isImeComposing } from "../accessibility/ime";
import { useGlide } from "../glide";
import { useLeave, useLingering } from "../motion";
import { useAutoHide } from "./autoHide";
import { isOneLine, NoticeParts } from "./NoticeParts";

function toastKey(element: HTMLElement): string | undefined {
  return element.dataset.toast;
}

/** What Cmd+C puts on the clipboard with nothing selected: the whole notice. */
export function noticeText(toast: ToastWire): string {
  return toast.detail ? `${toast.summary}\n${toast.detail}` : toast.summary;
}

function Toast({
  toast,
  leaving,
  hideAfterSeconds,
  onDismiss,
  onHide,
  onSeen,
  onAct,
  onCopy,
}: {
  readonly toast: ToastWire;
  /** Off the board and fading. */
  readonly leaving: boolean;
  readonly hideAfterSeconds: number;
  readonly onDismiss: () => void;
  readonly onHide: () => void;
  readonly onSeen: () => void;
  readonly onAct: (index: number) => void;
  readonly onCopy: (text: string) => Promise<void>;
}) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  // A notice bound to a condition is not the clock's to put away: it is
  // there while the condition holds (`noticeBoard.ts`, rule 8).
  const clock = useAutoHide(
    !toast.bound && !leaving ? hideAfterSeconds : 0,
    onHide,
  );
  const node = useRef<HTMLDivElement | null>(null);
  useLeave(node, leaving);
  return (
    <div
      ref={(element) => {
        node.current = element;
        clock.ref(element);
      }}
      className="toast notice"
      data-toast={toast.id}
      data-level={toast.level}
      data-quiet={isOneLine(toast) ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      inert={leaving}
      // A failure interrupts, since the person may be waiting on what it is
      // about; a status does not.
      role={toast.level === "error" ? "alert" : "status"}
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
          void onCopy(selected === "" ? noticeText(toast) : selected);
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
        end={
          <button
            type="button"
            className="mac-icon-button toast-close"
            aria-label="閉じる"
            onClick={onDismiss}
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
        }
      />
    </div>
  );
}

export interface ToastStackProps {
  /** The toasts on screen, oldest first, as main's board says them. */
  readonly toasts: readonly ToastWire[];
  /** `general.notice_seconds`: how long a toast stays up; `0` for ever. */
  readonly hideAfterSeconds: number;
  /** The person put toast `id` away. */
  readonly onDismiss: (id: number) => void;
  /** Its time ran out: it stays in the notification history. */
  readonly onHide: (id: number) => void;
  /** The pointer or the keyboard reached it. */
  readonly onSeen: (id: number) => void;
  /** Button `index` of toast `id` was pressed. */
  readonly onAct: (id: number, index: number) => void;
  /** Put a notice's words on the clipboard (Cmd+C on a notice). */
  readonly onCopy: (text: string) => Promise<void>;
}

export function ToastStack({
  toasts,
  hideAfterSeconds,
  onDismiss,
  onHide,
  onSeen,
  onAct,
  onCopy,
}: ToastStackProps) {
  // What is on the board, and what has left it and is still fading.
  const drawn = useLingering(toasts, (toast) => String(toast.id));
  const stack = useRef<HTMLDivElement | null>(null);
  useGlide(stack, ".toast", toastKey, drawn.map((one) => one.item.id).join());

  // Nothing at all when there is nothing to say: no box over the window's
  // corner to take a click for nothing.
  if (drawn.length === 0) return null;

  return (
    <div className="toast-stack" ref={stack}>
      {drawn.map(({ item: toast, leaving }) => (
        <Toast
          // The entry's id: a fact standing is one entry, its words updated
          // in place, so the node that draws it stays.
          key={toast.id}
          toast={toast}
          leaving={leaving}
          hideAfterSeconds={hideAfterSeconds}
          onDismiss={() => {
            onDismiss(toast.id);
          }}
          onHide={() => {
            onHide(toast.id);
          }}
          onSeen={() => {
            onSeen(toast.id);
          }}
          onAct={(index) => {
            onAct(toast.id, index);
          }}
          onCopy={onCopy}
        />
      ))}
    </div>
  );
}
