import { describe, expect, it } from "vitest";
import {
  escalationFrom as readEscalation,
  escalationState,
  isOpen,
  isPending,
  APPROVAL_OPTIONS,
  kindOptions,
  KIND_CARDS,
  type Escalation,
  type EscalationKind,
  type EscalationOrigin,
  type NewEscalation,
} from "./escalations.js";
import {
  answerInFile,
  amendedWords,
  editDraft,
  premiseProblems,
  promoteDraft,
  raiseByDevhub,
  raiseEscalation,
  reattachWords,
  releaseScreened,
  reraiseRequest,
  withdrawInFile,
  type BranchHeads,
} from "./escalationRules.js";
import {
  KINDS_CHANGED_NOTE,
  migrateTasksV3,
  migrateTasksV4,
  migrateTasksV5,
} from "./taskMigration.js";
import {
  EMPTY_TASKS,
  createTask,
  editTask,
  tasksFromJson,
  type TasksFile,
} from "./tasks.js";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const PULL = "https://github.com/acme/app/pull/5";

function fileWith(count: number): TasksFile {
  const tasks = Array.from({ length: count }, (_, index) =>
    createTask(index + 1, { title: `task ${String(index + 1)}` }, 0),
  );
  return { ...EMPTY_TASKS, nextTask: count + 1, tasks };
}

/** A member's escalation of `kind`, held for the leader's screening. */
function ask(
  taskId: number,
  patch: Partial<NewEscalation> = {},
): NewEscalation {
  // A step's approval unless told otherwise: the kind with a premise.
  const kind = patch.kind ?? "approval";
  return {
    taskId,
    title: `q on ${String(taskId)}`,
    markdown: "## 実行結果\n```\nok\n```\nレビューを公開してよいか",
    origin: "member",
    kind,
    ...(kind === "approval" ? { step: "publish" } : {}),
    screeningBy: "w",
    ...patch,
  };
}

