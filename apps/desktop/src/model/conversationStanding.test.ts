/**
 * What every reader of "how does the conversation stand" says of one and the
 * same conversation, side by side: a row a situation, a column a reader. A
 * change of one that another does not follow is seen here.
 */

import { standingOf, clearOf } from "./conversationStanding.js";
import { describe, expect, it } from "vitest";
import { loopHeldBy } from "./agentLoop.js";
import {
  conversationStatus,
  goesOnFrom,
  isGroupTurn,
  isMaintenanceTurn,
  lastEnd,
  limitStop,
  rewindTargets,
  stoppedAt,
  turnStop,
} from "./conversationReadings.js";
import {
  EMPTY_SESSION,
  EMPTY_TRANSCRIPT,
  entryId,
  pendingId,
  type PendingMessage,
  type SentOrigin,
  type Transcript,
  type TranscriptEntry,
  type TurnEndEntry,
} from "./conversation.js";
import { permission, shell } from "./conversation.testKit.js";
import { NOTICE_WORDS } from "./noticeWords.js";

const NONE = { phase: "ready", turn: "none" } as const;
const RUNNING = { phase: "ready", turn: "running" } as const;
const CHANGING = { phase: "ready", turn: "rewinding" } as const;
const CONNECTING = { phase: "connecting" } as const;
const broken = (code: "not_signed_in" | "refused" | "protocol_mismatch") =>
  ({ phase: "broken", failure: { code, detail: "why" } }) as const;

const said = (
  id: string,
  origin: SentOrigin = "person",
  parent: string | null = null,
): TranscriptEntry => ({
  kind: "user",
  id: entryId(id),
  parent: parent === null ? null : entryId(parent),
  origin,
  text: "go",
  images: [],
  rewindable: true,
});
const notice = (id: string, text: string): TranscriptEntry => ({
  kind: "notice",
  id: entryId(id),
  parent: null,
  level: "info",
  text,
  detail: undefined,
});
const command = (line: string): TranscriptEntry => ({
  kind: "command",
  id: entryId("c1"),
  parent: null,
  line,
  output: undefined,
  failed: false,
});
const end = (more: Partial<TurnEndEntry>): TurnEndEntry => ({
  kind: "turn-end",
  id: entryId("t1"),
  outcome: "completed",
  detail: undefined,
  usage: undefined,
  durationMs: undefined,
  stopped: undefined,
  answers: [],
  ...more,
});

const COMPLETED = [said("u1"), end({})];
const STOPPED = [said("u1"), end({ outcome: "interrupted" })];
const FAILED = [said("u1"), end({ outcome: "failed", detail: "500" })];
const LIMIT = [
  said("u1"),
  end({
    outcome: "failed",
    detail: "full",
    stopped: { kind: "limit", resetsAt: 9 },
  }),
];
const CUT = [
  said("u1"),
  end({ outcome: "interrupted", stopped: { kind: "cut" } }),
  notice("n1", NOTICE_WORDS.turnCut("Claude").text),
];
const CREDIT = [
  said("u1"),
  notice("n1", NOTICE_WORDS.creditExhausted().text),
  end({
    outcome: "failed",
    detail: "no credit",
    stopped: { kind: "credit" },
  }),
];
const AFTER = notice("n2", "restarted");

const held = (more: Partial<PendingMessage>): readonly PendingMessage[] => [
  {
    id: pendingId("held:1"),
    text: "go",
    images: [],
    state: { kind: "waiting" },
    ...more,
  },
];
const WAITS = held({});
const OPEN = held({
  state: { kind: "open", by: "window", from: { kind: "waiting" } },
});
const GOES = held({
  state: { kind: "going", writing: false, from: { kind: "waiting" } },
});
const STANDS = held({ state: { kind: "stands", failure: "gone" } });
const DEVHUBS = held({ devhub: { origin: "orchestrator" } });
const DEVHUBS_GOES = held({
  state: { kind: "going", writing: false, from: { kind: "waiting" } },
  devhub: { origin: "group" },
});
const DEVHUBS_STANDS = held({
  state: { kind: "stands", failure: "gone" },
  devhub: { origin: "orchestrator" },
});
const AGAIN = held({
  state: { kind: "again", failure: "gone" },
  devhub: { origin: "orchestrator" },
});
const REVIEW = held({
  state: { kind: "review" },
  devhub: { origin: "orchestrator" },
});
const written = (text = "go", origin: SentOrigin = "person") => [
  { id: "s1", text, images: [], origin },
];
const ASKED = [permission("p1", "c1")];
const WORKS = [shell("b1", undefined)];
const SCHEDULED = { kind: "scheduled", at: 9 } as const;
const UNSCHEDULED = { kind: "unscheduled", reason: "?" } as const;

