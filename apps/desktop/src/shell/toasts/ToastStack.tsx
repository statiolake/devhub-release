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
 * In the window's document, over every region and every browser's page
 * (`--z-toast`, `tokens.css`): the window is what it is drawn in, so a notice
 * can be anywhere in it and takes no room from anything under it.
 *
 * What is on it is main's (`main/shell/noticeBoard.ts`): a failure that
 * stands is one toast while it stands, so the stack cannot flap, and what a
 * button does is a closure there. This draws the list it is given, and says
 * which button was pressed on which toast.
 */

import { useEffect, useRef, useState } from "react";
import type { ToastWire } from "../../ipc/contract";
import { isImeComposing } from "../accessibility/ime";
import { useAutoHide } from "./autoHide";

/** What Cmd+C puts on the clipboard with nothing selected: the whole notice. */
export function noticeText(toast: ToastWire): string {
  return toast.detail ? `${toast.summary}\n${toast.detail}` : toast.summary;
}

function Toast({
  toast,
  hideAfterSeconds,
  onDismiss,
  onHide,
  onSeen,
  onAct,
  onCopy,
}: {
  readonly toast: ToastWire;
  readonly hideAfterSeconds: number;
  readonly onDismiss: () => void;
  readonly onHide: () => void;
  readonly onSeen: () => void;
  readonly onAct: (index: number) => void;
  readonly onCopy: (text: string) => Promise<void>;
}) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  // A notice waiting on the person is not the clock's to put away.
  const clock = useAutoHide(toast.stays ? 0 : hideAfterSeconds, onHide);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => {
      setCopied(false);
    }, 1500);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);
  return (
    <div
      ref={clock.ref}
      className="toast"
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
      // that has the focus; `Cmd+Q D` closes the newest without going there.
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
      <span
        className={`toast-mark mac-severity mac-severity-${toast.level}`}
        aria-hidden="true"
      />
      <p className="toast-summary">{toast.summary}</p>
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
      {/* The summary says what to do; the detail says what happened. */}
      {toast.detail ? <p className="toast-detail">{toast.detail}</p> : null}
      {/* The answers, at the foot: the first is the notice's own (the
          default button); copying a failure's words is a plain one after. */}
      {toast.actions.length === 0 && toast.level !== "error" ? null : (
        <div className="toast-actions">
          {toast.actions.map((label, index) => (
            <button
              // The labels are the toast's own, in its order.
              key={`${String(index)}:${label}`}
              type="button"
              className={`mac-button toast-action${index === 0 ? " default" : ""}`}
              onClick={() => {
                onAct(index);
              }}
            >
              {label}
            </button>
          ))}
          {toast.level === "error" ? (
            <button
              type="button"
              className="mac-button toast-action"
              aria-label="エラーメッセージをコピー"
              onClick={() => {
                void onCopy(noticeText(toast)).then(() => {
                  setCopied(true);
                });
              }}
            >
              {copied ? "コピーしました" : "コピー"}
            </button>
          ) : null}
        </div>
      )}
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
  // Nothing at all when there is nothing to say: no box over the window's
  // corner to take a click for nothing.
  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack">
      {toasts.map((toast) => (
        <Toast
          // The entry's id: a fact standing is one entry, its words updated
          // in place, so the node that draws it stays.
          key={toast.id}
          toast={toast}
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
