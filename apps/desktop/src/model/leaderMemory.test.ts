import { sessionId } from "./ids.js";
import { anEscalationRecord } from "./escalations.testKit.js";
import { anAgentId } from "./ids.testKit.js";
import { escalationId, taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  LESSON_CHARS,
  lessonPrompt,
  lessonReplyOf,
  lessonsAsText,
  lessonsFromText,
  lessonSkip,
  MEMORY_LINES,
  memoryChanges,
  memoryCheck,
  memoryDigest,
  memoryGiving,
  type MemoryLesson,
  memoryNotice,
  memoryText,
  withLesson,
} from "./leaderMemory.js";
import {
  lessonFailureFrom,
  lessonFrom,
  memoryGivenFrom,
} from "./tasksStorage/current/memory.js";
import type { Escalation } from "./escalations.js";

const asked = (change: Partial<Escalation> = {}): Escalation =>
  anEscalationRecord({
    id: escalationId(7),
    taskId: taskId(3),
    title: "本番DB の移行日",
    question: { markdown: "いつ移行しますか", at: 1 },
    createdAt: 1,
    origin: "member",
    kind: "question",
    answer: { markdown: "来週の月曜に", at: 2 },
    ...change,
  });

const lesson = (text: string, at = 1): MemoryLesson => ({ text, at });

describe("which master's answers are read for a lesson", () => {
  it("reads the master's own answer, with words, to a member's or the leader's question", () => {
    expect(lessonSkip(asked())).toBeUndefined();
    expect(lessonSkip(asked({ origin: "leader" }))).toBeUndefined();
  });

  it("never reads a leader turn's proxy answer, a question DevHub raised by rule, or the routine yes", () => {
    expect(
      lessonSkip(
        asked({
          answer: {
            markdown: "x",
            at: 2,
            by: { agentId: anAgentId("a"), reason: "r" },
          },
        }),
      ),
    ).toMatch(/proxy/u);
    expect(lessonSkip(asked({ origin: "devhub" }))).toMatch(/DevHub/u);
    expect(
      lessonSkip(
        asked({
          kind: "done",
          answer: { markdown: "完了", option: "完了", at: 2 },
        }),
      ),
    ).toMatch(/routine yes/u);
    // 完了 with words of the master's, or another answer to a completion, is read.
    expect(
      lessonSkip(
        asked({
          kind: "done",
          answer: { markdown: "テストが足りない", at: 2 },
        }),
      ),
    ).toBeUndefined();
    expect(lessonSkip(asked({ answer: undefined }))).toBeDefined();
  });
});

describe("the question and its reply", () => {
  it("gives the case — the summary, the leader's stance, its proxy answers on the task, the master's answer — and the list, numbered", () => {
    const prompt = lessonPrompt(
      asked({
        summary: "移行日をいつにするか",
        screening: {
          released: {
            at: 1,
            by: "person",
            reason: "本番に触るのでマスターのもの",
          },
        },
      }),
      [
        asked({
          id: escalationId(5),
          title: "DB のバックアップ",
          answer: {
            markdown: "取らずに進める",
            at: 1,
            by: { agentId: anAgentId("a"), reason: "時間がない" },
          },
        }),
      ],
      [lesson("CI が赤いままマージしない")],
    );
    expect(prompt).toContain("移行日をいつにするか");
    expect(prompt).toContain("理由: 本番に触るのでマスターのもの");
    expect(prompt).toContain(
      "DB のバックアップ → 「取らずに進める」 (理由: 時間がない)",
    );
    expect(prompt).toContain("■ マスターの答え: 「来週の月曜に」");
    expect(prompt).toContain("1. CI が赤いままマージしない");
    expect(prompt).toContain("ADD: <教訓>");
    expect(prompt).not.toContain("満杯");
  });

  it("offers only NONE and REPLACE when the list is full, and asks for a line no longer needed", () => {
    const full = Array.from({ length: MEMORY_LINES }, (_, at) =>
      lesson(`教訓 ${String(at)}`),
    );
    const prompt = lessonPrompt(asked(), [], full);
    expect(prompt).toContain(`今の記憶は ${String(MEMORY_LINES)} 行で満杯です`);
    expect(prompt).toContain("もう要らない行");
    expect(prompt).toContain("REPLACE <番号>: <教訓>");
    expect(prompt).not.toContain("ADD: <教訓>");
  });

  it("reads exactly one line of NONE, ADD: or REPLACE n:, else says why", () => {
    expect(lessonReplyOf("NONE", 0)).toEqual({ kind: "none" });
    expect(lessonReplyOf("None.", 0)).toEqual({ kind: "none" });
    expect(lessonReplyOf("add: x", 0)).toEqual({ kind: "add", text: "x" });
    expect(lessonReplyOf("`ADD: 本番は聞く`", 0)).toEqual({
      kind: "add",
      text: "本番は聞く",
    });
    expect(lessonReplyOf("REPLACE 2: まとめた", 2)).toEqual({
      kind: "replace",
      line: 2,
      text: "まとめた",
    });
    expect(lessonReplyOf("REPLACE 3: x", 2).kind).toBe("unreadable");
    expect(lessonReplyOf("覚えておきます", 0).kind).toBe("unreadable");
    expect(lessonReplyOf("NONE\nADD: x", 0).kind).toBe("unreadable");
    expect(lessonReplyOf("ADD:   ", 0).kind).toBe("unreadable");
    const long = lessonReplyOf(`ADD: ${"あ".repeat(400)}`, 0);
    expect(long.kind === "add" && [...long.text].length).toBe(LESSON_CHARS);
  });

  it("does not read an ADD to a full list: only NONE or REPLACE then", () => {
    const added = lessonReplyOf("ADD: 本番は聞く", MEMORY_LINES);
    expect(added.kind).toBe("unreadable");
    expect(added.kind === "unreadable" && added.reason).toMatch(/満杯/u);
    expect(lessonReplyOf("NONE", MEMORY_LINES)).toEqual({ kind: "none" });
    expect(lessonReplyOf("REPLACE 4: まとめた", MEMORY_LINES)).toEqual({
      kind: "replace",
      line: 4,
      text: "まとめた",
    });
  });
});

