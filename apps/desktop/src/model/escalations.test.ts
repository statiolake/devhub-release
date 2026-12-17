import { describe, expect, it } from "vitest";
import {
  CAUSE_WORDS_LIMIT,
  EscalationError,
  OK_REPLY,
  YES_REPLY,
  approveAnswer,
  escalationAnswers,
  escalationQuickReplies,
  type EscalationKind,
  causeWords,
  answerEscalation,
  createEscalation,
  escalationFrom,
  escalationState,
  isOpen,
  parseEscalationId,
  withdrawEscalation,
} from "./escalations.js";

const asked = () =>
  createEscalation(
    4,
    {
      taskId: 7,
      title: "本番DBマイグレーション承認",
      markdown: "## 決めてほしいこと\n流してよいか\n",
      options: ["承認する", "見送る"],
      origin: "leader",
      kind: "question",
      links: ["https://github.com/acme/app/pull/9"],
      linkLabels: { "https://github.com/acme/app/pull/9": "移行の PR" },
      recommendation: {
        text: "承認する",
        option: "承認する",
        reversible: false,
      },
    },
    100,
  );

describe("an escalation: one question, one answer", () => {
  it("is open until the person answers it, and closed by the answer", () => {
    const one = asked();
    expect(escalationState(one)).toBe("open");
    expect(one.question).toEqual({
      markdown: "## 決めてほしいこと\n流してよいか",
      at: 100,
      options: ["承認する", "見送る"],
    });
    const answered = answerEscalation(one, "承認する", 200);
    expect(escalationState(answered)).toBe("answered");
    expect(answered.answer).toEqual({
      markdown: "承認する",
      at: 200,
      option: "承認する",
    });
    expect(isOpen(answered)).toBe(false);
    // Free words are an answer too, and no option.
    expect(
      answerEscalation(one, "月曜なら", 200).answer?.option,
    ).toBeUndefined();
  });

  it("takes 「OK」 as the quick reply of a question with no options, and refuses it where there are options", () => {
    const plain = createEscalation(
      5,
      {
        taskId: 7,
        title: "鍵を置いたか",
        markdown: "置いたら教えてください",
        origin: "member",
        kind: "question",
        links: [],
      },
      100,
    );
    expect(answerEscalation(plain, "OK", 200, "OK").answer).toEqual({
      markdown: "OK",
      at: 200,
      option: "OK",
      quickReply: true,
    });
    expect(() => answerEscalation(asked(), "OK", 200, "OK")).toThrow(
      /クイック返信にありません/u,
    );
  });

  it("is never reopened: a second answer, or one to a withdrawn one, is refused", () => {
    const answered = answerEscalation(asked(), "はい", 200);
    expect(() => answerEscalation(answered, "もう一度", 300)).toThrow(
      /続きは新しいエスカレーションに/u,
    );
    const withdrawn = withdrawEscalation(asked(), "要らなくなった", 150);
    expect(withdrawn.withdrawn).toEqual({ at: 150, note: "要らなくなった" });
    expect(escalationState(withdrawn)).toBe("withdrawn");
    expect(() => answerEscalation(withdrawn, "はい", 200)).toThrow(
      EscalationError,
    );
    expect(() => withdrawEscalation(withdrawn, undefined, 200)).toThrow(
      /withdrawn already/u,
    );
  });

  it("withdrawn, waits for no screening: a report sent back is never screened again", () => {
    const held = { ...asked(), screening: { by: "member" } };
    expect(escalationState(held)).toBe("screening");
    const withdrawn = withdrawEscalation(held, "リーダーが差し戻し: x", 150);
    expect(withdrawn.screening).toBeUndefined();
    expect(escalationState(withdrawn)).toBe("withdrawn");
  });

  it("checks what it is given", () => {
    const make = (patch: object) =>
      createEscalation(
        1,
        {
          taskId: 1,
          title: "t",
          markdown: "b",
          origin: "leader",
          kind: "question",
          recommendation: { text: "r", reversible: true },
          ...patch,
        },
        0,
      );
    expect(() => make({ title: " " })).toThrow(/には題を付けてください/u);
    expect(() => make({ markdown: "  " })).toThrow(/本文が空です/u);
    expect(() => make({ options: ["a", "a"] })).toThrow(
      /同じ選択肢が 2 回あります/u,
    );
    expect(() => make({ links: ["ftp://x"] })).toThrow(/http\(s\) の URL/u);
    // A member's carries none: its kind's buttons are the board's.
    expect(make({ recommendation: undefined }).recommendation).toBeUndefined();
    expect(() =>
      make({ recommendation: { text: "r", option: "z", reversible: true } }),
    ).toThrow(/は渡した --option のどれでもありません/u);
    expect(() =>
      make({ links: [], linkLabels: { "https://x.test/": "x" } }),
    ).toThrow(/リンクにありません/u);
  });

  it("is always on a task: constructing one on none is a DevHub bug, thrown loudly", () => {
    const request = {
      title: "タスクなし",
      markdown: "x",
      origin: "devhub",
      kind: "question",
    } as const;
    for (const taskId of [undefined, 0, 1.5, -1])
      expect(() =>
        createEscalation(
          9,
          { ...request, taskId } as unknown as Parameters<
            typeof createEscalation
          >[1],
          100,
        ),
      ).toThrow(/^DevHub bug: escalation !9 is on no task/u);
    expect(createEscalation(9, { ...request, taskId: 3 }, 100).taskId).toBe(3);
  });

  it("round-trips through the file, and refuses one that does not read", () => {
    const one = answerEscalation(asked(), "承認する", 200);
    expect(escalationFrom(JSON.parse(JSON.stringify(one)), "e")).toEqual(one);
    // Every escalation is on a task: one on none, or on no real one, is
    // refused (a file of version 7 is converted first, `migrateTasksV7`).
    const { taskId: _taskId, ...untasked } = one;
    void _taskId;
    expect(() =>
      escalationFrom(JSON.parse(JSON.stringify(untasked)), "e"),
    ).toThrow(/task is not a positive whole number/u);
    expect(() => escalationFrom({ ...one, taskId: 0 }, "e")).toThrow(
      /task is not a positive whole number/u,
    );
    expect(() => escalationFrom({ ...one, question: undefined }, "e")).toThrow(
      /no question/u,
    );
  });

  it("reads #12, 12, E12 and esc=12 as ids", () => {
    for (const text of ["#12", "12", "E12", "esc=12"])
      expect(parseEscalationId(text)).toBe(12);
    expect(parseEscalationId("x12")).toBeUndefined();
    expect(parseEscalationId("0")).toBeUndefined();
  });
});

