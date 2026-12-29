import { requestId } from "./conversation.js";
import { taskSubject } from "./subject.js";
import { linkId } from "./github.js";
import type { RaisedBy } from "./screening.js";
import { anAgentId } from "./ids.testKit.js";
import { taskCondition, type Condition } from "./condition.js";
import {
  taskId,
  troubleId,
  escalationId,
  type TaskId,
  type EscalationId,
} from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  answerEscalation,
  escalationState,
  isOpen,
  isPending,
  type Escalation,
  type NewEscalation,
} from "./escalations.js";
import {
  CREDENTIAL_DECLINE,
  APPROVAL_OPTIONS,
  kindOptions,
  KIND_CARDS,
  type EscalationKind,
} from "./escalationKinds.js";
import {
  answerInFile,
  choiceAnswered,
  promptAnswered,
  amendedWords,
  editDraft,
  fillOwnHead,
  promoteDraft,
  raiseByDevhub,
  raiseEscalation,
  reattachWords,
  releaseScreened,
  reraiseRequest,
  withdrawInFile,
} from "./escalationRules.js";
import type { TasksFile } from "./tasksFile.js";
import { tasksFromJson, tasksJson } from "./tasksStorage/current/file.js";
import { editTask } from "./tasks.js";
import { fileWith } from "./tasks.testKit.js";

const PULL = "https://github.com/acme/app/pull/5";

/** A member's escalation of `kind`, held for the leader's screening. */
function ask(
  taskId: TaskId,
  patch: Partial<NewEscalation> = {},
): NewEscalation {
  // A step's approval unless told otherwise.
  const kind = patch.kind ?? "approval";
  return {
    taskId,
    title: `q on ${String(taskId)}`,
    markdown: "## 実行結果\n```\nok\n```\nレビューを公開してよいか",
    origin: "member",
    kind,
    ...(kind === "approval" ? { step: "publish" } : {}),
    raisedBy: anAgentId("w"),
    screening: {},
    ...patch,
  };
}

/** The leader's own escalation, straight to the board. */
function leaderAsk(
  taskId: TaskId,
  patch: Partial<NewEscalation> = {},
): NewEscalation {
  return {
    taskId,
    title: `本番のキー on ${String(taskId)}`,
    markdown: "本番のキーがない",
    kind: "question",
    origin: "leader",
    ...patch,
  };
}

/** An agent's escalation raised, and its draft shown (its raiser stopped). */
function raise(
  file: TasksFile,
  request: NewEscalation,
  now = 10,
): {
  file: TasksFile;
  escalation: Escalation;
} {
  const drafted = raiseEscalation(file, request, now);
  return promoteDraft(drafted.file, drafted.escalation.id, now);
}

function release(file: TasksFile, id: EscalationId): TasksFile {
  return releaseScreened(file, id, "leader", "マスターにしか決められない", 20)
    .file;
}

/**
 * A member's step approval as the service raises it: never held for
 * screening (`screenedKind`), so on the board once its draft is shown.
 */
function approvalShown(file: TasksFile): TasksFile {
  const { screening: _screening, ...request } = ask(taskId(1));
  void _screening;
  const drafted = raiseEscalation(file, request, 10);
  return promoteDraft(drafted.file, drafted.escalation.id, 10).file;
}

