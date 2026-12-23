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
 * lives (the Sidebar's row). What a bug report needs (`technical`) is the
 * program's own words: on the log, never under the sentence. A page in its
 * own window, whose failure is no notice of the main window's, gives it as
 * the quiet answer, 「詳細をコピー」 (`pageNotices/copyDetail.ts`).
 */

import { BusyGlyph } from "../BusyGlyph";
import { Answers } from "./Answers";
import { useCopying } from "./copying";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { RETRY_LABEL } from "../../../model/noticeWords";
import type { PageReading } from "../../useReading";
import { onceQuiet } from "../../window/byItself";
import { homeOfLanding, mayTakeFocus } from "../../window/keyboard";
import "../../styles/wait.css";
import type { NoticeAction, Wording } from "../../../model/notice";

export interface SurfaceAction extends NoticeAction {
  /** Its tooltip, where its key is told (`nameWithKeys`). */
  readonly title?: string;
  /**
   * What it does is under way: its spinner, and it hears no press. It is
   * not disabled, so it keeps its look and the keyboard.
   */
  readonly busy?: boolean;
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
  keysElsewhere = false,
  children,
}: {
  readonly glyph: ReactNode;
  readonly title?: string;
  readonly message?: string;
  readonly actions?: SurfaceAnswers;
  readonly role: "status" | "alert";
  readonly tone?: "quiet" | "failure";
  readonly technical?: string;
  readonly keysElsewhere?: boolean;
  readonly children?: ReactNode;
}) {
  const primary = useRef<HTMLButtonElement | null>(null);

  // The program's own words, where a bug report finds them: the log.
  useEffect(() => {
    if (technical !== undefined && technical !== "")
      console.error(`[devhub] ${title ?? ""} ${technical}`);
  }, [title, technical]);

  /**
   * The primary action takes the keyboard once the Surface has been there
   * for a moment without a key (`window/byItself.ts`), or at once where the
   * keyboard is just landing on its pane (`homeOfLanding`), where the keyboard
   * was already the Surface's (`mayTakeFocus`): what a pane is asking for is under
   * Return, and `body`, from which Tab walks the whole Sidebar first, is where
   * the keyboard went instead. From someone typing it takes nothing: their
   * Space or Return would press it. In another pane than theirs it is that
   * pane's home, so the keyboard lands on it when they come to the pane
   * (`focusWithin`); in the place of the field they were typing in, the rest
   * of what they type goes nowhere.
   *
   * Only the primary one, and only when there is one. A pane with nothing to
   * offer, or nothing it would recommend, has nothing to put a caret on; one
   * with a field that still takes words keeps the keys there
   * (`keysElsewhere`).
   */
  useEffect(() => {
    const button = primary.current;
    if (button === null || homeOfLanding(button)) return undefined;
    return onceQuiet(() => {
      if (mayTakeFocus(button)) button.focus();
    });
  }, [title, message]);

  const copying = useCopying();
  const button = (
    action: SurfaceAction,
    kind: "primary" | "quiet",
    index: number,
  ) => (
    <button
      key={kind}
      ref={kind === "primary" && !keysElsewhere ? primary : undefined}
      data-focus-home={
        kind === "primary" && !keysElsewhere ? "answer" : undefined
      }
      type="button"
      className="mac-button"
      data-kind={kind}
      title={action.title}
      data-busy={action.busy === true ? "" : undefined}
      aria-busy={action.busy === true || undefined}
      onClick={() => {
        if (action.busy === true) return;
        copying.pressed(action, index);
        action.run();
      }}
    >
      <BusyGlyph>{copying.said(action, index)}</BusyGlyph>
    </button>
  );
  return (
    <div className="mac mac-empty" role={role} data-tone={tone}>
      {glyph === null ? null : (
        <span className="mac-empty-glyph" aria-hidden="true">
          {glyph}
        </span>
      )}
      {title === undefined ? null : <p className="mac-empty-title">{title}</p>}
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
                : [button(actions.primary, "primary", 0)],
            alternative:
              actions.quiet === undefined
                ? []
                : [button(actions.quiet, "quiet", 1)],
          }}
        />
      ) : null}
      {children}
    </div>
  );
}

