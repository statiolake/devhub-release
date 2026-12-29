/**
 * The metadata kept per CLI session once its Agent is stopped or closed:
 * the bounds, and what the file reads back.
 */

import { sessionId, type SessionId } from "./ids.js";
import { describe, expect, it } from "vitest";
import {
  boundedSessionMeta,
  decodeSessionMeta,
  encodeSessionMeta,
  givenBack,
  namedSessions,
  rememberSessionMeta,
  SESSION_META_LIMIT,
  SESSION_META_MAX_AGE_MS,
  SESSION_NAMES_LIMIT,
  SessionMetaRefused,
  sessionMetaOf,
  withNamedSessions,
  type SessionMetaRecord,
} from "./sessionMeta.js";
import type { Mend } from "./stateReading.js";

const DAY = 24 * 60 * 60 * 1000;

function record(
  session: SessionId,
  at: number,
  meta: Record<string, string> = { parent: "orch" },
): SessionMetaRecord {
  return { kind: "claude", session, meta, at };
}

describe("session metadata", () => {
  it("keeps one entry per session, newest first, and none for no pairs", () => {
    let records = rememberSessionMeta([], record(sessionId("s1"), 1));
    records = rememberSessionMeta(records, record(sessionId("s2"), 2));
    records = rememberSessionMeta(
      records,
      record(sessionId("s1"), 3, { role: "x" }),
    );
    expect(records.map((one) => [one.session, one.meta])).toEqual([
      ["s1", { role: "x" }],
      ["s2", { parent: "orch" }],
    ]);
    expect(rememberSessionMeta(records, record(sessionId("s2"), 9))).toBe(
      records,
    );
    expect(rememberSessionMeta(records, record(sessionId("s9"), 9, {}))).toBe(
      records,
    );
    expect(
      rememberSessionMeta(records, record(sessionId("s1"), 4, {})).map(
        (one) => one.session,
      ),
    ).toEqual(["s2"]);
    // The same id of the other CLI is another session.
    expect(
      rememberSessionMeta(records, {
        ...record(sessionId("s1"), 5),
        kind: "codex",
      }),
    ).toHaveLength(3);
  });

  it("is capped by count and by age", () => {
    const now = 1000 * DAY;
    const many = Array.from({ length: SESSION_META_LIMIT + 20 }, (_, index) =>
      record(sessionId(`s${String(index)}`), now - index),
    );
    const kept = boundedSessionMeta(many, now);
    expect(kept).toHaveLength(SESSION_META_LIMIT);
    expect(kept.at(-1)?.session).toBe(`s${String(SESSION_META_LIMIT - 1)}`);
    const aged = boundedSessionMeta(
      [
        record(sessionId("fresh"), now - DAY),
        record(sessionId("stale"), now - SESSION_META_MAX_AGE_MS - 1),
      ],
      now,
    );
    expect(aged.map((one) => one.session)).toEqual(["fresh"]);
    // A new entry pushes out the oldest one past the limit.
    const full = boundedSessionMeta(many, now);
    const next = rememberSessionMeta(full, record(sessionId("new"), now + 1));
    expect(next).toHaveLength(SESSION_META_LIMIT);
    expect(next[0]?.session).toBe("new");
    expect(next.some((one) => one.session === full.at(-1)?.session)).toBe(
      false,
    );
  });

  it("keeps the model a session ran on, alone too, and drops one that is not a name", () => {
    const records = rememberSessionMeta([], {
      kind: "claude",
      session: sessionId("c-9"),
      meta: {},
      model: "haiku",
      at: 5,
    });
    expect(records).toHaveLength(1);
    const text = encodeSessionMeta(records);
    expect(decodeSessionMeta(JSON.parse(text), 6, [])).toEqual(records);
    // A changed model is a change; the same one is not.
    expect(
      rememberSessionMeta(records, { ...records[0]!, model: "opus", at: 6 }),
    ).not.toBe(records);
    expect(rememberSessionMeta(records, { ...records[0]!, at: 6 })).toBe(
      records,
    );
    expect(
      decodeSessionMeta(
        {
          version: 1,
          sessions: [
            { kind: "claude", session: "c-1", meta: {}, model: "-p", at: 1 },
          ],
        },
        2,
        [],
      ),
    ).toEqual([]);
  });

  it("reads back what it wrote, and leaves out an entry that does not read", () => {
    const records: SessionMetaRecord[] = [
      {
        kind: "codex",
        session: sessionId("thread-1"),
        meta: { parent: "a", issue: "12" },
        name: "Reviewer",
        named: true,
        at: 20,
      },
      {
        kind: "claude",
        session: sessionId("c-1"),
        meta: { k: "v" },
        name: "Claude 2",
        at: 10,
      },
    ];
    const text = encodeSessionMeta(records);
    expect(JSON.parse(text)).toMatchObject({ version: 2 });
    expect(decodeSessionMeta(JSON.parse(text), 30, [])).toEqual(records);
    const document = JSON.parse(text) as { sessions: unknown[] };
    document.sessions.push(
      { kind: "shell", session: "x", meta: { k: "v" }, at: 1 },
      { kind: "claude", session: "bad id", meta: { k: "v" }, at: 1 },
      { kind: "claude", session: "c-2", meta: { "1bad": "v" }, at: 1 },
      { kind: "claude", session: "c-3", meta: { k: "a\nb" }, at: 1 },
      { kind: "claude", session: "c-4", meta: {}, at: 1 },
      { kind: "claude", session: "c-5", meta: { k: 1 }, at: 1 },
      "nothing",
    );
    const mends: Mend[] = [];
    expect(decodeSessionMeta(document, 30, mends)).toEqual(records);
    // Each is said, but the one that said nothing of its session.
    expect(mends.map((one) => one.what)).toEqual([
      "止めたセッションの記録の 1 件",
      "止めたセッションの記録の 1 件",
      "エージェントのメタデータ「1bad」",
      "エージェントのメタデータ「k」",
      "エージェントのメタデータ「k」",
      "止めたセッションの記録の 1 件",
    ]);
    expect(mends[0]?.reason).toContain("sessions[2].kind");
    expect(() =>
      decodeSessionMeta({ version: 3, sessions: [] }, 0, []),
    ).toThrow(SessionMetaRefused);
    expect(() => decodeSessionMeta([], 0, [])).toThrow(SessionMetaRefused);
  });
});