const SITUATIONS: Readonly<Record<string, Partial<Transcript>>> = {
  connecting: { state: CONNECTING },
  "connecting, one waits": { state: CONNECTING, pending: WAITS },
  "signed out": { state: broken("not_signed_in"), entries: COMPLETED },
  "signed out, limit": { state: broken("not_signed_in"), entries: LIMIT },
  "did not start": { state: broken("refused") },
  "did not start, cut": { state: broken("refused"), entries: CUT },
  "not read": { state: broken("protocol_mismatch") },
  rest: { state: NONE },
  "rest, completed": { state: NONE, entries: COMPLETED },
  turn: { state: RUNNING, entries: [said("u1")], turnOpen: true },
  "turn, asked": { state: RUNNING, entries: [said("u1")], requests: ASKED },
  "asked, no turn": { state: NONE, requests: ASKED },
  changing: { state: CHANGING, entries: COMPLETED },
  "changing, asked": { state: CHANGING, requests: ASKED },
  "changing, one waits": { state: CHANGING, pending: WAITS },
  "background, completed": {
    state: NONE,
    entries: COMPLETED,
    backgroundTasks: WORKS,
  },
  "background, failed": {
    state: NONE,
    entries: FAILED,
    backgroundTasks: WORKS,
  },
  "background, limit": { state: NONE, entries: LIMIT, backgroundTasks: WORKS },
  waits: { state: NONE, entries: COMPLETED, pending: WAITS },
  open: { state: NONE, entries: COMPLETED, pending: OPEN },
  goes: { state: NONE, entries: COMPLETED, pending: GOES },
  stands: { state: NONE, entries: COMPLETED, pending: STANDS },
  "DevHub's waits": { state: NONE, entries: COMPLETED, pending: DEVHUBS },
  "the group's goes": {
    state: NONE,
    entries: COMPLETED,
    pending: DEVHUBS_GOES,
  },
  "DevHub's stands": {
    state: NONE,
    entries: COMPLETED,
    pending: DEVHUBS_STANDS,
  },
  "DevHub's goes again": { state: NONE, entries: COMPLETED, pending: AGAIN },
  "DevHub's under review": { state: NONE, entries: COMPLETED, pending: REVIEW },
  "turn, waits": { state: RUNNING, entries: [said("u1")], pending: WAITS },
  "turn, stands": { state: RUNNING, entries: [said("u1")], pending: STANDS },
  "turn, goes": { state: RUNNING, entries: [said("u1")], pending: GOES },
  "turn, DevHub's waits": {
    state: RUNNING,
    entries: [said("u1")],
    pending: DEVHUBS,
  },
  "turn, written": { state: RUNNING, sending: written() },
  "written, no turn": { state: NONE, entries: COMPLETED, sending: written() },
  "turn open, none said": { state: NONE, entries: CUT, turnOpen: true },
  stopped: { state: NONE, entries: STOPPED },
  "stopped, waits": { state: NONE, entries: STOPPED, pending: WAITS },
  failed: { state: NONE, entries: FAILED },
  "failed, said since": { state: NONE, entries: [...FAILED, AFTER] },
  "failed, waits": { state: NONE, entries: FAILED, pending: WAITS },
  "failed, DevHub's waits": { state: NONE, entries: FAILED, pending: DEVHUBS },
  "failed, goes": { state: NONE, entries: FAILED, pending: GOES },
  "failed, next turn": { state: RUNNING, entries: [...FAILED, said("u2")] },
  "failed, changing": { state: CHANGING, entries: FAILED },
  limit: { state: NONE, entries: LIMIT },
  "limit on a turn that ended well": {
    state: NONE,
    entries: [said("u1"), end({ stopped: { kind: "limit", resetsAt: 9 } })],
  },
  "limit, scheduled": {
    state: NONE,
    entries: LIMIT,
    limitResume: SCHEDULED,
  },
  "limit, unscheduled": {
    state: NONE,
    entries: LIMIT,
    limitResume: UNSCHEDULED,
  },
  "limit, said since": { state: NONE, entries: [...LIMIT, AFTER] },
  "limit, waits": { state: NONE, entries: LIMIT, pending: WAITS },
  "limit, stands": { state: NONE, entries: LIMIT, pending: STANDS },
  "limit, DevHub's waits": { state: NONE, entries: LIMIT, pending: DEVHUBS },
  "limit, next turn": { state: RUNNING, entries: [...LIMIT, said("u2")] },
  cut: { state: NONE, entries: CUT },
  "cut, waits": { state: NONE, entries: CUT, pending: WAITS },
  "cut, goes": { state: NONE, entries: CUT, pending: GOES },
  "cut, changing": { state: CHANGING, entries: CUT },
  "cut, next turn": { state: RUNNING, entries: [...CUT, said("u2")] },
  "credit refused, turn open": {
    state: RUNNING,
    turnOpen: true,
    entries: CREDIT.slice(0, 2),
  },
  credit: { state: NONE, entries: CREDIT },
  "credit, next turn": { state: RUNNING, entries: [...CREDIT, said("u2")] },
  "credit, then failed": {
    state: NONE,
    entries: [
      ...CREDIT,
      said("u2"),
      end({ outcome: "failed", id: entryId("t2") }),
    ],
  },
  "/compact runs": { state: RUNNING, entries: [command("/compact")] },
  "/compact written": { state: RUNNING, sending: written("/compact") },
  "/compact goes": {
    state: NONE,
    pending: held({
      text: "/compact",
      state: { kind: "going", writing: false, from: { kind: "waiting" } },
    }),
  },
  "the group's turn": { state: RUNNING, entries: [said("u1", "group")] },
  "the group's written": {
    state: RUNNING,
    entries: COMPLETED,
    sending: written("go", "group"),
  },
};