/**
 * The one wait (`docs/design-language.md`, "Response"): something is on its
 * way, and this names it, beside the spinner. Every surface that waits for
 * what it shows draws this, in the place of the content that is coming.
 *
 * It is mounted as the wait begins and says nothing until the wait has
 * lasted `--wait-after` (the stylesheet's delay), so one over before it
 * could be read is never a flash; what was there stays meanwhile. Made
 * anew (`key`) for another thing waited for, it starts again.
 *
 * - `atOnce`: the whole document has nothing else to show (the app's start,
 *   a window's first reading), so holding back would be a blank window.
 * - `line`: beside or among other words (a row, a group), not the middle of
 *   an area of its own.
 * - `since`: when it began (`performance.now()`), for one wait drawn in
 *   another place as something of it comes: it does not start again there.
 */
export function Waiting({
  label,
  atOnce = false,
  line = false,
  since,
}: {
  /** What is waited for: 「会話を読み込み中…」. Never the wait alone. */
  readonly label: string;
  readonly atOnce?: boolean;
  readonly line?: boolean;
  readonly since?: number;
}) {
  const [lasted] = useState(() =>
    since === undefined ? undefined : performance.now() - since,
  );
  const at = {
    role: "status",
    "data-at-once": atOnce ? "" : undefined,
    style:
      lasted === undefined
        ? undefined
        : ({ "--wait-lasted": `${String(lasted)}ms` } as CSSProperties),
  };
  return line ? (
    <span className="mac-wait mac-wait-line" {...at}>
      <span className="mac-spinner" aria-hidden="true" />
      <span>{label}</span>
    </span>
  ) : (
    <div className="mac mac-empty mac-wait" {...at}>
      <span className="mac-spinner" aria-hidden="true" />
      <p className="mac-empty-message">{label}</p>
    </div>
  );
}

/**
 * Something went wrong, in the Surface it went wrong in.
 *
 * The words are those of any notice (`Wording`); what the program said
 * (`technical`) is written to the log.
 */
export function Failure({
  summary,
  detail,
  actions,
  technical,
  keysElsewhere,
  children,
}: Wording & {
  readonly actions?: SurfaceAnswers;
  /** Beside it is a field that takes words still: the keys are that field's, not the primary answer's. */
  readonly keysElsewhere?: boolean;
  /** Answers a surface draws itself, where it keeps the keys (an extension's page). */
  readonly children?: ReactNode;
}) {
  return (
    <Frame
      role="alert"
      tone="failure"
      title={summary}
      message={detail}
      actions={actions}
      technical={technical}
      keysElsewhere={keysElsewhere}
      glyph={
        <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
          <path d="M16 4.6 30 27.4H2z" />
          <path d="M16 13v6M16 22.4v.8" />
        </svg>
      }
    >
      {children}
    </Frame>
  );
}

/**
 * What stands in the place of `what` until it is read: the wait, or why it did
 * not come and the way to read it again.
 */
export function UnreadSurface({
  what,
  reading,
  primary = false,
}: {
  /** What is read: 「会話」. */
  readonly what: string;
  /** Without `again` it cannot be read a second time. */
  readonly reading: Pick<PageReading, "failure"> &
    Partial<Pick<PageReading, "again">>;
  /** Reading it again is what a sheet's keys do. */
  readonly primary?: boolean;
}) {
  if (reading.failure === undefined)
    return <Waiting label={`${what}を読み込み中…`} />;
  const again =
    reading.again === undefined
      ? undefined
      : { label: RETRY_LABEL, run: reading.again };
  return (
    <Failure
      summary={`${what}を読み込めませんでした`}
      detail={reading.failure}
      actions={
        again === undefined
          ? undefined
          : primary
            ? { primary: again }
            : { quiet: again }
      }
    />
  );
}

/** A folder with nothing in it. */
const NOTHING_HERE = (
  <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
    <path d="M3.5 9a2 2 0 0 1 2-2h6.4l2.8 3.2H26.5a2 2 0 0 1 2 2V24a2 2 0 0 1-2 2h-21a2 2 0 0 1-2-2z" />
  </svg>
);

/** Nothing has gone wrong; there is simply nothing here yet. */
export function Empty({
  glyph = NOTHING_HERE,
  title,
  message,
  actions,
  children,
}: {
  /** What it would show; null: words alone are enough where it stands. */
  readonly glyph?: ReactNode;
  readonly title?: string;
  readonly message?: string;
  readonly actions?: SurfaceAnswers;
  /** As `Failure`'s. */
  readonly children?: ReactNode;
}) {
  return (
    <Frame
      role="status"
      title={title}
      message={message}
      actions={actions}
      glyph={glyph}
    >
      {children}
    </Frame>
  );
}