describe("the list changed", () => {
  it("adds, rewrites the line it was given, and refuses a duplicate, a full list, or a line gone meanwhile", () => {
    const list = [lesson("a"), lesson("b")];
    expect(
      withLesson(list, list, { kind: "add", text: "c" }, escalationId(7), 9),
    ).toEqual({
      lessons: [...list, { text: "c", at: 9, from: 7 }],
    });
    expect(
      withLesson(
        list,
        list,
        { kind: "replace", line: 2, text: "b2" },
        escalationId(7),
        9,
      ),
    ).toEqual({ lessons: [lesson("a"), { text: "b2", at: 9, from: 7 }] });
    expect(
      withLesson(list, list, { kind: "add", text: "a" }, escalationId(7), 9),
    ).toEqual({
      refused: "the same line is kept already",
    });
    const full = Array.from({ length: MEMORY_LINES }, (_, at) =>
      lesson(String(at)),
    );
    expect(
      "refused" in
        withLesson(full, full, { kind: "add", text: "x" }, escalationId(7), 9),
    ).toBe(true);
    // The person removed line 2 meanwhile.
    expect(
      "refused" in
        withLesson(
          [lesson("a")],
          list,
          { kind: "replace", line: 2, text: "x" },
          escalationId(7),
          9,
        ),
    ).toBe(true);
  });

  it("reads the person's text back: a line each, kept lines keeping their origin, too many or too long refused", () => {
    const before = [{ text: "a", at: 1, from: 4 }];
    expect(lessonsAsText(before)).toBe("a");
    expect(lessonsFromText("- a\n\nb\nb\n", before, 9)).toEqual({
      lessons: [
        { text: "a", at: 1, from: 4 },
        { text: "b", at: 9 },
      ],
    });
    const many = Array.from({ length: MEMORY_LINES + 1 }, (_, at) =>
      String(at),
    ).join("\n");
    expect(lessonsFromText(many, [], 9)).toEqual({
      refused: expect.stringMatching(/行までです/u),
    });
    expect(lessonsFromText("あ".repeat(LESSON_CHARS + 1), [], 9)).toEqual({
      refused: expect.stringMatching(/1 行目が長すぎます/u),
    });
  });

  it("digests the lines, not their times", () => {
    expect(memoryDigest([lesson("a", 1)])).toBe(memoryDigest([lesson("a", 2)]));
    expect(memoryDigest([lesson("a")])).not.toBe(memoryDigest([lesson("b")]));
    expect(memoryDigest([])).not.toBe(memoryDigest([lesson("a")]));
  });
});