/** A session a person named, and nothing else. */
const named = (session: string, name: string, at: number) => ({
  kind: "claude" as const,
  session: sessionId(session),
  meta: {},
  name,
  named: true as const,
  at,
});

describe("the name a person gave a session", () => {
  it("is kept alone, and stays when only a label comes after it", () => {
    let records = rememberSessionMeta([], named("s1", "review", 1));
    expect(records).toHaveLength(1);
    // Its Agent gone on with by one nobody named, which has pairs.
    records = rememberSessionMeta(records, {
      ...record(sessionId("s1"), 2, { role: "x" }),
      name: "Claude 2",
    });
    expect(records).toEqual([
      { ...named("s1", "review", 2), meta: { role: "x" } },
    ]);
    // The pairs taken away again: the name is still there.
    records = rememberSessionMeta(records, record(sessionId("s1"), 3, {}));
    expect(records).toEqual([named("s1", "review", 3)]);
    expect(rememberSessionMeta(records, record(sessionId("s1"), 9, {}))).toBe(
      records,
    );
    // Another name a person gives takes its place.
    expect(
      rememberSessionMeta(records, named("s1", "release", 4)).map(
        (one) => one.name,
      ),
    ).toEqual(["release"]);
  });

  it("outlasts what else is kept of the session, alone, and has a bound of its own", () => {
    const now = 1000 * DAY;
    const old = now - SESSION_META_MAX_AGE_MS - 1;
    const kept = boundedSessionMeta(
      [
        { ...named("aged", "review", old), meta: { role: "x" } },
        ...Array.from({ length: SESSION_META_LIMIT }, (_, index) =>
          record(sessionId(`s${String(index)}`), now - index),
        ),
        { ...named("beyond", "release", now - DAY), meta: { role: "x" } },
        // What DevHub calls a session of its own is nobody's name for it.
        {
          ...named("own", "quick_text", old),
          meta: { purpose: "quick_text" },
        },
      ],
      now,
    );
    expect(kept).toHaveLength(SESSION_META_LIMIT + 2);
    expect(kept.slice(-2)).toEqual([
      named("beyond", "release", now - DAY),
      named("aged", "review", old),
    ]);
    const many = boundedSessionMeta(
      Array.from({ length: SESSION_NAMES_LIMIT + 5 }, (_, index) =>
        named(`n${String(index)}`, "n", index),
      ),
      now,
    );
    expect(many).toHaveLength(SESSION_NAMES_LIMIT);
    expect(many.at(-1)?.session).toBe("n5");
  });

  it("reads back as it was written, and from a file of version 1", () => {
    const records = [named("s1", "review", 5)];
    const document = JSON.parse(encodeSessionMeta(records)) as object;
    expect(decodeSessionMeta(document, 6, [])).toEqual(records);
    expect(decodeSessionMeta({ ...document, version: 1 }, 6, [])).toEqual(
      records,
    );
  });
});

