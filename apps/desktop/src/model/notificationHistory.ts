/**
 * The notification history: every OS notification DevHub sent the person,
 * newest first, so one missed while away can be read afterwards.
 *
 * A notification is fed in where DevHub decides to show one
 * (`AppController.showNotification`): an Agent of the person's finished or
 * waits (`agentNotifications.ts`), an escalation reached them
 * (`escalationNotifications.ts`), or `devhub notify` said something. What the
 * notifiers decided not to show — notifications off, the person already
 * looking at it — never reaches here, so the history is what the person was
 * told, not a second reading of the board.
 *
 * Main owns it and keeps it in `<userData>/notification-history.json`, the
 * last `NOTIFICATION_HISTORY_LIMIT`. An entry is unread until the person has
 * seen it in the history (opening it reads all) or clicked its notification.
 * Each entry names what it is about as a `devhub:` link, followed the way any
 * link is (`openDevhubUrl`): a target that is gone is said plainly there.
 *
 * Pure, so the rules are tested without Electron or a file.
 */

import type { NotificationHistoryRowWire } from "../ipc/contract.js";
import { closedAgo } from "./recentlyClosed.js";

/**
 * What the history is called, everywhere it is named: the palette's command
 * (with its ellipsis), the title bar bell's tooltip, the popover's title.
 * The notice center — what DevHub said on screen, `Cmd+Q M` — is the
 * notices, never "notifications", so the two are never one word.
 */
export const NOTIFICATION_HISTORY = "Notification History";

/** The most entries kept; the oldest goes first. */
export const NOTIFICATION_HISTORY_LIMIT = 200;

export type NotificationKind =
  | "finished"
  | "waiting"
  | "escalation"
  | "message";

export interface NotificationEntry {
  /** Unique across runs: one more than the highest ever kept. */
  readonly id: number;
  /** When it was sent, in ms since the epoch. */
  readonly at: number;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  /** What it is about, as a `devhub:` link; absent for a bare message. */
  readonly link?: string;
  readonly seen: boolean;
}

export type NotificationHistory = readonly NotificationEntry[];

export interface NotificationSent {
  readonly at: number;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  readonly link?: string;
}

/** A notification was sent: it leads the history, unread. */
export function notificationSent(
  history: NotificationHistory,
  sent: NotificationSent,
): {
  readonly history: NotificationHistory;
  readonly entry: NotificationEntry;
} {
  const id = history.reduce((top, entry) => Math.max(top, entry.id), 0) + 1;
  const entry: NotificationEntry = {
    id,
    at: sent.at,
    kind: sent.kind,
    title: sent.title,
    body: sent.body,
    ...(sent.link === undefined ? {} : { link: sent.link }),
    seen: false,
  };
  return {
    entry,
    history: [entry, ...history].slice(0, NOTIFICATION_HISTORY_LIMIT),
  };
}

/** The person has seen these: one entry by id, or all of them. */
export function notificationsSeen(
  history: NotificationHistory,
  id?: number,
): NotificationHistory {
  const matches = (entry: NotificationEntry) =>
    !entry.seen && (id === undefined || entry.id === id);
  if (!history.some(matches)) return history;
  return history.map((entry) =>
    matches(entry) ? { ...entry, seen: true } : entry,
  );
}

export function unseenCount(history: NotificationHistory): number {
  return history.filter((entry) => !entry.seen).length;
}

const KIND_LABEL: Readonly<Record<NotificationKind, string>> = {
  finished: "Finished",
  waiting: "Waiting",
  escalation: "Escalation",
  message: "Message",
};

/** The second line of an entry's row: its kind, when, and what it said. */
export function notificationDetail(
  entry: NotificationEntry,
  now: number,
): string {
  const when = closedAgo(now - entry.at);
  const lead = `${KIND_LABEL[entry.kind]} · ${when}`;
  return entry.body === "" ? lead : `${lead} · ${entry.body}`;
}

/**
 * The history as the sheet draws it, newest first. `goneOf` says why what a
 * link names cannot be shown now, or nothing when it can.
 */
export function notificationRows(
  history: NotificationHistory,
  now: number,
  goneOf: (link: string) => string | undefined,
): NotificationHistoryRowWire[] {
  return history.map((entry) => {
    const gone = entry.link === undefined ? undefined : goneOf(entry.link);
    return {
      title: entry.title,
      detail: notificationDetail(entry, now),
      unread: !entry.seen,
      ...(gone === undefined ? {} : { gone }),
      ...(entry.link === undefined ? { bare: true as const } : {}),
    };
  });
}

// ------------------------------------------------------------------ decoding

const KINDS: ReadonlySet<string> = new Set(Object.keys(KIND_LABEL));

/**
 * The file's contents, as far as they read: an entry that is not one is
 * dropped rather than failing the rest. A document that is not a list is not
 * this file's, and is refused.
 */
export function decodeNotificationHistory(
  value: unknown,
  refuse: (why: string) => Error,
): NotificationHistory {
  if (
    typeof value !== "object" ||
    value === null ||
    !Array.isArray((value as { entries?: unknown }).entries)
  )
    throw refuse("it holds no list of entries");
  const entries = (value as { entries: unknown[] }).entries;
  const history: NotificationEntry[] = [];
  for (const raw of entries) {
    const entry = decodeEntry(raw);
    if (entry !== undefined) history.push(entry);
  }
  return history
    .sort((a, b) => b.at - a.at || b.id - a.id)
    .slice(0, NOTIFICATION_HISTORY_LIMIT);
}

function decodeEntry(raw: unknown): NotificationEntry | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { id, at, kind, title, body, link, seen } = raw as Record<
    string,
    unknown
  >;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    typeof kind !== "string" ||
    !KINDS.has(kind) ||
    typeof title !== "string" ||
    typeof body !== "string" ||
    (link !== undefined && typeof link !== "string") ||
    typeof seen !== "boolean"
  )
    return undefined;
  return {
    id,
    at,
    kind: kind as NotificationKind,
    title,
    body,
    ...(link === undefined ? {} : { link }),
    seen,
  };
}

/** What the file holds. */
export function encodeNotificationHistory(history: NotificationHistory): {
  readonly version: 1;
  readonly entries: NotificationHistory;
} {
  return { version: 1, entries: history };
}