describe("what the main leader is given, and when", () => {
  it("is the head and a line each; on its own, a system notice that asks for no reply", () => {
    expect(memoryText([lesson("a")])).toMatch(
      /^■ リーダーの記憶 .*\n.*\n- a$/u,
    );
    expect(memoryText([])).toContain("(いまは何もありません)");
    const notice = memoryNotice(memoryText([lesson("a")]), "compaction");
    expect(notice).toMatch(/^システム: 会話が要約されたので/u);
    expect(notice).toContain("返事も作業も要りません");
    expect(notice).toContain("- a");
  });

  it("is due in a new context, after a compaction and after a change; not again in the same", () => {
    const d = [lesson("a")];
    const first = memoryCheck(
      undefined,
      anAgentId("o"),
      { session: sessionId("s1"), compactions: 0 },
      d,
    );
    expect(first).toEqual({
      due: "context",
      next: { agentId: "o", session: "s1", compactions: 0, lines: ["a"] },
    });
    expect(
      memoryCheck(
        first.next,
        anAgentId("o"),
        { session: sessionId("s1"), compactions: 0 },
        d,
      ).due,
    ).toBeUndefined();
    expect(
      memoryCheck(
        first.next,
        anAgentId("o"),
        { session: sessionId("s1"), compactions: 1 },
        d,
      ).due,
    ).toBe("compaction");
    expect(
      memoryCheck(
        first.next,
        anAgentId("o"),
        { session: sessionId("s2"), compactions: 0 },
        d,
      ).due,
    ).toBe("context");
    expect(
      memoryCheck(
        first.next,
        anAgentId("p"),
        { session: sessionId("s1"), compactions: 0 },
        d,
      ).due,
    ).toBe("context");
    expect(
      memoryCheck(
        first.next,
        anAgentId("o"),
        { session: sessionId("s1"), compactions: 0 },
        [lesson("a"), lesson("b")],
      ),
    ).toMatchObject({ due: "changed", held: ["a"] });
    // Given before the session was known: learnt, not due.
    const early = memoryCheck(
      undefined,
      anAgentId("o"),
      { compactions: 0 },
      d,
    ).next;
    expect(
      memoryCheck(
        early,
        anAgentId("o"),
        { session: sessionId("s1"), compactions: 0 },
        d,
      ),
    ).toEqual({
      due: undefined,
      next: { agentId: "o", session: "s1", compactions: 0, lines: ["a"] },
    });
  });

  // A context that holds the copy given
  // before is told only what changed; one that lacks it, the whole list.
  it("is only what changed where the context holds the earlier copy, the whole list where it does not", () => {
    expect(memoryChanges(["a", "b", "c"], ["a", "b", "c", "d"])).toEqual([
      { kind: "add", text: "d" },
    ]);
    expect(memoryChanges(["a", "b", "c"], ["a", "B", "c"])).toEqual([
      { kind: "replace", was: "b", text: "B" },
    ]);
    expect(memoryChanges(["a", "b", "c"], ["a", "c"])).toEqual([
      { kind: "remove", text: "b" },
    ]);
    const lessons = ["a", "B", "c", "d"].map(lesson);
    const changed = memoryGiving(lessons, {
      due: "changed",
      held: ["a", "b", "c"],
    });
    expect(changed).toMatch(/^■ リーダーの記憶の変更 .*4 行/u);
    expect(changed).toContain("- 書き換え: 「b」→「B」");
    expect(changed).toContain("- 追加: d");
    expect(changed).not.toContain("- a");
    // After a compaction, in a new context, or when the change is the
    // whole list: the whole list.
    expect(memoryGiving(lessons, { due: "compaction" })).toBe(
      memoryText(lessons),
    );
    expect(memoryGiving(lessons, { due: "context" })).toBe(memoryText(lessons));
    expect(memoryGiving([lesson("x")], { due: "changed", held: ["a"] })).toBe(
      memoryText([lesson("x")]),
    );
  });

  it("reads back what it stored, and not the first version's records", () => {
    expect(lessonFrom({ text: "a", at: 1, from: 3 })).toEqual({
      text: "a",
      at: 1,
      from: 3,
    });
    expect(
      lessonFrom({
        escalation: 1,
        task: 1,
        at: 1,
        by: "master",
        question: "q",
        answer: "a",
      }),
    ).toBeUndefined();
    expect(
      memoryGivenFrom({ agentId: "o", compactions: 0, lines: ["x"] }),
    ).toEqual({ agentId: "o", compactions: 0, lines: ["x"] });
    // A record with no lines (an earlier version's digest): given whole again.
    expect(
      memoryGivenFrom({ agentId: "o", compactions: 0, digest: "x" }),
    ).toBeUndefined();
    expect(
      lessonFailureFrom({ at: 5, reason: "教訓が空でした", from: 2 }),
    ).toEqual({ at: 5, reason: "教訓が空でした", from: 2 });
    expect(lessonFailureFrom({ at: 5, reason: "", from: 2 })).toBeUndefined();
  });
});
