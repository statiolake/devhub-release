/**
 * The notification history: every notice DevHub raised this run, newest
 * first, so a toast that hid itself before it was read can be found again
 * (the person: 「通知履歴は macOS に送る完了通知ではなく、右下に出るエラー履歴にして」).
 *
 * One list, one keeper: main's notice board (`main/shell/noticeBoard.ts`),
 * which raised every one of them and knows what each said, when, whether
 * what it reports still holds, and whether the person saw it. The title
 * bar's bell counts the unread; the popover that drops from it draws these
 * entries, each with what its notice had and nothing else: its words and
 * its buttons, pressable there for as long as the fact holds.
 *
 * Memory only: what happened this run, at most `NOTICE_HISTORY_LIMIT`
 * entries. The OS notifications DevHub sends (an Agent finished, an
 * escalation) are not in it: the system keeps those.
 *
 * Pure, so the rules are tested without a window.
 */

import type {
  NoticeLevel,
  NotificationHistoryRowWire,
} from "../ipc/contract.js";
import { closedAgo } from "./recentlyClosed.js";

/**
 * What the history is called, everywhere it is named: the command line's command
 * (with its ellipsis), the title bar bell's tooltip, the popover's title.
 */
export const NOTIFICATION_HISTORY = "通知履歴";

/*
 * What the history closes with, as the one number a question's answer is:
 * button `action` of entry `row`. Said and read here, so the page and main
 * cannot disagree about it. "Clear all" is its command
 * (`clear_notification_history`), which its button runs.
 */

/** More buttons than any notice has: the stride of `historyPress`. */
const ACTIONS_STRIDE = 16;

/** The answer for "button `action` of entry `row` was pressed". */
export function historyPress(row: number, action: number): number {
  return row * ACTIONS_STRIDE + action;
}

/** Which button of which entry an answer names; nothing for any other. */
export function historyPressed(
  answer: number,
): { readonly row: number; readonly action: number } | undefined {
  if (!Number.isInteger(answer) || answer < 0) return undefined;
  return {
    row: Math.floor(answer / ACTIONS_STRIDE),
    action: answer % ACTIONS_STRIDE,
  };
}

/** The words of "clear all", the history's one control. */
export const NOTIFICATION_HISTORY_CLEAR = "すべて消す";

/** As much of an entry as a row is drawn from. */
export interface NotificationHistoryEntry {
  readonly at: number;
  readonly summary: string;
  readonly detail?: string;
  readonly level: NoticeLevel;
  readonly actions: readonly string[];
  readonly unread: boolean;
}

/**
 * The rows the popover draws, newest first: each is what the notice was —
 * its level, its words, its buttons — and when.
 */
export function notificationRows(
  entries: readonly NotificationHistoryEntry[],
  now: number,
): NotificationHistoryRowWire[] {
  return entries.map((entry) => ({
    message: entry.summary,
    ...(entry.detail === undefined || entry.detail === ""
      ? {}
      : { detail: entry.detail }),
    level: entry.level,
    when: closedAgo(now - entry.at),
    actions: entry.actions,
    unread: entry.unread,
  }));
}
