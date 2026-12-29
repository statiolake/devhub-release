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

import { isWhole } from "./wholeNumber.js";
import type { Notice, NoticeButton } from "./notice.js";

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

/** One of a row's actions: both by their place. */
export interface HistoryPress {
  readonly row: number;
  readonly action: number;
}

/** Which button of which entry an answer names; nothing for any other. */
export function historyPressed(answer: number): HistoryPress | undefined {
  if (!isWhole(answer, 0)) return undefined;
  return {
    row: Math.floor(answer / ACTIONS_STRIDE),
    action: answer % ACTIONS_STRIDE,
  };
}

/** The words of "clear all", the history's one control. */
export const NOTIFICATION_HISTORY_CLEAR = "すべて消す";

/** One notice of the history: as it was drawn, its buttons gone once it closed. */
export interface NotificationHistoryEntry extends Notice<NoticeButton> {
  readonly id: number;
  readonly at: number;
  /** Not seen yet when the history opened. */
  readonly unread: boolean;
}
