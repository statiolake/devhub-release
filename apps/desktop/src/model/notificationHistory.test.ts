import { describe, expect, it } from "vitest";
import {
  decodeNotificationHistory,
  encodeNotificationHistory,
  NOTIFICATION_HISTORY_LIMIT,
  notificationDetail,
  notificationRows,
  notificationSent,
  notificationsSeen,
  unseenCount,
  type NotificationHistory,
  type NotificationSent,
} from "./notificationHistory.js";

const sent = (at: number, link?: string): NotificationSent => ({
  at,
  kind: "finished",
  title: `Agent ${String(at)}`,
  body: "Finished: done",
  ...(link === undefined ? {} : { link }),
});

function record(count: number): NotificationHistory {
  let history: NotificationHistory = [];
  for (let at = 1; at <= count; at += 1)
    history = notificationSent(history, sent(at)).history;
  return history;
}

const refuse = (why: string) => new Error(why);

describe("the notification history", () => {
  it("keeps what was sent newest first, unread, with its link", () => {
    let history: NotificationHistory = [];
    history = notificationSent(history, sent(1, "devhub:agent/a1")).history;
    const second = notificationSent(history, sent(2, "devhub:escalation/7"));
    history = second.history;
    expect(history.map((entry) => entry.at)).toEqual([2, 1]);
    expect(history.map((entry) => entry.link)).toEqual([
      "devhub:escalation/7",
      "devhub:agent/a1",
    ]);
    expect(second.entry).toBe(history[0]);
    expect(new Set(history.map((entry) => entry.id)).size).toBe(2);
    expect(unseenCount(history)).toBe(2);
  });

  it("marks one seen by id, or all of them, and is unchanged when nothing is", () => {
    const history = record(3);
    const one = notificationsSeen(history, history[1]!.id);
    expect(one.map((entry) => entry.seen)).toEqual([false, true, false]);
    expect(unseenCount(one)).toBe(2);
    const all = notificationsSeen(one);
    expect(unseenCount(all)).toBe(0);
    expect(notificationsSeen(all)).toBe(all);
    expect(notificationsSeen(all, history[0]!.id)).toBe(all);
  });

  it(`keeps the last ${String(NOTIFICATION_HISTORY_LIMIT)}, dropping the oldest`, () => {
    const history = record(NOTIFICATION_HISTORY_LIMIT + 5);
    expect(history).toHaveLength(NOTIFICATION_HISTORY_LIMIT);
    expect(history[0]!.at).toBe(NOTIFICATION_HISTORY_LIMIT + 5);
    expect(history.at(-1)!.at).toBe(6);
    // Ids stay unique after the oldest went.
    const next = notificationSent(history, sent(1000)).entry;
    expect(history.some((entry) => entry.id === next.id)).toBe(false);
  });

  it("reads back what it wrote, seen marks and all", () => {
    const history = notificationsSeen(record(2), 1);
    const text = JSON.stringify(encodeNotificationHistory(history));
    expect(decodeNotificationHistory(JSON.parse(text), refuse)).toEqual(
      history,
    );
  });

  it("drops an entry that is not one, keeps the rest, and bounds what it reads", () => {
    const good = record(1)[0]!;
    const read = decodeNotificationHistory(
      {
        version: 1,
        entries: [good, { id: "x" }, null, { ...good, kind: "?" }],
      },
      refuse,
    );
    expect(read).toEqual([good]);
    const many = decodeNotificationHistory(
      encodeNotificationHistory(record(NOTIFICATION_HISTORY_LIMIT)),
      refuse,
    );
    expect(many).toHaveLength(NOTIFICATION_HISTORY_LIMIT);
    expect(() => decodeNotificationHistory([], refuse)).toThrow(
      "no list of entries",
    );
  });

  it("says the kind, when and what it said", () => {
    const entry = notificationSent([], sent(0)).entry;
    expect(notificationDetail(entry, 5 * 60_000)).toBe(
      "Finished · 5 min ago · Finished: done",
    );
  });

  it("draws each row with its unread mark and plainly what is gone", () => {
    let history: NotificationHistory = [];
    history = notificationSent(history, sent(1, "devhub:agent/a1")).history;
    history = notificationSent(history, sent(2, "devhub:escalation/7")).history;
    history = notificationSent(history, {
      at: 3,
      kind: "message",
      title: "DevHub",
      body: "built",
    }).history;
    history = notificationsSeen(history, history[2]!.id);
    const rows = notificationRows(history, 3, (link) =>
      link === "devhub:escalation/7"
        ? "このエスカレーションはありません。"
        : undefined,
    );
    expect(rows.map((row) => row.title)).toEqual([
      "DevHub",
      "Agent 2",
      "Agent 1",
    ]);
    expect(rows.map((row) => row.unread)).toEqual([true, true, false]);
    expect(rows.map((row) => row.gone)).toEqual([
      undefined,
      "このエスカレーションはありません。",
      undefined,
    ]);
    expect(rows.map((row) => row.bare)).toEqual([true, undefined, undefined]);
  });
});