/** The leader's own escalation, straight to the board. */
function leaderAsk(
  taskId: number,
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

const heads: BranchHeads = (name) => ({ [PULL]: SHA_A })[name];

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

function release(file: TasksFile, id: number): TasksFile {
  return releaseScreened(file, id, "leader", "マスターにしか決められない", 20)
    .file;
}

/**
 * A member's step approval as the service raises it: never held for
 * screening (`screenedKind`), so on the board once its draft is shown, its
 * premise taken as it is raised, with the head DevHub read then.
 */
function approvalShown(file: TasksFile): TasksFile {
  const { screeningBy: _screening, ...request } = ask(1);
  void _screening;
  const drafted = raiseEscalation(file, request, 10, {
    branches: { [PULL]: SHA_A },
  });
  return promoteDraft(drafted.file, drafted.escalation.id, 10).file;
}

describe("raising one", () => {
  it("makes the task's draft first: not shown, its raiser named", () => {
    const drafted = raiseEscalation(fileWith(1), ask(1), 10, { by: "w" });
    expect(escalationState(drafted.escalation)).toBe("draft");
    expect(drafted.escalation.draft).toEqual({ by: "w" });
  });

  it("shows it once promoted: a member's held for the leader's screening, the leader's on the board, its hour from then", () => {
    const member = raise(
      fileWith(1),
      ask(1, { kind: "question" }),
      10,
    ).escalation;
    expect(escalationState(member)).toBe("screening");
    expect(member).toMatchObject({ kind: "question", origin: "member" });
    const drafted = raiseEscalation(fileWith(1), leaderAsk(1), 10);
    const own = promoteDraft(drafted.file, 1, 70).escalation;
    expect(escalationState(own)).toBe("open");
    expect(own).toMatchObject({
      kind: "question",
      origin: "leader",
    });
    expect(own.createdAt).toBe(70);
    expect(own.question.at).toBe(70);
    expect(() => promoteDraft(drafted.file, 2, 70)).toThrow(
      /下書きではありません/u,
    );
  });

  it("releases it as written, with its kind's buttons and no premise; an approval, never screened, has its premise from its raise", () => {
    const one = approvalShown(fileWith(1)).escalations[0]!;
    expect(escalationState(one)).toBe("open");
    expect(one.kind).toBe("approval");
    expect(one.question.markdown).toBe(ask(1).markdown);
    expect(one.question.options).toEqual(APPROVAL_OPTIONS);
    expect(one.premise).toMatchObject({ branches: { [PULL]: SHA_A } });
    const blocked = release(
      raise(fileWith(1), ask(1, { kind: "question" })).file,
      1,
    ).escalations[0]!;
    // A plain question's buttons are the ones it was raised with: none here.
    expect(blocked.question.options ?? []).toEqual([]);
    expect(blocked).not.toHaveProperty("premise");
    const chosen = release(
      raise(fileWith(1), ask(1, { kind: "question", options: ["A案", "B案"] }))
        .file,
      1,
    ).escalations[0]!;
    expect(chosen.question.options).toEqual(["A案", "B案"]);
  });
});

describe("drafts on a task", () => {
  it("never refuses a raise for another draft: the second is a draft beside the first", () => {
    const first = raiseEscalation(
      fileWith(2),
      ask(1, { title: "最初の問い" }),
      10,
      { by: "w" },
    );
    const second = raiseEscalation(first.file, ask(1), 11, { by: "w" });
    expect(second.escalation.id).toBe(2);
    expect(second.escalation.taskId).toBe(1);
    expect(
      second.file.escalations.filter((one) => one.draft !== undefined),
    ).toHaveLength(2);
    // Another task: fine too.
    expect(raiseEscalation(second.file, ask(2), 11).escalation.id).toBe(3);
  });

  it("is amended by its raiser only, while a draft", () => {
    const first = raiseEscalation(fileWith(1), ask(1), 10, { by: "w" });
    const edited = editDraft(first.file, 1, "w", {
      title: "まとめた",
      markdown: "両方",
    });
    expect(edited.escalation).toMatchObject({
      title: "まとめた",
      question: { markdown: "両方" },
    });
    expect(() => editDraft(first.file, 1, "other", { title: "x" })).toThrow(
      /w の下書きです。直せるのは上げた本人だけです/u,
    );
    const shown = promoteDraft(edited.file, 1, 20).file;
    expect(() => editDraft(shown, 1, "w", { title: "x" })).toThrow(
      /下書きではないので直せません/u,
    );
  });

  it("is never answered: not shown yet", () => {
    const first = raiseEscalation(fileWith(1), ask(1), 10, { by: "w" });
    expect(() => answerInFile(first.file, 1, "はい", 30, heads)).toThrow(
      /はまだ下書きで、マスターには出ていません/u,
    );
  });
});

describe("DevHub's raise beside the task's escalations (no tracking task for a taken slot)", () => {
  const devhub = (marks: string, kind = "permission") => ({
    taskId: 1,
    condition: { subject: "task 1", kind, marks },
    title: `DevHub ${marks}`,
    markdown: "確認を待っている",
  });

  it("is raised on the task it is given, beside whatever is shown or screened there; nothing while one stands for its condition; a task not open is a DevHub bug, thrown", () => {
    const free = raiseByDevhub(fileWith(1), devhub("agent=a1"), 1, 20);
    expect(free.raised.kind).toBe("raised");
    expect(free.raised.escalation).toMatchObject({
      id: 1,
      taskId: 1,
      kind: "question",
      origin: "devhub",
      condition: { subject: "task 1", kind: "permission", marks: "agent=a1" },
    });
    expect(free.raised.escalation.question.options).toBeUndefined();
    expect(
      raiseByDevhub(free.file, devhub("agent=a1"), 1, 21).raised.kind,
    ).toBe("stands");
    for (const shown of [
      raise(fileWith(1), leaderAsk(1)).file,
      raise(fileWith(1), ask(1)).file,
    ]) {
      const beside = raiseByDevhub(shown, devhub("agent=a1"), 1, 20);
      expect(beside.raised.kind).toBe("raised");
      expect(beside.raised.escalation.taskId).toBe(1);
      expect(beside.file.escalations.filter(isPending)).toHaveLength(2);
    }
    expect(() => raiseByDevhub(fileWith(1), devhub("x"), 2, 20)).toThrow(
      /DevHub bug: .*not open/u,
    );
  });

  it("a withdrawal takes only the one withdrawn: DevHub's beside it stands", () => {
    const shown = raise(fileWith(1), leaderAsk(1));
    const beside = raiseByDevhub(shown.file, devhub("agent=a1"), 1, 20).file;
    const kept = withdrawInFile(beside, 1, "取り下げ", 30);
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
      ask(1, {
        links: [PULL],
        agentId: "w",
        step: "publish",
      }),
    );
    expect(() => reraiseRequest(first.file, 1)).toThrow(/screening/u);
    const withdrawn = withdrawInFile(
      first.file,
      1,
      "メンバーが動き出したので取り下げ",
      20,
    ).file;
    const other = raise(withdrawn, leaderAsk(1));
    const again = reraiseRequest(other.file, 1);
    expect(again).toMatchObject({
      taskId: 1,
      kind: "approval",
      step: "publish",
      title: first.escalation.title,
      markdown: first.escalation.question.markdown,
      links: [PULL],
      agentId: "w",
    });
    const answered = answerInFile(other.file, 2, "済ませた", 30, heads).file;
    expect(() => reraiseRequest(answered, 2)).toThrow(
      /答えが出ています。続きの問いは escalation new で新しいエスカレーションとして上げてください/u,
    );
  });

  it("names the command that changes its words now: never one the other refuses (#346)", () => {
    const first = raise(fileWith(1), ask(1, { agentId: "w" }));
    // In screening: not amended in place, raised again once withdrawn.
    expect(() => editDraft(first.file, 1, "w", { title: "x" })).toThrow(
      /screening: 審査中[^]*escalation new/u,
    );
    // Another's (the leader in its screening turn): never rewritten, sent
    // back to its raiser to fix and raise anew (#368).
    expect(() => editDraft(first.file, 1, "leader-1", { title: "x" })).toThrow(
      /ほかの者 \(w\) が上げたもの[^]*リーダーはマスターの代理で、メンバーのエスカレーションの文面を直しません[^]*escalation screen 1 answer --text[^]*escalation new/u,
    );
    // Withdrawn: reraise as it was, or a new one for changed words; never edit.
    const back = withdrawInFile(
      first.file,
      1,
      "スクリーナーが差し戻し: 題に番号だけ",
      20,
    ).file;
    expect(() => editDraft(back, 1, "w", { title: "x" })).toThrow(
      /取り下げられています \(withdrawn: スクリーナーが差し戻し: 題に番号だけ\)[^]*escalation reraise 1 で上げ直せます[^]*escalation new で新しいエスカレーションとして[^]*前の文面に書き足すのではなく/u,
    );
    expect(reraiseRequest(back, 1)).toMatchObject({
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
    expect(() => reraiseRequest(returned, 1)).toThrow(
      /スクリーナーが差し戻したものなので、同じ文面のままでは上げ直せません \(題に番号だけ\)[^]*escalation new/u,
    );
    // And edit says the same: never naming a reraise it would refuse.
    expect(() => editDraft(returned, 1, "w", { title: "x" })).toThrow(
      /スクリーナーが差し戻したものなので、同じ文面のままでは上げ直せません/u,
    );
    // A draft: edit, not reraise.
    const draft = raiseEscalation(fileWith(1), ask(1), 10, { by: "w" });
    expect(() => reraiseRequest(draft.file, 1)).toThrow(
      /下書き \(draft\) です。上げ直すのではなく escalation edit 1/u,
    );
  });
});

describe("what raising a withdrawn one anew takes (reattachWords, statiolake/project-items#387)", () => {
  const AGENTS = [{ agentId: "w", name: "worker" }];

  it("names the leader's event again, says its buttons are by rule so no --option, and its contact", () => {
    const { escalation } = raise(
      fileWith(1),
      leaderAsk(1, {
        kind: "suppress_event",
        suppress: { event: "no_progress", subject: PULL },
        agentId: "w",
        screeningBy: "lead",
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
    const { escalation } = raise(fileWith(1), leaderAsk(1));
    expect(reattachWords(escalation, AGENTS)).toContain(
      "--agent が要ります (w (worker) のどれか)",
    );
    expect(reattachWords(escalation, [])).not.toContain("--agent");
  });

  it("names a member's own buttons and links again, its contact itself by default", () => {
    const { escalation } = raise(
      fileWith(1),
      ask(1, {
        kind: "question",
        step: undefined,
        options: ["A案", "B案"],
        links: [PULL],
        agentId: "w",
      }),
    );
    const words = reattachWords(escalation, AGENTS);
    expect(words).toContain(
      `付け直すもの: --option "A案" --option "B案" --link ${PULL}。`,
    );
    expect(words).not.toContain("--agent");
  });

  it("is empty for what escalation new does not raise", () => {
    const { escalation } = raise(fileWith(1), leaderAsk(1));
    expect(reattachWords({ ...escalation, kind: "done" }, AGENTS)).toBe("");
    expect(reattachWords({ ...escalation, origin: "devhub" }, AGENTS)).toBe("");
  });
});

describe("raised again, it is the same question, complete on its own (#204)", () => {
  const REC = {
    text: "公開する",
    option: "公開する",
    reversible: true,
    undo: "非公開に戻す",
  };
  const withdrawnOne = () => {
    const first = raise(
      fileWith(1),
      ask(1, {
        kind: "question",
        step: undefined,
        options: ["公開する", "待つ"],
        recommendation: REC,
        links: [PULL],
        agentId: "w",
      }),
    );
    return withdrawInFile(first.file, 1, "取り下げ", 20).file;
  };
  const BODY = "## 実行結果\n```\nok\n```\nレビューを公開してよいか";

  it("carries every field it was raised with, its words among them: buttons, recommendation, links, contact (changed words are a new escalation)", () => {
    expect(reraiseRequest(withdrawnOne(), 1)).toMatchObject({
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
      ask(1, { kind: "question", step: undefined }),
      10,
      { by: "w" },
    );
    const edited = editDraft(first.file, 1, "w", { title: "新しい題" });
    expect(edited.escalation.title).toBe("新しい題");
    expect(edited.escalation.question.markdown).toBe(
      amendedWords(first.escalation, { title: "新しい題" }).markdown,
    );
    expect(edited.escalation.question.markdown).toContain(BODY);
  });
});

describe("answering: the premise, checked again; idempotent", () => {
  it("takes すすめてよい on a proceed whose premise holds", () => {
    const shown = approvalShown(fileWith(1));
    const result = answerInFile(
      shown,
      1,
      "すすめてよい",
      30,
      heads,
      "すすめてよい",
    );
    expect(result.outcome).toEqual({ kind: "accepted" });
    expect(isOpen(result.escalation)).toBe(false);
  });

  it("records nothing on a premise that moved: the task changed, or the head moved or cannot be read", () => {
    const shown = approvalShown(fileWith(1));
    const edited = {
      ...shown,
      tasks: shown.tasks.map((one) => editTask(one, { title: "別の話" }, 25)),
    };
    expect(
      answerInFile(edited, 1, "すすめてよい", 30, heads).outcome,
    ).toMatchObject({ kind: "stale" });
    expect(
      answerInFile(shown, 1, "すすめてよい", 30, (name) =>
        name === PULL ? SHA_B : undefined,
      ).outcome,
    ).toMatchObject({ kind: "stale" });
    expect(
      premiseProblems(shown, shown.escalations[0]!, () => undefined),
    ).toEqual([`PR ${PULL} の head の先頭を読めない`]);
    // Words are recorded for the leader, with how the premise moved.
    expect(
      answerInFile(edited, 1, "ここを直して", 30, heads).outcome,
    ).toMatchObject({
      kind: "answered",
      moved: [expect.stringMatching(/%1/u)],
    });
  });

  it("takes 完了 on a done; anything else is words for the leader", () => {
    const done = raise(fileWith(1), {
      taskId: 1,
      title: "完了の報告",
      markdown: "終わった",
      kind: "done",
      origin: "member",
      options: ["完了", "直してほしい"],
    });
    expect(
      answerInFile(done.file, 1, "完了", 30, heads, "完了").outcome,
    ).toEqual({
      kind: "accepted",
    });
    expect(
      answerInFile(done.file, 1, "直してほしい", 30, heads, "直してほしい")
        .outcome,
    ).toEqual({ kind: "answered" });
  });

  it("lets the leader's screening turn answer one waiting for it; one closed changes nothing", () => {
    const held = raise(fileWith(1), ask(1)).file;
    const answered = answerInFile(held, 1, "A で進めて", 30, heads);
    expect(answered.outcome).toEqual({ kind: "answered" });
    expect(escalationState(answered.escalation)).toBe("answered");
    expect(
      answerInFile(answered.file, 1, "もう一度", 31, heads).outcome,
    ).toMatchObject({ kind: "unchanged" });
  });
});

describe("what was stored before the kinds, migrated once (version 5 to 6)", () => {
  const base = {
    id: 1,
    taskId: 1,
    title: "q",
    question: { markdown: "b", at: 1, options: ["承認", "直してほしい"] },
    links: [],
    createdAt: 1,
  };
  /** `stored` as version 6 has it: converted once, then read. */
  const escalationFrom = (stored: Record<string, unknown>, _where: string) =>
    migrateTasksV5(
      JSON.parse(
        JSON.stringify({ ...fileWith(1), version: 5, escalations: [stored] }),
      ) as Record<string, unknown>,
      0,
    ).file.escalations[0]!;

  it("reads nothing from before the kinds at version 6: refused, never guessed", () => {
    for (const stored of [
      { ...base, origin: "member", class: "approval" },
      { ...base, review: true },
      { ...base, title: "DevHub への要望: x" },
    ])
      expect(() =>
        tasksFromJson({
          ...JSON.parse(JSON.stringify(fileWith(1))),
          escalations: [stored],
        }),
      ).toThrow(/origin|kind/u);
  });

  it("reads an approval as a proceed (a stepless one: a question now, its buttons kept), its 承認 (and older 完了) as すすめてよい", () => {
    const one = escalationFrom(
      {
        ...base,
        origin: "member",
        class: "approval",
        screened: { at: 2, by: "s", reason: "r" },
      },
      "e",
    )!;
    expect(one.kind).toBe("question");
    expect(one.question.options).toEqual(["すすめてよい", "直してほしい"]);
    expect(escalationState(one)).toBe("open");
    const older = escalationFrom(
      {
        ...base,
        review: true,
        question: { markdown: "b", at: 1, options: ["完了", "直してほしい"] },
      },
      "e",
    )!;
    expect(older.kind).toBe("question");
    expect(older.question.options![0]).toBe("すすめてよい");
  });

  it("reads a secret as blocked_by_mechanism (a question now), a DevHub request as a trouble of the leader's (version 9)", () => {
    expect(
      escalationFrom({ ...base, origin: "member", class: "secret" }, "e")!.kind,
    ).toBe("question");
    for (const stored of [
      { ...base, origin: "leader", class: "devhub_request" },
      { ...base, title: "DevHub への要望: x" },
    ]) {
      const file = migrateTasksV5(
        JSON.parse(
          JSON.stringify({ ...fileWith(1), version: 5, escalations: [stored] }),
        ) as Record<string, unknown>,
        0,
      ).file;
      expect(file.escalations, JSON.stringify(stored)).toEqual([]);
      expect(file.troubles, JSON.stringify(stored)).toEqual([
        expect.objectContaining({
          id: 1,
          taskId: 1,
          blocking: true,
          origin: "agent",
          title: stored.title,
        }),
      ]);
    }
  });

  it("withdraws a question, a report still with the screener and one sent back, to be raised again with a kind", () => {
    for (const stored of [
      {
        ...base,
        origin: "member",
        class: "question",
        screened: { at: 2, by: "s", reason: "r" },
      },
      { ...base, origin: "member", screening: { by: "w" } },
      {
        ...base,
        origin: "member",
        returned: { at: 2, by: "s", reason: "r", member: "w" },
      },
    ]) {
      const one = escalationFrom(stored, "e")!;
      expect(escalationState(one)).toBe("withdrawn");
      expect(one.withdrawn?.note).toBe(KINDS_CHANGED_NOTE);
    }
  });

  it("drops a rule kind once held for the leader (a notice now); keeps an unknown one as a DevHub bug, on the board as a row (migrateTasksV3)", () => {
    const migrated = migrateTasksV3({
      version: 3,
      tasks: [],
      escalations: [
        { ...base, id: 1, origin: "devhub", kind: "stalled" },
        { ...base, id: 2, byDevhub: true, rule: "gate_overdue %1" },
        { ...base, id: 3, byDevhub: true, rule: "mystery thing" },
        { ...base, id: 4, origin: "devhub", kind: "mystery" },
        // Version 3 read a member's or the leader's of a kind no report
        // is as DevHub's: so does the migration, never refusing the file.
        { ...base, id: 5, origin: "leader", kind: "stalled" },
        { ...base, id: 6, origin: "member", kind: "mystery" },
      ],
    });
    expect(migrated["escalations"]).toEqual([]);
    expect(migrated["standings"]).toEqual([
      expect.objectContaining({
        subject: "task 1",
        kind: "devhub_bug",
        marks: "unknown-rule mystery thing",
        board: 3,
      }),
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "unknown-rule mystery",
        board: 4,
      }),
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "unknown-rule mystery",
        board: 6,
      }),
    ]);
    // Read as an escalation (a file of version 7), DevHub's own is one of
    // a kind it knows: a rule kind is none, never guessed.
    expect(() =>
      readEscalation({ ...base, origin: "devhub", kind: "stalled" }, "e"),
    ).toThrow(/kind "stalled" is not one/u);
    expect(() =>
      readEscalation({ ...base, origin: "member", kind: "mystery" }, "e"),
    ).toThrow(/kind "mystery" is not one/u);
  });

  it("keeps the file whole: what DevHub raised of its own leaves the escalations once, the rest reads", () => {
    const file = {
      ...fileWith(1),
      version: 3,
      nextEscalation: 3,
      escalations: [
        { ...base, origin: "devhub", kind: "stalled" },
        { ...base, id: 2, origin: "member", class: "approval" },
      ],
    };
    const read = migrateTasksV5(
      migrateTasksV4(
        migrateTasksV3(
          JSON.parse(JSON.stringify(file)) as Record<string, unknown>,
        ),
        0,
      ),
      0,
    ).file;
    // A stepless proceed then, read as what it is now: a question.
    expect(read.escalations.map((one) => [one.id, one.kind])).toEqual([
      [2, "question"],
    ]);
  });
});

describe("the two slots: what a raise does beside what the task holds", () => {
  const ROLES: readonly [EscalationKind, EscalationOrigin][] = [
    ["approval", "member"],
    ["question", "member"],
    ["done", "member"],
    ["approval", "leader"],
    ["question", "leader"],
    ["done", "leader"],
  ];
  const request = (
    kind: EscalationKind,
    origin: EscalationOrigin,
    n: number,
  ): NewEscalation => ({
    taskId: 1,
    title: `x${String(n)}`,
    markdown: "body",
    kind,
    ...(kind === "approval" ? { step: "publish" } : {}),
    origin,
    ...(origin === "member" && kind !== "done" ? { screeningBy: "m" } : {}),
  });
  type Slot = "none" | "draft" | "screening" | "open";
  const SLOTS: readonly Slot[] = ["none", "draft", "screening", "open"];
  /** The task holding `slot`, from one raise of `kind`/`origin`. */
  const holding = (
    slot: Slot,
    kind: EscalationKind,
    origin: EscalationOrigin,
  ): TasksFile | undefined => {
    if (slot === "none") return fileWith(1);
    const drafted = raiseEscalation(fileWith(1), request(kind, origin, 1), 1);
    if (slot === "draft") return drafted.file;
    const shown = promoteDraft(drafted.file, 1, 2);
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
              taskId: 1,
              condition: {
                subject: "task 1",
                kind: "permission",
                marks: "x",
              },
              title: "DevHub",
              markdown: "確認を待っている",
            },
            1,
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
    ]);
  });
});