describe("raising one", () => {
  it("makes the task's draft first: not shown, its raiser named", () => {
    const drafted = raiseEscalation(fileWith(1), ask(taskId(1)), 10);
    expect(escalationState(drafted.escalation)).toBe("draft");
    expect(drafted.escalation.draft).toEqual({});
    expect(drafted.escalation.raisedBy).toBe("w");
  });

  it("shows it once promoted: a member's held for the leader's screening, the leader's on the board, its hour from then", () => {
    const member = raise(
      fileWith(1),
      ask(taskId(1), { kind: "question" }),
      10,
    ).escalation;
    expect(escalationState(member)).toBe("screening");
    expect(member).toMatchObject({ kind: "question", origin: "member" });
    const drafted = raiseEscalation(fileWith(1), leaderAsk(taskId(1)), 10);
    const own = promoteDraft(drafted.file, escalationId(1), 70).escalation;
    expect(escalationState(own)).toBe("open");
    expect(own).toMatchObject({
      kind: "question",
      origin: "leader",
    });
    expect(own.createdAt).toBe(70);
    expect(own.question.at).toBe(70);
    expect(() => promoteDraft(drafted.file, escalationId(2), 70)).toThrow(
      /下書きではありません/u,
    );
  });

  it("releases it as written, with its kind's buttons; an approval, never screened, has them from its raise", () => {
    const one = approvalShown(fileWith(1)).escalations[0]!;
    expect(escalationState(one)).toBe("open");
    expect(one.kind).toBe("approval");
    expect(one.question.markdown).toBe(ask(taskId(1)).markdown);
    expect(one.question.options).toEqual(APPROVAL_OPTIONS);
    const blocked = release(
      raise(fileWith(1), ask(taskId(1), { kind: "question" })).file,
      escalationId(1),
    ).escalations[0]!;
    // A plain question's buttons are the ones it was raised with: none here.
    expect(blocked.question.options ?? []).toEqual([]);
    const chosen = release(
      raise(
        fileWith(1),
        ask(taskId(1), { kind: "question", options: ["A案", "B案"] }),
      ).file,
      escalationId(1),
    ).escalations[0]!;
    expect(chosen.question.options).toEqual(["A案", "B案"]);
  });
});

describe("where an approval's pull request was as it was shown", () => {
  const { screening: _screening, ...request } = ask(taskId(1));
  void _screening;
  const pull = linkId(PULL);
  const first = { pull, head: "a", own: "b" };

  it("is kept from its first showing, and read back", () => {
    const drafted = raiseEscalation(fileWith(1), request, 10);
    const shown = promoteDraft(drafted.file, escalationId(1), 20, first);
    expect(shown.escalation.shownHeads).toEqual(first);
    expect(
      tasksFromJson(JSON.parse(JSON.stringify(tasksJson(shown.file)))),
    ).toEqual(shown.file);
    // Held back and shown again: the same question.
    const held = {
      ...shown.file,
      escalations: shown.file.escalations.map((one) => ({
        ...one,
        draft: {
          held: {
            at: 30,
            under: { kind: "trouble" as const, id: troubleId(1) },
          },
        },
      })),
    };
    expect(
      promoteDraft(held, escalationId(1), 40, {
        pull,
        head: "c",
        own: "c",
      }).escalation.shownHeads,
    ).toEqual(first);
  });

  it("has the member's own filled in once, on its task's pending ones, when git answers after it was shown", () => {
    const drafted = raiseEscalation(fileWith(2), request, 10);
    const shown = promoteDraft(drafted.file, escalationId(1), 20, {
      pull,
      head: "a",
    }).file;
    expect(fillOwnHead(shown, taskId(2), "b")).toBe(shown);
    const filled = fillOwnHead(shown, taskId(1), "b");
    expect(filled.escalations[0]!.shownHeads).toEqual(first);
    expect(fillOwnHead(filled, taskId(1), "c")).toBe(filled);
  });

  it("is nothing while the head is not known, nor on another kind", () => {
    const drafted = raiseEscalation(fileWith(1), request, 10);
    expect(
      promoteDraft(drafted.file, escalationId(1), 20).escalation,
    ).not.toHaveProperty("shownHeads");
    const question = raiseEscalation(fileWith(1), leaderAsk(taskId(1)), 10);
    expect(
      promoteDraft(question.file, escalationId(1), 20, first).escalation,
    ).not.toHaveProperty("shownHeads");
  });
});

describe("drafts on a task", () => {
  it("never refuses a raise for another draft: the second is a draft beside the first", () => {
    const first = raiseEscalation(
      fileWith(2),
      ask(taskId(1), { title: "最初の問い" }),
      10,
    );
    const second = raiseEscalation(first.file, ask(taskId(1)), 11);
    expect(second.escalation.id).toBe(2);
    expect(second.escalation.taskId).toBe(1);
    expect(
      second.file.escalations.filter((one) => one.draft !== undefined),
    ).toHaveLength(2);
    // Another task: fine too.
    expect(raiseEscalation(second.file, ask(taskId(2)), 11).escalation.id).toBe(
      3,
    );
  });

  it("is amended by its raiser only, while a draft", () => {
    const first = raiseEscalation(fileWith(1), ask(taskId(1)), 10);
    const edited = editDraft(first.file, escalationId(1), anAgentId("w"), {
      title: "まとめた",
      markdown: "両方",
    });
    expect(edited.escalation).toMatchObject({
      title: "まとめた",
      question: { markdown: "両方" },
    });
    expect(() =>
      editDraft(first.file, escalationId(1), anAgentId("other"), {
        title: "x",
      }),
    ).toThrow(/w の下書きです。直せるのは上げた本人だけです/u);
    const shown = promoteDraft(edited.file, escalationId(1), 20).file;
    expect(() =>
      editDraft(shown, escalationId(1), anAgentId("w"), { title: "x" }),
    ).toThrow(/下書きではないので直せません/u);
  });

  it("is never answered: not shown yet", () => {
    const first = raiseEscalation(fileWith(1), ask(taskId(1)), 10);
    expect(() => answerInFile(first.file, escalationId(1), "はい", 30)).toThrow(
      /はまだ下書きで、マスターには出ていません/u,
    );
  });
});