function read(more: Partial<Transcript>): string {
  const t: Transcript = {
    ...EMPTY_TRANSCRIPT,
    session: { ...EMPTY_SESSION, canRewind: true },
    ...more,
  };
  const yes = (word: string, is: unknown) =>
    is === undefined || is === false ? [] : [word];
  return [
    conversationStatus(t),
    ...yes("takes", clearOf("turn", standingOf(t))),
    ...yes(`last:${String(lastEnd(t)?.outcome)}`, lastEnd(t)),
    ...yes("limitStop", limitStop(t)),
    ...yes(`turnStop:${String(turnStop(t)?.kind)}`, turnStop(t)),
    ...yes("cut", stoppedAt(t)?.kind === "cut"),
    ...yes("credit", stoppedAt(t)?.kind === "credit"),
    ...yes("続ける", goesOnFrom(t)),
    ...yes(`loop:${String(loopHeldBy(t))}`, loopHeldBy(t)),
    ...yes("upkeep", isMaintenanceTurn(t)),
    ...yes("group", isGroupTurn(t)),
    ...yes("rewinds", rewindTargets(t).size > 0),
  ].join(" ");
}

const EXPECTED: Readonly<Record<string, string>> = {
  connecting: "unknown",
  "connecting, one waits": "unknown loop:message",
  "signed out": "error last:completed turnStop:sign_in",
  "signed out, limit": "error last:failed turnStop:sign_in",
  "did not start": "error",
  "did not start, cut": "error last:interrupted cut",
  "not read": "error",
  rest: "idle takes",
  "rest, completed": "idle takes last:completed rewinds",
  turn: "working loop:turn",
  "turn, asked": "waiting loop:request",
  "asked, no turn": "waiting loop:request",
  changing: "working last:completed loop:turn upkeep",
  "changing, asked": "waiting loop:request upkeep",
  "changing, one waits": "working loop:message upkeep",
  "background, completed": "background takes last:completed rewinds",
  "background, failed":
    "error takes last:failed turnStop:failed 続ける rewinds",
  "background, limit":
    "error takes last:failed limitStop 続ける loop:limit rewinds",
  waits: "waiting takes last:completed loop:message",
  open: "waiting takes last:completed loop:message",
  goes: "working takes last:completed loop:message",
  stands: "waiting takes last:completed loop:message",
  "DevHub's waits": "idle takes last:completed rewinds",
  "the group's goes": "working takes last:completed loop:message group",
  "DevHub's stands": "waiting takes last:completed loop:message",
  "DevHub's goes again": "idle takes last:completed rewinds",
  "DevHub's under review": "idle takes last:completed rewinds",
  "turn, waits": "working loop:message",
  "turn, stands": "working loop:message",
  "turn, goes": "working loop:message",
  "turn, DevHub's waits": "working loop:turn",
  "turn, written": "working loop:turn",
  "written, no turn": "idle takes last:completed loop:turn rewinds",
  "turn open, none said": "idle takes last:interrupted rewinds",
  stopped: "idle takes last:interrupted rewinds",
  "stopped, waits": "waiting takes last:interrupted loop:message",
  failed: "error takes last:failed turnStop:failed 続ける rewinds",
  "failed, said since":
    "error takes last:failed turnStop:failed 続ける rewinds",
  "failed, waits": "waiting takes last:failed 続ける loop:message",
  "failed, DevHub's waits":
    "error takes last:failed turnStop:failed 続ける rewinds",
  "failed, goes": "working takes last:failed loop:message",
  "failed, next turn": "working last:failed loop:turn",
  "failed, changing": "working last:failed 続ける loop:turn upkeep",
  limit: "error takes last:failed limitStop 続ける loop:limit rewinds",
  "limit on a turn that ended well":
    "idle takes last:completed limitStop loop:limit rewinds",
  "limit, scheduled":
    "error takes last:failed limitStop 続ける loop:limit rewinds",
  "limit, unscheduled":
    "error takes last:failed limitStop 続ける loop:limit rewinds",
  "limit, said since": "error takes last:failed turnStop:failed 続ける rewinds",
  "limit, waits": "waiting takes last:failed 続ける loop:message",
  "limit, stands": "waiting takes last:failed 続ける loop:message",
  "limit, DevHub's waits":
    "error takes last:failed limitStop 続ける loop:limit rewinds",
  "limit, next turn": "working last:failed loop:turn",
  cut: "idle takes last:interrupted cut 続ける rewinds",
  "cut, waits": "waiting takes last:interrupted cut 続ける loop:message",
  "cut, goes": "working takes last:interrupted cut loop:message",
  "cut, changing": "working last:interrupted cut 続ける loop:turn upkeep",
  "cut, next turn": "working last:interrupted loop:turn",
  "credit refused, turn open": "working loop:turn",
  credit: "error takes last:failed turnStop:failed credit 続ける rewinds",
  "credit, next turn": "working last:failed loop:turn",
  "credit, then failed":
    "error takes last:failed turnStop:failed 続ける rewinds",
  "/compact runs": "working loop:turn upkeep",
  "/compact written": "working loop:turn upkeep",
  "/compact goes": "working takes loop:message upkeep",
  "the group's turn": "working loop:turn group",
  "the group's written": "working last:completed loop:turn group",
};

describe("how a conversation stands, by every reader of it", () => {
  it("is what the table says", () => {
    expect(
      Object.fromEntries(
        Object.entries(SITUATIONS).map(([name, more]) => [name, read(more)]),
      ),
    ).toEqual(EXPECTED);
  });
});