describe("causeWords", () => {
  it("says a delivery's prompt as its first sentence, bounded", () => {
    const prompt = `メンバー (member-7) が !12「直す」(proceed, %3) を上げた。escalation show 12 を読み、${"判定する、".repeat(120)}`;
    const said = causeWords({
      kinds: ["devhub.screening"],
      words: `リーダー: devhub.screening ${prompt}`,
    });
    expect(said).toBe(
      "リーダー: devhub.screening メンバー (member-7) が !12「直す」(proceed, %3) を上げた …",
    );
    const long = causeWords({ kinds: ["x"], words: "あ".repeat(600) });
    expect([...long]).toHaveLength(CAUSE_WORDS_LIMIT);
    expect(long.endsWith("…")).toBe(true);
  });

  it("leaves a short cause as it is", () => {
    expect(
      causeWords({
        kinds: ["gate.check"],
        words: "gate.check (gate 5 「Bob の承認」)",
        fork: "fork-12",
      }),
    ).toBe("gate.check (gate 5 「Bob の承認」) — リーダー (fork-12)");
  });
});

describe("what an escalation is: one store for whoever raised it", () => {
  it("reads a member's, the leader's and DevHub's own (version 7); an origin or a kind it does not know does not read", () => {
    const stored = JSON.parse(JSON.stringify(asked())) as Record<
      string,
      unknown
    >;
    expect(escalationFrom(stored, "escalation 1")).toMatchObject({
      origin: "leader",
      kind: "question",
    });
    expect(
      escalationFrom({ ...stored, origin: "devhub" }, "escalation 1"),
    ).toMatchObject({ origin: "devhub" });
    expect(() =>
      escalationFrom({ ...stored, origin: "router" }, "escalation 1"),
    ).toThrow(/origin "router" is not one/u);
    expect(() =>
      escalationFrom({ ...stored, kind: "permission" }, "escalation 1"),
    ).toThrow(/kind "permission" is not one/u);
  });
});

describe("an escalation's answers, by role (statiolake/project-items#244)", () => {
  const asked = (
    kind: EscalationKind,
    options: readonly string[] | undefined,
    recommendation?: { readonly option?: string },
  ) => ({
    kind,
    question: options === undefined ? {} : { options },
    ...(recommendation === undefined ? {} : { recommendation }),
  });

  it("names the answer that approves, for the kinds that ask a yes of their own", () => {
    expect(approveAnswer("approval")).toBe("すすめてよい");
    expect(approveAnswer("done")).toBe("完了");
    expect(approveAnswer("suppress_event")).toBe("通知を止めてよい");
    for (const kind of ["question", "usage_limit", "browser_handover"] as const)
      expect(approveAnswer(kind)).toBeUndefined();
    // The quick replies are the escalation's options, as it was shown.
    expect(escalationQuickReplies(asked("question", ["A", "B"]))).toEqual([
      "A",
      "B",
    ]);
  });

  it("gives a question with no options and no recommendation one quick reply, 「OK」 (statiolake/project-items#306)", () => {
    expect(OK_REPLY).toBe("OK");
    expect(escalationQuickReplies(asked("question", undefined))).toEqual([
      OK_REPLY,
    ]);
    expect(escalationQuickReplies(asked("question", []))).toEqual([OK_REPLY]);
    // A recommendation with no option of its own is 「はい」: no 「OK」 beside it.
    expect(escalationQuickReplies(asked("question", undefined, {}))).toEqual([
      YES_REPLY,
    ]);
    expect(escalationAnswers(asked("question", undefined))).toEqual({
      default: undefined,
      alternatives: [OK_REPLY],
    });
  });

  it("goes on with the recommended answer, else the approving one; the rest are alternatives in their order", () => {
    expect(
      escalationAnswers(asked("approval", ["すすめてよい", "直してほしい"])),
    ).toEqual({ default: "すすめてよい", alternatives: ["直してほしい"] });
    expect(
      escalationAnswers(
        asked("approval", ["すすめてよい", "直してほしい"], {
          option: "直してほしい",
        }),
      ),
    ).toEqual({ default: "直してほしい", alternatives: ["すすめてよい"] });
    expect(escalationAnswers(asked("question", ["A", "B"], {}))).toEqual({
      default: YES_REPLY,
      alternatives: ["A", "B"],
    });
    expect(escalationAnswers(asked("question", ["A", "B"]))).toEqual({
      default: undefined,
      alternatives: ["A", "B"],
    });
  });
});
