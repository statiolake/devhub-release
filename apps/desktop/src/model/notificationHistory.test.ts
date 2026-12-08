import { describe, expect, it } from "vitest";
import type { NoticeHistoryEntryWire } from "../ipc/contract.js";
import { NOTICE_CENTER_LIMIT } from "./noticeCenter.js";
import {
  decodeNoticeHistory,
  notificationRows,
  unreadCount,
} from "./notificationHistory.js";

const NOW = 10 * 60_000;

const entry = (
  key: number,
  extra: Partial<NoticeHistoryEntryWire> = {},
): NoticeHistoryEntryWire => ({
  key,
  at: NOW - key * 60_000,
  summary: `Failure ${String(key)}`,
  live: "alert",
  unread: false,
  ...extra,
});

describe("the notification history: the toasts this run", () => {
  it("draws each toast as its message, when, and what choosing it does", () => {
    expect(
      notificationRows(
        [
          entry(0, { target: "再試行", unread: true }),
          entry(3, { detail: "`gh` is not on the PATH.", live: "status" }),
        ],
        NOW,
      ),
    ).toEqual([
      { message: "Failure 0", detail: "たった今", target: "再試行" },
      { message: "Failure 3", detail: "3 分前 · `gh` is not on the PATH." },
    ]);
  });

  it("counts what hid before it was seen", () => {
    expect(
      unreadCount([
        entry(0, { unread: true }),
        entry(1),
        entry(2, { unread: true }),
      ]),
    ).toBe(2);
  });

  it("reads the page's report, dropping what is not an entry", () => {
    expect(decodeNoticeHistory("nope")).toEqual([]);
    expect(
      decodeNoticeHistory([
        entry(1),
        { ...entry(2), live: "loud" },
        { key: 3 },
        null,
        entry(4, { target: "設定を開く" }),
      ]),
    ).toEqual([entry(1), entry(4, { target: "設定を開く" })]);
    const many = Array.from({ length: NOTICE_CENTER_LIMIT + 5 }, (_, i) =>
      entry(i),
    );
    expect(decodeNoticeHistory(many)).toHaveLength(NOTICE_CENTER_LIMIT);
  });
});