describe("DevHub's raise beside the task's escalations (no tracking task for a taken slot)", () => {
  const devhub = (agent: string) => ({
    taskId: taskId(1),
    condition: taskCondition("permission", taskId(1), {
      agentId: anAgentId(agent),
      request: requestId("r1"),
    }),
    title: `DevHub ${agent}`,
    markdown: "確認を待っている",
  });

  it("is raised on the task it is given, beside whatever is shown or screened there; nothing while one stands for its condition; a task not open is a DevHub bug, thrown", () => {
    const free = raiseByDevhub(fileWith(1), devhub("a1"), taskId(1), 20);
    expect(free.raised.kind).toBe("raised");
    expect(free.raised.escalation).toMatchObject({
      id: 1,
      taskId: 1,
      kind: "question",
      origin: "devhub",
      condition: {
        subject: { kind: "task", id: 1 },
        kind: "permission",
        marks: { agentId: "a1" },
      },
    });
    expect(free.raised.escalation.question.options).toBeUndefined();
    expect(
      raiseByDevhub(free.file, devhub("a1"), taskId(1), 21).raised.kind,
    ).toBe("stands");
    for (const shown of [
      raise(fileWith(1), leaderAsk(taskId(1))).file,
      raise(fileWith(1), ask(taskId(1))).file,
    ]) {
      const beside = raiseByDevhub(shown, devhub("a1"), taskId(1), 20);
      expect(beside.raised.kind).toBe("raised");
      expect(beside.raised.escalation.taskId).toBe(1);
      expect(beside.file.escalations.filter(isPending)).toHaveLength(2);
    }
    expect(() =>
      raiseByDevhub(fileWith(1), devhub("x"), taskId(2), 20),
    ).toThrow(/DevHub bug: .*not open/u);
  });

  it("a withdrawal takes only the one withdrawn: DevHub's beside it stands", () => {
    const shown = raise(fileWith(1), leaderAsk(taskId(1)));
    const beside = raiseByDevhub(shown.file, devhub("a1"), taskId(1), 20).file;
    const kept = withdrawInFile(beside, escalationId(1), "取り下げ", 30);
    expect(kept.escalation.withdrawn).toEqual({ at: 30, note: "取り下げ" });
    expect(
      kept.file.escalations.filter(isPending).map((one) => one.id),
    ).toEqual([2]);
  });
});

