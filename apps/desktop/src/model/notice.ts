/**
 * What the person is told of something, declared once: its words (`Wording`),
 * carried whole by whatever says something to them (a failure drawn in its
 * place, a file that did not read), and a notice (`Notice`), which is words
 * with buttons. Whoever says or draws one adds only what is its own.
 *
 * The extension host shares it: it imports types alone.
 */

import { isOneOf } from "./oneOf.js";
import { isRecord } from "./record.js";
import { type Reason, saysMore } from "./refusal.js";

/** The one label of the action that copies a notice's detail, on the board and in a transcript. */
export const COPY_DETAIL_LABEL = "詳細をコピー";

/**
 * The levels, said once. `error`: something failed. `info`: what DevHub has
 * to say that is not already on screen (an answer the person asked for, a
 * result elsewhere, something under way). A level is the notice's mark and
 * nothing else: both arrive, leave and are kept alike.
 */
export const NOTICE_LEVELS = ["error", "info"] as const;
export type NoticeLevel = (typeof NOTICE_LEVELS)[number];

export function isNoticeLevel(value: unknown): value is NoticeLevel {
  return isOneOf(NOTICE_LEVELS, value);
}

/** The words of something the person is told, and how grave it is. */
export interface Wording {
  /** What happened, in a sentence, in the person's terms. */
  readonly summary: string;
  /** Why, and the one thing to do, in the person's terms. */
  readonly detail?: string;
  /**
   * The program's own words about it (an exception's message, a tool's
   * output): never drawn, logged, and offered as 「詳細をコピー」.
   */
  readonly technical?: string;
  /** `error` when absent (`noticeLevelOf`). */
  readonly level?: NoticeLevel;
}

export function noticeLevelOf(said: Wording): NoticeLevel {
  return said.level ?? "error";
}

/** Whether `a` tells the person what `b` does: its words, how grave it is, and what the program said. */
export function sameWording(a: Wording, b: Wording): boolean {
  return (
    a.summary === b.summary &&
    a.detail === b.detail &&
    a.technical === b.technical &&
    noticeLevelOf(a) === noticeLevelOf(b)
  );
}

/** A button on a notice: its words, and what pressing it does. */
export interface NoticeAction {
  readonly label: string;
  /**
   * It puts the notice's detail on the clipboard (`copiedDetail`): it answers
   * nothing, so it is drawn quietly by the detail, apart from the answers, and
   * says itself that it was done.
   */
  readonly copies?: true;
  readonly run: () => unknown;
}

/** A button as another process is told of it: a press goes back by its index. */
export type NoticeButton = Omit<NoticeAction, "run">;

export function buttonOf({ label, copies }: NoticeAction): NoticeButton {
  return copies === true ? { label, copies } : { label };
}

/**
 * A field for a password or the like, masked as it is typed: its name
 * (`label`), and the checkbox that keeps what was typed, when offered.
 */
export interface MaskedField {
  readonly label: string;
  readonly remember?: string;
}

/**
 * What a notice asks the person to type for one of its buttons (`action`, its
 * index among them): it goes with that button and nowhere else.
 */
export interface NoticeInput extends MaskedField {
  readonly action: number;
}

/**
 * Something the person is told, and may answer. What a button does is a
 * closure where the notice is said; drawn in another process, a `Button` is
 * a `NoticeButton`.
 */
export interface Notice<Button = NoticeAction> extends Wording {
  /** The fact it says, for as long as it holds: said again, it moves in place. Absent: an event. */
  readonly key?: string;
  /** The buttons, in reading order: the notice's own answer is the last. */
  readonly actions?: readonly Button[];
  readonly input?: NoticeInput;
}

/** An info with nothing but its summary and no button: drawn in one line. */
export function isOneLine(notice: Notice<unknown>): boolean {
  return (
    noticeLevelOf(notice) === "info" &&
    !notice.detail &&
    (notice.actions ?? []).length === 0
  );
}

/** What is drawn of it, as text: its summary, and its detail under it. */
export function drawnText(said: Wording): string {
  return said.detail ? `${said.summary}\n${said.detail}` : said.summary;
}

/**
 * The same on one line, where there is no more room (a row, a log,
 * `devhub`'s answer): a Japanese sentence ends in 。 and takes no space after
 * it.
 */
export function drawnLine({ summary, detail }: Wording): string {
  if (!detail) return summary;
  return `${summary}${summary.endsWith("。") ? "" : " "}${detail}`;
}

/**
 * What 「詳細をコピー」 copies, wherever it is offered: what is drawn and the
 * program's own words, so that what is pasted into a report stands alone.
 * Nothing, and no such button, where the program said no more than is drawn,
 * and on a one-line info, which has no buttons.
 */
export function copiedDetail(notice: Notice<unknown>): string | undefined {
  return !notice.technical || isOneLine(notice)
    ? undefined
    : `${drawnText(notice)}\n${notice.technical}`;
}

/** The words in what came over a wire, and nothing else of it; undefined where they are none. */
export function wordingIn(value: unknown): Wording | undefined {
  if (!isRecord(value)) return undefined;
  const { summary, detail, technical, level } = value as Record<
    string,
    unknown
  >;
  return typeof summary === "string" &&
    (detail === undefined || typeof detail === "string") &&
    (technical === undefined || typeof technical === "string") &&
    (level === undefined || isNoticeLevel(level))
    ? { summary, detail, technical, level }
    : undefined;
}

/**
 * That `summary` is so, and why: the person's words of the reason, and what
 * whoever asked is told where that says more.
 */
export function because(summary: string, reason: Reason): Wording {
  return {
    summary,
    detail: reason.shown,
    technical: saysMore(reason),
  };
}
