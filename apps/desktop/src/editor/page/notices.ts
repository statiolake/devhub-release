/**
 * The Editor's errors and warnings (`docs/editor.md` "The chrome"): every
 * one is DevHub's notice, raised in main's notice board as any other
 * (`main/shell/noticeBoard.ts`); the Editor draws none of its own.
 *
 * - **A fact** has a key: one notice while it holds, updated in place if
 *   said again, closed by `resolve` once it no longer holds (a buffer whose
 *   file changed on disk, until it is reloaded or written).
 * - **An event** has none: a reply to what the person did that no widget
 *   of the Editor's can show (`:w other` that could not be written).
 * - **An action** is a closure kept here, in the page: main holds only its
 *   words, and tells the page when one is pressed (`act`), by the notice's
 *   handle (its key, or one of its own for an event).
 * - **How long one is on screen** is the board's, as for every notice
 *   (`main/shell/noticeBoard.ts`): one with buttons leaves by its time
 *   too, and is answered from the notification history after.
 */

import type { EditorNoticeWire } from "../../ipc/contract";
import { plainText } from "./feedback";

/** A button on a notice: its words, and what pressing it does. */
export interface EditorNoticeAction {
  readonly label: string;
  readonly run: () => void;
}

/** What `report` takes. */
export interface EditorNotice {
  readonly key?: string;
  /** The fact is the document's, said alike by every Editor (`EditorNoticeWire.shared`). */
  readonly shared?: boolean;
  readonly summary: string;
  /** Why, and what to do, in the person's terms. */
  readonly detail?: string;
  /** The program's own words (an exception's, a server's): never drawn, journaled and copied. */
  readonly technical?: string;
  readonly actions?: readonly EditorNoticeAction[];
  /**
   * An error when absent. `info`: nothing failed (an answer asked for, a
   * result not on screen, a question with its answer).
   */
  readonly level?: "info";
}

/** How many events' buttons are kept: an old event's press is no longer heard. */
const EVENTS_KEPT = 50;

/** Where the notices go: main's board (`EditorBridge.reportEditorNotice`). */
export interface EditorNoticePort {
  report(notice: EditorNoticeWire): void;
  resolve(key: string): void;
}

export class EditorNotices {
  /** The facts said and not resolved, with their actions. */
  private readonly open = new Map<string, readonly EditorNoticeAction[]>();
  /** The events with buttons, by their handles, the oldest first. */
  private readonly events = new Map<string, readonly EditorNoticeAction[]>();
  private nextEvent = 1;

  constructor(private readonly port: EditorNoticePort) {}

  report(notice: EditorNotice): void {
    const actions = notice.actions ?? [];
    let handle: string | undefined = notice.key;
    if (notice.key !== undefined) {
      this.open.set(notice.key, actions);
    } else if (actions.length > 0) {
      handle = `event:${String(this.nextEvent++)}`;
      this.events.set(handle, actions);
      for (const old of this.events.keys()) {
        if (this.events.size <= EVENTS_KEPT) break;
        this.events.delete(old);
      }
    }
    this.port.report({
      ...(notice.key === undefined ? {} : { key: notice.key }),
      ...(notice.shared === true ? { shared: true } : {}),
      summary: notice.summary,
      ...(notice.detail === undefined ? {} : { detail: notice.detail }),
      ...(notice.technical === undefined
        ? {}
        : { technical: notice.technical }),
      ...(notice.level === undefined ? {} : { level: notice.level }),
      ...(actions.length === 0 || handle === undefined
        ? {}
        : { actions: actions.map((one) => one.label), handle }),
    });
  }

  /** The fact `key` no longer holds; nothing when it was not said. */
  resolve(key: string): void {
    if (!this.open.delete(key)) return;
    this.port.resolve(key);
  }

  /** Whether the fact `key` is said now. */
  holds(key: string): boolean {
    return this.open.has(key);
  }

  /** The facts said now whose key starts with `prefix`. */
  keys(prefix: string): readonly string[] {
    return [...this.open.keys()].filter((key) => key.startsWith(prefix));
  }

  /** Main says a button was pressed: its closure runs. */
  act(handle: string, index: number): void {
    const action = (this.open.get(handle) ?? this.events.get(handle))?.[index];
    // A press that crossed the fact's resolve on its way: it no longer holds.
    if (action === undefined) return;
    action.run();
  }
}

/**
 * An error a command said, as a notice: its words without Vim's code
 * (`plainText`), and the lines after the first (a multi-line error) as the
 * detail.
 */
export function errorNotice(text: string): EditorNotice {
  const rest = text.split("\n").slice(1).join("\n");
  const summary = plainText(text);
  return rest === "" ? { summary } : { summary, detail: rest };
}