describe("raising one again (escalation reraise)", () => {
  it("raises a withdrawn one as it was: its kind, title, body, links and contact; refuses an answered or pending one", () => {
    const first = raise(
      fileWith(1),
      ask(taskId(1), {
        links: [PULL],
        agentId: anAgentId("w"),
        step: "publish",
      }),
    );
    expect(() => reraiseRequest(first.file, escalationId(1))).toThrow(
      /screening/u,
    );
    const withdrawn = withdrawInFile(
      first.file,
      escalationId(1),
      "メンバーが動き出したので取り下げ",
      20,
    ).file;
    const other = raise(withdrawn, leaderAsk(taskId(1)));
    const again = reraiseRequest(other.file, escalationId(1));
    expect(again).toMatchObject({
      taskId: 1,
      kind: "approval",
      step: "publish",
      title: first.escalation.title,
      markdown: first.escalation.question.markdown,
      links: [PULL],
      agentId: "w",
    });
    const answered = answerInFile(
      other.file,
      escalationId(2),
      "済ませた",
      30,
    ).file;
    expect(() => reraiseRequest(answered, escalationId(2))).toThrow(
      /答えが出ています。続きの問いは escalation new で新しいエスカレーションとして上げてください/u,
    );
  });

  it("names the command that changes its words now: never one the other refuses", () => {
    const first = raise(
      fileWith(1),
      ask(taskId(1), { agentId: anAgentId("w") }),
    );
    // In screening: not amended in place, raised again once withdrawn.
    expect(() =>
      editDraft(first.file, escalationId(1), anAgentId("w"), { title: "x" }),
    ).toThrow(/screening: 代理判断待ち[^]*escalation new/u);
    // Another's (the leader in its screening turn): never rewritten, sent
    // back to its raiser to fix and raise anew.
    expect(() =>
      editDraft(first.file, escalationId(1), anAgentId("leader-1"), {
        title: "x",
      }),
    ).toThrow(
      /ほかの者 \(w\) が上げたもの[^]*リーダーはメンバーのエスカレーションの文面を直しません[^]*escalation screen 1 answer --text[^]*escalation new/u,
    );
    // Withdrawn: reraise as it was, or a new one for changed words; never edit.
    const back = withdrawInFile(
      first.file,
      escalationId(1),
      "スクリーナーが差し戻し: 題に番号だけ",
      20,
    ).file;
    expect(() =>
      editDraft(back, escalationId(1), anAgentId("w"), { title: "x" }),
    ).toThrow(
      /取り下げられています \(withdrawn: スクリーナーが差し戻し: 題に番号だけ\)[^]*escalation reraise 1 で上げ直せます[^]*escalation new で新しいエスカレーションとして[^]*前の文面に書き足すのではなく/u,
    );
    expect(reraiseRequest(back, escalationId(1))).toMatchObject({
      title: first.escalation.title,
      markdown: first.escalation.question.markdown,
    });
    // The screener sent it back: the same words would be judged the same.
    const returned = {
      ...back,
      escalations: back.escalations.map((one) =>
        one.id === 1
          ? {
              ...one,
              screener: {
                at: 15,
                verdict: "return" as const,
                reason: "題に番号だけ",
              },
            }
          : one,
      ),
    };
    expect(() => reraiseRequest(returned, escalationId(1))).toThrow(
      /スクリーナーが差し戻したものです \(題に番号だけ\)[^]*返事が要ります[^]*escalation reraise 1 --reply[^]*--returned 1 --reply[^]*escalation new/u,
    );
    // With its raiser's reply it goes up again, the chain with it.
    expect(
      reraiseRequest(returned, escalationId(1), "題は番号で通じます"),
    ).toMatchObject({
      returns: [{ reason: "題に番号だけ", reply: "題は番号で通じます" }],
    });
    expect(() => reraiseRequest(returned, escalationId(1), " ")).toThrow(
      /--reply が空です/u,
    );
    expect(() => reraiseRequest(back, escalationId(1), "返事")).toThrow(
      /差し戻されたものではないので、--reply は付けられません/u,
    );
    // And edit says the same: never naming a reraise it would refuse.
    expect(() =>
      editDraft(returned, escalationId(1), anAgentId("w"), { title: "x" }),
    ).toThrow(/スクリーナーが差し戻したものです/u);
    // A draft: edit, not reraise.
    const draft = raiseEscalation(fileWith(1), ask(taskId(1)), 10);
    expect(() => reraiseRequest(draft.file, escalationId(1))).toThrow(
      /下書き \(draft\) です。上げ直すのではなく escalation edit 1/u,
    );
  });
});

