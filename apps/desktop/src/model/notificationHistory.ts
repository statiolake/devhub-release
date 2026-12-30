/**
 * The notification history: every notice DevHub raised this run
 * (`docs/window-and-pages.md`), kept by main's notice board
 * (`main/shell/noticeBoard.ts`).
 *
 * Pure, so the rules are tested without a window.
 */

import { isWhole } from "./wholeNumber.js";
import type { Notice, NoticeButton } from "./notice.js";

export const NOTIFICATION_HISTORY = "通知履歴";

/*
 * What the history closes with, as the one number a question's answer is. Said
 * and read here, so the page and main cannot disagree about it.
 */

/** More buttons than any notice has: the stride of `historyPress`. */
const ACTIONS_STRIDE = 16;

export function historyPress(row: number, action: number): number {
  return row * ACTIONS_STRIDE + action;
}

export interface HistoryPress {
  readonly row: number;
  readonly action: number;
}

/** Nothing for an answer that names no button. */
export function historyPressed(answer: number): HistoryPress | undefined {
  if (!isWhole(answer, 0)) return undefined;
  return {
    row: Math.floor(answer / ACTIONS_STRIDE),
    action: answer % ACTIONS_STRIDE,
  };
}

export const NOTIFICATION_HISTORY_CLEAR = "すべて消す";

/** As it was drawn, its buttons gone once it closed. */
export interface NotificationHistoryEntry extends Notice<NoticeButton> {
  readonly id: number;
  readonly at: number;
  /** Not seen when the history opened. */
  readonly unread: boolean;
}
