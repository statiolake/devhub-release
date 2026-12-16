/**
 * What a Surface shows when it is not showing a provider.
 *
 * Every Surface uses these: a Workspace whose root went missing, an Agent that
 * could not be stopped, an Activity that does not apply here. A failure that
 * belongs to a Surface is drawn in that Surface, and drawn the same way in
 * every one of them — a reader who has seen one has seen them all.
 *
 * The shape is the Finder's empty view, not a card: a large quiet glyph, what
 * this is, one fact, and at most two answers — one primary, the way on, and
 * one quiet beside it (`SurfaceAnswers`); anything more is reached where it
 * lives (the Sidebar's row). There is no
 * second form inside it: what a bug report needs (`technical`) is the
 * program's own words, so it goes to the log, never under the sentence.
 */

import { Answers } from "./Answers";
import { useEffect, useRef, type ReactNode } from "react";

export interface SurfaceAction {
  readonly label: string;
  readonly run: () => void;
}

/**
 * A state's answers: at most one primary (the way on, under Return) and one
 * quiet one beside it — the shape itself allows no third.
 */
export interface SurfaceAnswers {
  readonly primary?: SurfaceAction;
  readonly quiet?: SurfaceAction;
}

function Frame({
  glyph,
  title,
  message,
  actions,
  role,
  tone = "quiet",
  technical,
}: {
  readonly glyph: ReactNode;
  readonly title: string;
  readonly message?: string;
  readonly actions?: SurfaceAnswers;
  readonly role: "status" | "alert";
  readonly tone?: "quiet" | "failure";
  readonly technical?: string;
}) {
  const primary = useRef<HTMLButtonElement | null>(null);

  // The program's own words, where a bug report finds them: the log.
  useEffect(() => {
    if (technical !== undefined && technical !== "")
      console.error(`[devhub] ${title} ${technical}`);
  }, [title, technical]);

  /**
   * The primary action takes the keyboard when the Surface appears.
   *
   * This is the one state in which DevHub's own DOM *is* the content area, so
   * it is also the only one where the keyboard has anywhere in the page to be —
   * and where it went instead was `body`, from which Tab walks the whole
   * Sidebar before it reaches the button the pane exists to offer. What a pane
   * is asking for is under Return.
   *
   * Only the primary one, and only when there is one. A pane with nothing to
   * offer, or nothing it would recommend, has nothing to put a caret on.
   */
  useEffect(() => {
    primary.current?.focus();
  }, [title, message]);

  const button = (action: SurfaceAction, kind: "primary" | "quiet") => (
    <button
      key={action.label}
      ref={kind === "primary" ? primary : undefined}
      type="button"
      className="mac-button"
      data-kind={kind}
      onClick={action.run}
    >
      {action.label}
    </button>
  );
  return (
    <div className="mac mac-empty" role={role} data-tone={tone}>
      <span className="mac-empty-glyph" aria-hidden="true">
        {glyph}
      </span>
      <p className="mac-empty-title">{title}</p>
      {message ? <p className="mac-empty-message">{message}</p> : null}
      {actions !== undefined &&
      (actions.primary !== undefined || actions.quiet !== undefined) ? (
        <Answers
          className="mac-empty-actions"
          by={{
            // The primary goes on; the quiet one is beside it.
            default:
              actions.primary === undefined
                ? []
                : [button(actions.primary, "primary")],
            alternative:
              actions.quiet === undefined
                ? []
                : [button(actions.quiet, "quiet")],
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Something is on its way. One line, and the spinner that says so.
 *
 * `late`: for a wait that is usually over before it could be read (a pane
 * just made, waiting for its terminal). Nothing is said until it has
 * lasted `--motion-slower`; until then the surface is empty.
 */
export function Waiting({
  label,
  late,
}: {
  readonly label: string;
  readonly late?: boolean;
}) {
  return (
    <div
      className="mac mac-empty"
      role="status"
      data-late={late === true ? "" : undefined}
    >
      <span className="mac-spinner" aria-hidden="true" />
      <p className="mac-empty-message">{label}</p>
    </div>
  );
}

/**
 * Something went wrong, in the Surface it went wrong in.
 *
 * `summary` is what happened in one sentence; `detail` is the thing the reader
 * needs to act on — a path, a name — not a stack trace.
 */
export function Failure({
  summary,
  detail,
  actions,
  technical,
}: {
  readonly summary: string;
  readonly detail?: string;
  readonly actions?: SurfaceAnswers;
  /** Identifiers and raw words for a bug report: written to the log. */
  readonly technical?: string;
}) {
  return (
    <Frame
      role="alert"
      tone="failure"
      title={summary}
      message={detail}
      actions={actions}
      technical={technical}
      glyph={
        <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
          <path d="M16 4.6 30 27.4H2z" />
          <path d="M16 13v6M16 22.4v.8" />
        </svg>
      }
    />
  );
}

/** Nothing has gone wrong; there is simply nothing here yet. */
export function Empty({
  title,
  message,
  actions,
}: {
  readonly title: string;
  readonly message?: string;
  readonly actions?: SurfaceAnswers;
}) {
  return (
    <Frame
      role="status"
      title={title}
      message={message}
      actions={actions}
      glyph={
        <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
          <path d="M3.5 9a2 2 0 0 1 2-2h6.4l2.8 3.2H26.5a2 2 0 0 1 2 2V24a2 2 0 0 1-2 2h-21a2 2 0 0 1-2-2z" />
        </svg>
      }
    />
  );
}