describe("the names an older state.json has", () => {
  it("are taken in, the newer of two names of a session standing", () => {
    const records: SessionMetaRecord[] = [
      { ...named("newer-here", "here", 20), meta: { k: "v" } },
      { ...named("older-here", "here", 5), meta: { k: "v" } },
      { ...record(sessionId("label"), 20), name: "Claude 2" },
    ];
    const taken = withNamedSessions(
      records,
      [
        named("newer-here", "there", 10),
        named("older-here", "there", 10),
        named("label", "there", 10),
        named("alone", "there", 10),
        named("alone", "before", 3),
      ],
      30,
    );
    const of = (session: string) =>
      sessionMetaOf(taken, { cli: "claude", session: sessionId(session) });
    expect(taken).toHaveLength(4);
    expect(of("newer-here")).toEqual(records[0]);
    expect(of("older-here")).toMatchObject({ name: "there", meta: { k: "v" } });
    expect(of("label")).toMatchObject({
      name: "there",
      named: true,
      meta: { parent: "orch" },
      at: 20,
    });
    expect(of("alone")).toEqual(named("alone", "there", 10));
    // Taken in again (a start that ended before the state was written): nothing.
    expect(withNamedSessions(taken, [named("alone", "there", 10)], 30)).toBe(
      taken,
    );
  });

  it("are read leniently: absent is none, and an entry that does not read is left out", () => {
    const read = (value: unknown) => namedSessions("session_names", value);
    expect(read(undefined)).toEqual([]);
    expect(read("nonsense")).toEqual([]);
    expect(
      read([
        { kind: "claude", session: "s1", name: "Docs", at: 5 },
        { kind: "cursor", session: "s2", name: "x", at: 5 },
        { kind: "codex", session: "../etc", name: "x", at: 5 },
        { kind: "codex", session: "t1", name: " ", at: 5 },
        { kind: "codex", session: "t2", name: "Parser" },
        null,
      ]),
    ).toEqual([{ kind: "claude", session: "s1", name: "Docs", at: 5 }]);
  });
});

describe("what an Agent that goes on with a session is given back", () => {
  const kept = { ...named("s1", "review", 1), meta: { role: "x" } };
  const none = { named: false, meta: {}, managed: false };
  it.each([
    [
      "one with nothing of its own",
      none,
      kept,
      { name: "review", meta: { role: "x" }, managed: false },
    ],
    [
      "one a person named",
      { ...none, named: true },
      kept,
      { meta: { role: "x" }, managed: false },
    ],
    [
      "one with pairs of its own",
      { ...none, meta: { k: "v" } },
      kept,
      { name: "review", meta: {}, managed: false },
    ],
    [
      "one with both",
      { named: true, meta: { k: "v" }, managed: false },
      kept,
      undefined,
    ],
    [
      "a session that had only DevHub's label",
      none,
      {
        ...record(sessionId("s1"), 1),
        name: "Claude 2",
        managed: true as const,
      },
      { meta: { parent: "orch" }, managed: true },
    ],
    ["a session nothing is kept of", none, undefined, undefined],
  ])("%s", (_case, agent, record, given) => {
    expect(givenBack(record, agent)).toEqual(given);
  });
});
