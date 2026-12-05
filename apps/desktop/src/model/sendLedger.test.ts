import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TranscriptFold,
  TranscriptInvariantError,
  entryId,
  type ConversationEvent,
} from "./conversation.js";
import { SendLedger, sendAccountOf, type SendAccount } from "./sendLedger.js";

const ready: ConversationEvent = {
  type: "state",
  state: { phase: "ready", turn: "none" },
};
const sending = (...ids: string[]): ConversationEvent => ({
  type: "sending",
  sending: ids.map((id) => ({ id, text: id, images: [], origin: "person" })),
});
const taken = (id: string, send: string): ConversationEvent => ({
  type: "entry",
  entry: {
    kind: "user",
    id: entryId(id),
    parent: null,
    text: send,
    images: [],
    origin: "person",
    rewindable: true,
    send,
  },
});
const ended = (id: string, answers: string[]): ConversationEvent => ({
  type: "entry",
  entry: {
    kind: "turn-end",
    id: entryId(id),
    outcome: "completed",
    detail: undefined,
    usage: undefined,
    durationMs: undefined,
    limit: undefined,
    answers,
  },
});
/** `send` written, taken as `u<n>`, answered by `t<n>`. */
const answered = (n: number, send = `s${String(n)}`): ConversationEvent[] => [
  sending(send),
  taken(`u${String(n)}`, send),
  sending(),
  ended(`t${String(n)}`, [send]),
];

function folded(events: readonly ConversationEvent[]): TranscriptFold {
  const fold = new TranscriptFold();
  for (const event of events) fold.apply(event);
  return fold;
}

const plain = (account: SendAccount) => ({
  ...account,
  taken: [...account.taken].sort(),
});

/** After every event, the account kept is the transcript's read whole. */
/**
 * After every event of `events`: the fold's account is the transcript's
 * read whole, and a fold that keeps none (`ledger: false`, the
 * conversation's) has the same transcript.
 */
function agreesThroughout(events: readonly ConversationEvent[]): void {
  const fold = new TranscriptFold();
  const bare = new TranscriptFold(undefined, { ledger: false });
  fold.account();
  events.forEach((event, at) => {
    fold.apply(event);
    bare.apply(event);
    expect(plain(fold.account()), `after event ${String(at)}`).toEqual(
      plain(sendAccountOf(fold.current)),
    );
    expect(bare.current, `with no ledger, after event ${String(at)}`).toEqual(
      fold.current,
    );
  });
}

describe("the account of the messages DevHub wrote", () => {
  it("keeps every settlement, however many, whether a message is still open or none is: the transcript's read whole", () => {
    const open: ConversationEvent[] = [
      ready,
      sending("open"),
      taken("u0", "open"),
      sending(),
    ];
    for (let n = 1; n <= 100; n += 1) open.push(...answered(n));
    agreesThroughout(open);
    expect(folded(open).account().ends).toHaveLength(100);
    expect(folded(open).account().taken).toEqual(["open"]);
    const settled: ConversationEvent[] = [ready];
    for (let n = 1; n <= 100; n += 1) settled.push(...answered(n));
    settled.push(sending("d1"), {
      type: "dropped",
      sends: ["d1"],
      reason: "restart",
    });
    agreesThroughout(settled);
    expect(folded(settled).account().ends).toHaveLength(100);
  });

  it("never loses an answered message: answered it stays, or a rewind or a new session names it dropped", () => {
    const account = (events: ConversationEvent[]) => folded(events).account();
    const base = [ready, ...answered(1), ...answered(2)];
    const later = [...base];
    for (let n = 3; n < 100; n += 1)
      later.push(...answered(n, `x${String(n)}`));
    expect(
      account(later)
        .ends.flatMap((end) => end.answers)
        .slice(0, 2),
    ).toEqual(["s1", "s2"]);
    // A rewind to the second message takes its answer back: dropped, by name.
    const rewound = account([
      ...base,
      { type: "rewound", from: entryId("u2") },
    ]);
    expect(rewound.ends.flatMap((end) => end.answers)).toEqual(["s1"]);
    expect(rewound.dropped).toEqual([{ send: "s2", reason: "rewind" }]);
    // A new session takes every answer with it.
    const switched = account([
      ...base,
      { type: "session-switched", session: "next" },
    ]);
    expect(switched.ends).toEqual([]);
    expect(switched.dropped).toEqual([
      { send: "s1", reason: "resume" },
      { send: "s2", reason: "resume" },
    ]);
  });

  it("agrees with the transcript read whole across rewinds, retractions, new sessions and an end that changes what it answers", () => {
    agreesThroughout([
      ready,
      ...answered(1),
      sending("s2", "s3"),
      taken("u2", "s2"),
      sending("s3"),
      ended("t2", []),
      ended("t2", ["s2"]),
      taken("u3", "s3"),
      sending(),
      { type: "rewound", from: entryId("u3") },
      ...answered(4),
      {
        type: "entry",
        entry: {
          kind: "assistant",
          id: entryId("a5"),
          parent: null,
          blocks: [{ kind: "text", markdown: "ok" }],
          streaming: false,
        },
      },
      { type: "retracted", entries: [entryId("a5")] },
      sending("s5"),
      { type: "dropped", sends: ["s5"], reason: "restart" },
      ...answered(6),
      { type: "session-switched", session: "next" },
      ...answered(7),
      // An entry that becomes the message written, then is answered.
      sending("s8"),
      {
        type: "entry",
        entry: {
          kind: "user",
          id: entryId("u8"),
          parent: null,
          text: "s8",
          images: [],
          origin: "person",
          rewindable: true,
        },
      },
      taken("u8", "s8"),
      sending(),
      ended("t8", ["s8"]),
    ]);
  });

  it("is the transcript's when a fold starts from one", () => {
    const fold = folded([
      ready,
      ...answered(1),
      sending("s2"),
      taken("u2", "s2"),
    ]);
    const again = new TranscriptFold(fold.snapshot());
    again.apply(ended("t2", ["s2"]));
    expect(plain(again.account())).toEqual(plain(sendAccountOf(again.current)));
  });
});

