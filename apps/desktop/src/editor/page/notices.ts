/**
 * The Editor's errors and warnings that are not one page's (`docs/editor.md`
 * "Feedback: what a modern editor says, and where"): DevHub's notices, raised
 * in main's notice board; the Editor draws none of its own.
 * - **A fact** has a key: one notice while it holds, updated in place if said
 *   again, closed by `resolve` once it no longer holds.
 * - **An event** has none: a reply to what the person did that no widget of the
 *   Editor's can show (`:w other` that could not be written).
 * - **An action** is a closure kept here, in the page: main holds only its
 *   words, and tells the page when one is pressed (`act`), by the notice's
 *   handle (its key, or one of its own for an event).
 */

import type { EditorNoticeWire } from "../../ipc/editor";
import { firstSaid } from "../../model/cutText";
import { buttonOf, type Notice, type NoticeAction } from "../../model/notice";

/** The press of an event older than these is no longer heard. */
const EVENTS_KEPT = 50;

/** Main's board (`EditorBridge.reportEditorNotice`). */
export interface EditorNoticePort {
  report(notice: EditorNoticeWire): void;
  resolve(key: string): void;
}

export class EditorNotices {
  /** The facts said and not resolved. */
  private readonly open = new Map<string, readonly NoticeAction[]>();
  /** The events with buttons, by their handles, the oldest first. */
  private readonly events = new Map<string, readonly NoticeAction[]>();
  private nextEvent = 1;

  constructor(private readonly port: EditorNoticePort) {}

  report({ actions = [], ...said }: Notice): void {
    let handle: string | undefined = said.key;
    if (said.key !== undefined) {
      this.open.set(said.key, actions);
    } else if (actions.length > 0) {
      handle = `event:${String(this.nextEvent++)}`;
      this.events.set(handle, actions);
      for (const old of this.events.keys()) {
        if (this.events.size <= EVENTS_KEPT) break;
        this.events.delete(old);
      }
    }
    this.port.report({
      ...said,
      ...(actions.length === 0 || handle === undefined
        ? {}
        : { actions: actions.map(buttonOf), handle }),
    });
  }

  /** The fact no longer holds; nothing when it was not said. */
  resolve(key: string): void {
    if (!this.open.delete(key)) return;
    this.port.resolve(key);
  }

  act(handle: string, index: number): void {
    const action = (this.open.get(handle) ?? this.events.get(handle))?.[index];
    // A press that crossed the fact's resolve on its way: it no longer holds.
    if (action === undefined) return;
    action.run();
  }
}

/**
 * The lines after the first that says something (a multi-line error) are the
 * detail.
 */
export function errorNotice(text: string): Notice {
  const rest = text.trimStart().split("\n").slice(1).join("\n");
  const summary = firstSaid(text);
  return rest === "" ? { summary } : { summary, detail: rest };
}
