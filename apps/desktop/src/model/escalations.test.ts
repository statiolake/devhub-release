import { anEscalationId, aTaskId, anEscalationNumber } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  CAUSE_WORDS_LIMIT,
  causeWords,
  answerEscalation,
  createEscalation,
  escalationState,
  isOpen,
  picturesUnread,
  withdrawEscalation,
} from "./escalations.js";
import { EscalationError } from "./escalationChecks.js";
import { KIND_CARDS } from "./escalationKinds.js";
import { escalationFrom } from "./tasksStorage/current/escalation.js";
import { wrong } from "./fake.testKit.js";

const asked = () =>
  createEscalation(
    anEscalationId(4),
    anEscalationNumber(4),
    {
      taskId: aTaskId(7),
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

describe("the person's pictures with an answer", () => {
  const shot = ["shot.png"];
  it("go with no button DevHub settles by rule, whatever its kind", () => {
    for (const { kind, specials } of Object.values(KIND_CARDS))
      for (const { button, leaderActs } of specials ?? []) {
        const said = picturesUnread(
          kind,
          { option: button, markdown: "![](shot.png)" },
          shot,
        );
        if (leaderActs) expect(said).toBeUndefined();
        else expect(said).toContain(`「${button}」`);
      }
  });

  it("go with the person's own words beside such a button, and with every other answer", () => {
    expect(
      picturesUnread(
        "done",
        { option: "完了", markdown: "ここだけ直して\n\n![](shot.png)" },
        shot,
      ),
    ).toBeUndefined();
    expect(
      picturesUnread("done", { option: "直してほしい", markdown: "" }, shot),
    ).toBeUndefined();
    expect(
      picturesUnread("done", { option: "完了", markdown: "完了" }, []),
    ).toBeUndefined();
  });
});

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
      anEscalationId(5),
      anEscalationNumber(5),
      {
        taskId: aTaskId(7),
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
      /もう取り下げられています/u,
    );
  });

  it("withdrawn, waits for no screening: a report sent back is never screened again", () => {
    const held = { ...asked(), screening: {} };
    expect(escalationState(held)).toBe("screening");
    const withdrawn = withdrawEscalation(held, "リーダーが差し戻し: x", 150);
    expect(escalationState(withdrawn)).toBe("withdrawn");
  });

  it("checks what it is given", () => {
    const make = (patch: object) =>
      createEscalation(
        anEscalationId(1),
        anEscalationNumber(1),
        {
          taskId: aTaskId(1),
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
    for (const taskId of [undefined, "", "3", 3])
      expect(() =>
        createEscalation(
          anEscalationId(9),
          anEscalationNumber(9),
          { ...request, taskId: wrong(taskId) },
          100,
        ),
      ).toThrow(/^DevHub bug: escalation !9 is on no task/u);
    expect(
      createEscalation(
        anEscalationId(9),
        anEscalationNumber(9),
        { ...request, taskId: aTaskId(3) },
        100,
      ).taskId,
    ).toBe(aTaskId(3));
  });

  it("round-trips through the file, and refuses one that does not read", () => {
    const one = answerEscalation(asked(), "承認する", 200);
    expect(escalationFrom(JSON.parse(JSON.stringify(one)), "e")).toEqual(one);
    // A file of version 7 is converted first (`migrateTasksV7`).
    const { taskId: _taskId, ...untasked } = one;
    void _taskId;
    expect(() =>
      escalationFrom(JSON.parse(JSON.stringify(untasked)), "e"),
    ).toThrow(/is on no task/u);
    expect(() => escalationFrom({ ...one, taskId: 0 }, "e")).toThrow(
      /is on no task/u,
    );
    expect(() => escalationFrom({ ...one, question: undefined }, "e")).toThrow(
      /no question/u,
    );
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