describe("what raising a withdrawn one anew takes (reattachWords)", () => {
  const AGENTS = [{ agentId: anAgentId("w"), name: "worker" }];

  it("names the leader's event again, says its buttons are by rule so no --option, and its contact", () => {
    const { escalation } = raise(
      fileWith(1),
      leaderAsk(taskId(1), {
        kind: "suppress_event",
        suppress: { event: "no_progress", subject: PULL },
        agentId: anAgentId("w"),
        raisedBy: anAgentId("lead"),
        screening: {},
      }),
    );
    const words = reattachWords(escalation, AGENTS);
    expect(words).toContain(
      `付け直すもの: --event no_progress --pr ${PULL} --agent w。`,
    );
    expect(words).toContain(
      "--event の問いなのでボタンは規則で「通知を止めてよい」/",
    );
    expect(words).toContain("--option は付けません");
    expect(words).toContain(
      "%1 にはエージェントがいるので、リーダーが上げるときも --agent が要ります (前と同じ w (worker))",
    );
    expect(words).not.toContain('--option "');
  });

  it("names the task's agents when the leader's named none, and says nothing of --agent where the task has none", () => {
    const { escalation } = raise(fileWith(1), leaderAsk(taskId(1)));
    expect(reattachWords(escalation, AGENTS)).toContain(
      "--agent が要ります (w (worker) のどれか)",
    );
    expect(reattachWords(escalation, [])).not.toContain("--agent");
  });

  it("names a member's own buttons and links again, its contact itself by default", () => {
    const { escalation } = raise(
      fileWith(1),
      ask(taskId(1), {
        kind: "question",
        step: undefined,
        options: ["A案", "B案"],
        links: [PULL],
        agentId: anAgentId("w"),
      }),
    );
    const words = reattachWords(escalation, AGENTS);
    expect(words).toContain(
      `付け直すもの: --option "A案" --option "B案" --link ${PULL}。`,
    );
    expect(words).not.toContain("--agent");
  });

  it("is empty for what escalation new does not raise", () => {
    const { escalation } = raise(fileWith(1), leaderAsk(taskId(1)));
    expect(reattachWords({ ...escalation, kind: "done" }, AGENTS)).toBe("");
    expect(reattachWords({ ...escalation, origin: "devhub" }, AGENTS)).toBe("");
  });
});

describe("raised again, it is the same question, complete on its own", () => {
  const REC = {
    text: "公開する",
    option: "公開する",
    reversible: true,
    undo: "非公開に戻す",
  };
  const withdrawnOne = () => {
    const first = raise(
      fileWith(1),
      ask(taskId(1), {
        kind: "question",
        step: undefined,
        options: ["公開する", "待つ"],
        recommendation: REC,
        links: [PULL],
        agentId: anAgentId("w"),
      }),
    );
    return withdrawInFile(first.file, escalationId(1), "取り下げ", 20).file;
  };
  const BODY = "## 実行結果\n```\nok\n```\nレビューを公開してよいか";

  it("carries every field it was raised with, its words among them: buttons, recommendation, links, contact (changed words are a new escalation)", () => {
    expect(reraiseRequest(withdrawnOne(), escalationId(1))).toMatchObject({
      taskId: 1,
      kind: "question",
      title: "q on 1",
      markdown: BODY,
      options: ["公開する", "待つ"],
      recommendation: REC,
      links: [PULL],
      agentId: "w",
    });
  });

  it("an edit of a draft replaces only the fields given (amendedWords)", () => {
    const first = raiseEscalation(
      fileWith(1),
      ask(taskId(1), { kind: "question", step: undefined }),
      10,
    );
    const edited = editDraft(first.file, escalationId(1), anAgentId("w"), {
      title: "新しい題",
    });
    expect(edited.escalation.title).toBe("新しい題");
    expect(edited.escalation.question.markdown).toBe(
      amendedWords(first.escalation, { title: "新しい題" }).markdown,
    );
    expect(edited.escalation.question.markdown).toContain(BODY);
  });
});

describe("answering: to what stands now; idempotent", () => {
  it("takes すすめてよい on an approval, whatever changed about its task since it was asked", () => {
    const shown = approvalShown(fileWith(1));
    const edited = {
      ...shown,
      tasks: shown.tasks.map((one) => editTask(one, { title: "別の話" }, 25)),
    };
    for (const file of [shown, edited]) {
      const result = answerInFile(
        file,
        escalationId(1),
        "すすめてよい",
        30,
        "すすめてよい",
      );
      expect(result.outcome).toEqual({ kind: "accepted" });
      expect(isOpen(result.escalation)).toBe(false);
    }
    expect(
      answerInFile(edited, escalationId(1), "ここを直して", 30).outcome,
    ).toEqual({
      kind: "answered",
    });
  });

  it("takes 完了 on a done; anything else is words for the leader", () => {
    const done = raise(fileWith(1), {
      taskId: taskId(1),
      title: "完了の報告",
      markdown: "終わった",
      kind: "done",
      origin: "member",
      options: ["完了", "直してほしい"],
    });
    expect(
      answerInFile(done.file, escalationId(1), "完了", 30, "完了").outcome,
    ).toEqual({
      kind: "accepted",
    });
    expect(
      answerInFile(
        done.file,
        escalationId(1),
        "直してほしい",
        30,
        "直してほしい",
      ).outcome,
    ).toEqual({ kind: "answered" });
  });

  it("lets the leader's screening turn answer one waiting for it; one closed changes nothing", () => {
    const held = raise(fileWith(1), ask(taskId(1))).file;
    const answered = answerInFile(held, escalationId(1), "A で進めて", 30);
    expect(answered.outcome).toEqual({ kind: "answered" });
    expect(escalationState(answered.escalation)).toBe("answered");
    expect(
      answerInFile(answered.file, escalationId(1), "もう一度", 31).outcome,
    ).toMatchObject({ kind: "unchanged" });
  });
});

