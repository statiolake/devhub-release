/**
 * The notification history: every notice DevHub raised this run, newest
 * first, so a toast that hid itself before it was read can be found again
 * (the person: 「通知履歴は macOS に送る完了通知ではなく、右下に出るエラー履歴にして」).
 *
 * One list, one keeper: main's notice board (`main/shell/noticeBoard.ts`),
 * which raised every one of them and knows what each said, when, whether
 * what it reports still holds, and whether the person saw it. The title
 * bar's bell counts the unread; the popover that drops from it draws these
 * rows; choosing one that still holds presses its first button.
 *
 * Memory only: what happened this run, at most `NOTICE_HISTORY_LIMIT`
 * entries. The OS notifications DevHub sends (an Agent finished, an
 * escalation) are not in it: the system keeps those.
 *
 * Pure, so the rules are tested without a window.
 */

import type { NotificationHistoryRowWire } from "../ipc/contract.js";
import { closedAgo } from "./recentlyClosed.js";

/**
 * What the history is called, everywhere it is named: the command line's command
 * (with its ellipsis), the title bar bell's tooltip, the popover's title.
 */
export const NOTIFICATION_HISTORY = "通知履歴";

/** As much of an entry as a row is drawn from. */
export interface NotificationHistoryEntry {
  readonly at: number;
  readonly summary: string;
  readonly detail?: string;
  /** Its first button's label, while what it reports still holds. */
  readonly action?: string;
}

/**
 * The rows the popover draws, newest first: what the toast said, when (and
 * its second line), and what choosing it does while it still can.
 */
export function notificationRows(
  entries: readonly NotificationHistoryEntry[],
  now: number,
): NotificationHistoryRowWire[] {
  return entries.map((entry) => {
    const when = closedAgo(now - entry.at);
    return {
      message: entry.summary,
      detail:
        entry.detail === undefined || entry.detail === ""
          ? when
          : `${when} · ${entry.detail}`,
      ...(entry.action === undefined ? {} : { target: entry.action }),
    };
  });
}
