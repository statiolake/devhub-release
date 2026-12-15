import { describe, expect, it } from "vitest";
import {
  historyPress,
  historyPressed,
  NOTIFICATION_HISTORY_CLEARED,
  notificationRows,
  type NotificationHistoryEntry,
} from "./notificationHistory.js";

const NOW = 10 * 60_000;

const entry = (
  minutesAgo: number,
  extra: Partial<NotificationHistoryEntry> = {},
): NotificationHistoryEntry => ({
  at: NOW - minutesAgo * 60_000,
  summary: `Failure ${String(minutesAgo)}`,
  level: "error",
  actions: [],
  unread: false,
  ...extra,
});

describe("the notification history: the notices this run", () => {
  it("draws each notice as what it was (its level, its words, its buttons) and when", () => {
    expect(
      notificationRows(
        [
          entry(0, { actions: ["設定を開く", "再試行"], unread: true }),
          entry(3, {
            level: "info",
            detail: "`gh` is not on the PATH.",
          }),
        ],
        NOW,
      ),
    ).toEqual([
      {
        message: "Failure 0",
        level: "error",
        when: "たった今",
        actions: ["設定を開く", "再試行"],
        unread: true,
      },
      {
        message: "Failure 3",
        detail: "`gh` is not on the PATH.",
        level: "info",
        when: "3 分前",
        actions: [],
        unread: false,
      },
    ]);
  });

  it("says which button of which entry was pressed as one answer, and reads it back", () => {
    expect(historyPressed(historyPress(0, 0))).toEqual({ row: 0, action: 0 });
    expect(historyPressed(historyPress(7, 2))).toEqual({ row: 7, action: 2 });
    // Clear all, and a history closed with nothing pressed, name no button.
    expect(historyPressed(NOTIFICATION_HISTORY_CLEARED)).toBeUndefined();
    expect(historyPressed(-1)).toBeUndefined();
  });
});