describe("the two slots: what a raise does beside what the task holds", () => {
  const ROLES: readonly [EscalationKind, RaisedBy][] = [
    ["approval", "member"],
    ["question", "member"],
    ["done", "member"],
    ["approval", "leader"],
    ["question", "leader"],
    ["done", "leader"],
  ];
  const request = (
    kind: EscalationKind,
    origin: RaisedBy,
    n: number,
  ): NewEscalation => ({
    taskId: taskId(1),
    title: `x${String(n)}`,
    markdown: "body",
    kind,
    ...(kind === "approval" ? { step: "publish" } : {}),
    origin,
    ...(origin === "member" && kind !== "done" ? { screening: {} } : {}),
  });
  type Slot = "none" | "draft" | "screening" | "open";
  const SLOTS: readonly Slot[] = ["none", "draft", "screening", "open"];
  /** The task holding `slot`, from one raise of `kind`/`origin`. */
  const holding = (
    slot: Slot,
    kind: EscalationKind,
    origin: RaisedBy,
  ): TasksFile | undefined => {
    if (slot === "none") return fileWith(1);
    const drafted = raiseEscalation(fileWith(1), request(kind, origin, 1), 1);
    if (slot === "draft") return drafted.file;
    const shown = promoteDraft(drafted.file, escalationId(1), 2);
    return escalationState(shown.escalation) === slot ? shown.file : undefined;
  };
  // The rules as docs/orchestrator.md says them ("One escalation per
  // task", "Raising one: a draft"): an agent's raise is a draft of the
  // task, beside any draft there (no draft refuses a raise); DevHub's is
  // shown at once, on the task, whatever it holds.
  const expected = (_slot: Slot, raiser: "agent" | "devhub"): string => {
    if (raiser === "agent") return "draft";
    return "raised on the task";
  };

  it("is the same whatever the kind or raiser of what the task holds", () => {
    for (const slot of SLOTS)
      for (const [otherKind, otherOrigin] of ROLES) {
        const file = holding(slot, otherKind, otherOrigin);
        if (file === undefined) continue;
        for (const [kind, origin] of ROLES) {
          let got: string;
          try {
            got = escalationState(
              raiseEscalation(file, request(kind, origin, 2), 3).escalation,
            );
          } catch {
            got = "refused";
          }
          expect(
            got,
            `${slot} (${otherKind}/${otherOrigin}), ${kind}/${origin} raised`,
          ).toBe(expected(slot, "agent"));
        }
        const devhub = `${
          raiseByDevhub(
            file,
            {
              taskId: taskId(1),
              condition: {
                subject: taskSubject(taskId(1)),
                kind: "permission",
                marks: { agentId: anAgentId("x"), request: requestId("r1") },
              },
              title: "DevHub",
              markdown: "確認を待っている",
            },
            taskId(1),
            3,
          ).raised.kind
        } on the task`;
        expect(
          devhub,
          `${slot} (${otherKind}/${otherOrigin}), DevHub raised`,
        ).toBe(expected(slot, "devhub"));
      }
  });

  it("covers every slot", () => {
    const seen = new Set<Slot>();
    for (const slot of SLOTS)
      for (const [kind, origin] of ROLES)
        if (holding(slot, kind, origin) !== undefined) seen.add(slot);
    expect([...seen]).toEqual(SLOTS);
  });

  it("gives each kind its special buttons, and nothing else: the hour is every kind's", () => {
    const seen = (Object.keys(KIND_CARDS) as EscalationKind[]).map((kind) =>
      [
        kind,
        KIND_CARDS[kind].specials?.map((one) => one.button).join("・") ?? "-",
        KIND_CARDS[kind].specials?.map((one) => one.effect).join("・") ?? "-",
        kindOptions(kind)?.join("・") ?? "-",
      ].join(" "),
    );
    expect(seen).toEqual([
      "question - - -",
      "approval すすめてよい approve すすめてよい・直してほしい",
      "done 完了 close 完了・直してほしい",
      "usage_limit 上限回復まで待つ・閉じて開き直す wait_reset・reopen 上限回復まで待つ・閉じて開き直す",
      "suppress_event 通知を止めてよい suppress 通知を止めてよい・通知を続ける",
      "browser_handover できない decline_browser できない",
      "credential_question 断る decline_credential 断る",
    ]);
  });

  it("takes no words for a question about a secret, only its button, and keeps none of what was written", () => {
    const raised = raiseByDevhub(
      fileWith(1),
      {
        taskId: taskId(1),
        condition: {
          subject: taskSubject(taskId(1)),
          kind: "credential_question",
          marks: {
            agentId: anAgentId("a1"),
            question: "q3",
            since: 5,
          },
        },
        title: "シークレットの確認",
        markdown: "待っている",
        options: [CREDENTIAL_DECLINE],
      },
      taskId(1),
      20,
    ).raised.escalation;
    expect(raised.kind).toBe("credential_question");
    expect(raised.condition!.marks).toEqual({
      agentId: "a1",
      question: "q3",
      since: 5,
    });
    for (const [text, choice] of [
      ["typed-for-tests-only", undefined],
      ["typed-for-tests-only", CREDENTIAL_DECLINE],
    ] as const)
      expect(() => answerEscalation(raised, text, 30, choice)).toThrow(
        /ここには文章を書けません/u,
      );
    expect(
      answerEscalation(raised, CREDENTIAL_DECLINE, 30, CREDENTIAL_DECLINE)
        .answer,
    ).toMatchObject({ option: CREDENTIAL_DECLINE });
  });
});

