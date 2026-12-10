import { describe, expect, it } from "vitest";
import {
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
  ...extra,
});

describe("the notification history: the notices this run", () => {
  it("draws each notice as its message, when, and what choosing it does", () => {
    expect(
      notificationRows(
        [
          entry(0, { action: "再試行" }),
          entry(3, { detail: "`gh` is not on the PATH." }),
        ],
        NOW,
      ),
    ).toEqual([
      { message: "Failure 0", detail: "たった今", target: "再試行" },
      { message: "Failure 3", detail: "3 分前 · `gh` is not on the PATH." },
    ]);
  });
});
