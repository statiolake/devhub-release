/**
 * The notification history: the toasts DevHub put up in the window's
 * bottom-right corner this run, newest first, so one that hid itself before
 * it was read can be found again (the person: 「通知履歴は macOS に送る完了通知
 * ではなく、右下に出るエラー履歴にして」).
 *
 * One list, one keeper. The `toasts` page already holds every notice that
 * reached the screen (`model/noticeCenter.ts`, `shell/notices.ts`): what
 * each said, when, whether what it reports is still in force, whether the
 * person saw it. It reports that list to main whenever it changes
 * (`reportNoticeHistory`); main counts the unread on the title bar's bell and
 * draws the rows from it in the popover that drops from the bell. Choosing a
 * row goes back to the page, which does what the toast offered — Try Again,
 * Open Settings, a condition's own button — if it still can.
 *
 * Memory only, as the page's list is: what happened this run, at most
 * `NOTICE_CENTER_LIMIT` entries. The OS notifications DevHub sends (an
 * Agent finished, an escalation) are not in it: the system keeps those.
 *
 * Pure, so the rules are tested without a page.
 */

import type {
  NoticeHistoryEntryWire,
  NotificationHistoryRowWire,
} from "../ipc/contract.js";
import { NOTICE_CENTER_LIMIT } from "./noticeCenter.js";
import { closedAgo } from "./recentlyClosed.js";

/**
 * What the history is called, everywhere it is named: the palette's command
 * (with its ellipsis), the title bar bell's tooltip, the popover's title.
 */
export const NOTIFICATION_HISTORY = "通知履歴";

export function unreadCount(
  entries: readonly NoticeHistoryEntryWire[],
): number {
  return entries.filter((entry) => entry.unread).length;
}

/**
 * The rows the popover draws, newest first: what the toast said, when (and
 * its second line), and what choosing it does while it still can.
 */
export function notificationRows(
  entries: readonly NoticeHistoryEntryWire[],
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
      ...(entry.target === undefined ? {} : { target: entry.target }),
    };
  });
}

/**
 * The page's report, as far as it reads: an entry that is not one is
 * dropped rather than refusing the rest, and the list is held to the page's
 * own bound.
 */
export function decodeNoticeHistory(value: unknown): NoticeHistoryEntryWire[] {
  if (!Array.isArray(value)) return [];
  const entries: NoticeHistoryEntryWire[] = [];
  for (const raw of value as unknown[]) {
    const entry = decodeEntry(raw);
    if (entry !== undefined) entries.push(entry);
    if (entries.length === NOTICE_CENTER_LIMIT) break;
  }
  return entries;
}

function decodeEntry(raw: unknown): NoticeHistoryEntryWire | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { key, at, summary, detail, live, target, unread } = raw as Record<
    string,
    unknown
  >;
  if (
    typeof key !== "number" ||
    !Number.isSafeInteger(key) ||
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    typeof summary !== "string" ||
    (detail !== undefined && typeof detail !== "string") ||
    (live !== "alert" && live !== "status") ||
    (target !== undefined && typeof target !== "string") ||
    typeof unread !== "boolean"
  )
    return undefined;
  return {
    key,
    at,
    summary,
    ...(detail === undefined ? {} : { detail }),
    live,
    ...(target === undefined ? {} : { target }),
    unread,
  };
}