describe("a refusal on the ledger's word", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is the adapter's break when the whole transcript says the same", () => {
    const fold = folded([ready, ...answered(1)]);
    expect(() =>
      fold.apply({ type: "dropped", sends: ["s1"], reason: "restart" }),
    ).toThrow(
      expect.objectContaining({
        name: "TranscriptInvariantError",
        message: "message s1 was dropped, but turn t1 answered it",
      }),
    );
    expect(() => fold.apply(ended("t2", ["s1"]))).toThrow(
      TranscriptInvariantError,
    );
    expect(fold.takeLedgerBreaks()).toEqual([]);
  });

  it("is the ledger broken when the whole transcript does not: said once, the ledger rebuilt from the transcript, and the line let through", () => {
    const fold = folded([ready, sending("s1"), taken("u1", "s1")]);
    // A ledger that has lost count once: it holds s1 dropped, which nothing did.
    vi.spyOn(SendLedger.prototype, "isDropped").mockReturnValueOnce(true);
    fold.apply({ type: "dropped", sends: ["s1"], reason: "restart" });
    expect(fold.current.dropped).toEqual([{ send: "s1", reason: "restart" }]);
    expect(fold.takeLedgerBreaks()).toEqual([
      "the send ledger broke: it refused (message s1 was dropped twice), which the whole transcript does not; it was rebuilt from the transcript, and the line let through",
    ]);
    expect(fold.takeLedgerBreaks()).toEqual([]);
    // The rebuilt ledger is the transcript's account, and refuses on its word.
    expect(plain(fold.account())).toEqual(plain(sendAccountOf(fold.current)));
    expect(() => fold.apply(ended("t1", ["s1"]))).toThrow(
      TranscriptInvariantError,
    );
    expect(fold.takeLedgerBreaks()).toEqual([]);
  });

  it("is never made by a fold that keeps no ledger: it has none to read, and takes what the adapter's fold let through", () => {
    const bare = new TranscriptFold(undefined, { ledger: false });
    for (const event of [ready, ...answered(1)]) bare.apply(event);
    expect(() => bare.account()).toThrow(/keeps no ledger/u);
    // What the adapter's fold refuses on the ledger's word, this one never
    // sees; given it, it neither refuses nor says a break.
    bare.apply({ type: "dropped", sends: ["s1"], reason: "restart" });
    expect(bare.current.dropped).toEqual([{ send: "s1", reason: "restart" }]);
    expect(bare.takeLedgerBreaks()).toEqual([]);
    // One event naming a message twice is no account's to say: refused.
    expect(() =>
      bare.apply({ type: "dropped", sends: ["s2", "s2"], reason: "restart" }),
    ).toThrow(TranscriptInvariantError);
  });
});