describe("the person's answer to a CLI's prompt", () => {
  const ask = (request: string) => ({
    agentId: anAgentId("a1"),
    request: requestId(request),
  });
  const asked = (
    condition: Condition = taskCondition("permission", taskId(1), ask("r1")),
  ) =>
    raiseByDevhub(
      fileWith(1),
      {
        taskId: taskId(1),
        condition,
        title: "許可の確認",
        markdown: "ツールを実行してよいか",
        options: ["許可", "拒否"],
      },
      taskId(1),
      20,
    ).raised.escalation;

  it("is the latest they gave to that very prompt, never one a leader's turn gave, nor one still open", () => {
    const early = answerEscalation(asked(), "拒否", 30, "拒否");
    const late = answerEscalation(asked(), "許可", 40, "許可");
    expect(promptAnswered([late, early], ask("r1"))).toBe(late);
    expect(promptAnswered([late, early], ask("r2"))).toBeUndefined();
    expect(promptAnswered([asked()], ask("r1"))).toBeUndefined();
    const byTurn: Escalation = {
      ...late,
      answer: {
        ...late.answer!,
        by: { agentId: anAgentId("a9"), reason: "前の答えのとおり" },
      },
    };
    expect(promptAnswered([byTurn], ask("r1"))).toBeUndefined();
    expect(promptAnswered([byTurn, early], ask("r1"))).toBe(early);
    const other = answerEscalation(
      asked(taskCondition("question", taskId(1), ask("r1"))),
      "許可",
      50,
    );
    expect(promptAnswered([other], ask("r1"))).toBeUndefined();
  });

  it("is a choice of the CLI's by its button or in its very words; other words are to be read", () => {
    const choices = [{ label: "許可" }, { label: "拒否" }];
    const answer = (markdown: string, option?: string) => ({
      markdown,
      at: 1,
      ...(option === undefined ? {} : { option }),
    });
    expect(choiceAnswered(answer("", "拒否"), choices)).toBe(choices[1]);
    expect(choiceAnswered(answer(" 許可\n"), choices)).toBe(choices[0]);
    expect(
      choiceAnswered(answer("許可するが次は聞いて"), choices),
    ).toBeUndefined();
    expect(choiceAnswered(undefined, choices)).toBeUndefined();
  });
});
