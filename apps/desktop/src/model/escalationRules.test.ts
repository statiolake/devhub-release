import { describe, expect, it } from "vitest";
import {
  escalationFrom,
  escalationState,
  isOpen,
  isPending,
  KINDS_CHANGED_NOTE,
  PROCEED_OPTIONS,
  type Escalation,
  type NewEscalation,
} from "./escalations.js";
import {
  BUG_OVERRIDES_NOTE,
  DONE_NOTE,
  PROMPT_NOTE,
  answerInFile,
  premiseProblems,
  raiseEscalation,
  releaseScreened,
  reraiseRequest,
  type BranchHeads,
} from "./escalationRules.js";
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
  return {
    taskId,
    title: `q on ${String(taskId)}`,
    markdown: "## 実行結果\n```\nok\n```\nレビューを公開してよいか",
    origin: "member",
    kind: "proceed",
    screeningBy: "w",
    ...patch,
  };
}

/** One of DevHub's own, on the board. */
function devhub(
  taskId: number,
  patch: Partial<NewEscalation> = {},
): NewEscalation {
  return {
    taskId,
    title: `DevHub の不具合 on ${String(taskId)}`,
    markdown: "壊れた",
    kind: "devhub_bug",
    origin: "devhub",
    subject: "x",
    options: ["リトライ"],
    recommendation: { text: "リトライ", option: "リトライ", reversible: true },
    ...patch,
  };
}

const heads: BranchHeads = (name) => ({ [PULL]: SHA_A })[name];

function raise(
  file: TasksFile,
  request: NewEscalation,
  now = 10,
): {
  file: TasksFile;
  escalation: Escalation;
  withdrawn: readonly Escalation[];
} {
  return raiseEscalation(file, request, now);
}

function release(file: TasksFile, id: number, branches = {}): TasksFile {
  return releaseScreened(
    file,
    id,
    "leader",
    "マスターにしか決められない",
    20,
    branches,
  ).file;
}

describe("raising one", () => {
  it("holds a member's for the leader's screening, with its kind; DevHub's goes to the board", () => {
    const member = raise(fileWith(1), ask(1)).escalation;
    expect(escalationState(member)).toBe("screening");
    expect(member).toMatchObject({ kind: "proceed", origin: "member" });
    const bug = raise(fileWith(1), devhub(1)).escalation;
    expect(escalationState(bug)).toBe("open");
    expect(bug).toMatchObject({ kind: "devhub_bug", origin: "devhub" });
  });

  it("releases it as written, with its kind's buttons; only a proceed takes a premise", () => {
    const raised = raise(fileWith(1), ask(1));
    const shown = release(raised.file, 1, { [PULL]: SHA_A });
    const one = shown.escalations[0]!;
    expect(escalationState(one)).toBe("open");
    expect(one.kind).toBe("proceed");
    expect(one.question.markdown).toBe(ask(1).markdown);
    expect(one.question.options).toEqual(PROCEED_OPTIONS);
    expect(one.premise).toMatchObject({ branches: { [PULL]: SHA_A } });
    const blocked = release(
      raise(fileWith(1), ask(1, { kind: "blocked_by_mechanism" })).file,
      1,
    ).escalations[0]!;
    expect(blocked.question.options).toEqual(["済ませた", "できない"]);
    expect(blocked).not.toHaveProperty("premise");
  });
});

describe("one escalation per task", () => {
  it("refuses a member's second while one is pending, naming it and saying to combine", () => {
    const first = raise(fileWith(2), ask(1, { title: "最初の問い" }));
    expect(() => raise(first.file, ask(1))).toThrow(
      /%1 already has a pending escalation: !1「最初の問い」.*combine them.*--replaces 1/u,
    );
    // Another task: fine.
    expect(raise(first.file, ask(2)).escalation.id).toBe(2);
  });

  it("--replaces withdraws the one merged into it and raises the new one, in one write", () => {
    const first = raise(fileWith(1), ask(1));
    const second = raiseEscalation(
      first.file,
      ask(1, { title: "まとめた" }),
      20,
      {
        replaces: 1,
      },
    );
    expect(escalationState(second.file.escalations[0]!)).toBe("withdrawn");
    expect(second.escalation.title).toBe("まとめた");
    expect(second.withdrawn.map((one) => one.id)).toEqual([1]);
  });

  it("a DevHub bug overrides: it withdraws what else is pending, and refuses a member's raise while it is", () => {
    const first = raise(fileWith(1), ask(1));
    const bug = raise(first.file, devhub(1));
    expect(bug.withdrawn.map((one) => one.id)).toEqual([1]);
    expect(bug.file.escalations[0]!.withdrawn?.note).toBe(BUG_OVERRIDES_NOTE);
    expect(() => raise(bug.file, ask(1))).toThrow(
      /DevHub bug pending: !2.*overrides/u,
    );
    expect(() =>
      raise(bug.file, { ...ask(1), kind: "done", screeningBy: undefined }),
    ).toThrow(/overrides/u);
  });

  it("a CLI's prompt stands beside a DevHub bug, and withdraws a member's pending one", () => {
    const first = raise(fileWith(1), ask(1));
    const prompt = raise(first.file, {
      taskId: 1,
      title: "権限の確認",
      markdown: "Bash",
      kind: "permission",
      origin: "devhub",
      prompt: { agentId: "w", requestId: "r1" },
    });
    expect(prompt.file.escalations[0]!.withdrawn?.note).toBe(PROMPT_NOTE);
    const bug = raise(prompt.file, devhub(1));
    expect(bug.withdrawn).toEqual([]);
    expect(isPending(bug.file.escalations[1]!)).toBe(true);
  });

  it("task done's done withdraws the task's pending one", () => {
    const first = raise(fileWith(1), ask(1));
    const done = raise(first.file, {
      taskId: 1,
      title: "完了の報告",
      markdown: "終わった",
      kind: "done",
      origin: "member",
    });
    expect(done.file.escalations[0]!.withdrawn?.note).toBe(DONE_NOTE);
    expect(escalationState(done.escalation)).toBe("open");
  });
});

describe("raising one again (escalation reraise)", () => {
  it("raises a withdrawn one with its kind, title, body, links and contact; refuses an answered or pending one", () => {
    const first = raise(
      fileWith(1),
      ask(1, {
        links: [PULL],
        agentId: "w",
        step: "publish",
      }),
    );
    expect(() => reraiseRequest(first.file, 1, {})).toThrow(/screening/u);
    const bug = raise(first.file, devhub(1));
    const again = reraiseRequest(bug.file, 1, { markdown: "変わったこと" });
    expect(again).toMatchObject({
      taskId: 1,
      kind: "proceed",
      step: "publish",
      title: "q on 1",
      markdown: "変わったこと",
      links: [PULL],
      agentId: "w",
    });
    const answered = answerInFile(bug.file, 2, "リトライ", 30, heads).file;
    expect(() => reraiseRequest(answered, 2, {})).toThrow(
      /answered: a follow-up is a new escalation/u,
    );
  });
});

describe("answering: the premise, checked again; idempotent", () => {
  it("takes すすめてよい on a proceed whose premise holds", () => {
    const shown = release(raise(fileWith(1), ask(1)).file, 1, {
      [PULL]: SHA_A,
    });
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
    const shown = release(raise(fileWith(1), ask(1)).file, 1, {
      [PULL]: SHA_A,
    });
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

describe("on load: what was stored before the kinds, migrated once", () => {
  const base = {
    id: 1,
    taskId: 1,
    title: "q",
    question: { markdown: "b", at: 1, options: ["承認", "直してほしい"] },
    links: [],
    createdAt: 1,
  };

  it("reads an approval as a proceed, its 承認 (and older 完了) as すすめてよい", () => {
    const one = escalationFrom(
      {
        ...base,
        origin: "member",
        class: "approval",
        screened: { at: 2, by: "s", reason: "r" },
      },
      "e",
    )!;
    expect(one.kind).toBe("proceed");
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
    expect(older.kind).toBe("proceed");
    expect(older.question.options![0]).toBe("すすめてよい");
  });

  it("reads a secret as blocked_by_mechanism, a DevHub request as devhub_bug", () => {
    expect(
      escalationFrom({ ...base, origin: "member", class: "secret" }, "e")!.kind,
    ).toBe("blocked_by_mechanism");
    expect(
      escalationFrom(
        { ...base, origin: "leader", class: "devhub_request" },
        "e",
      )!,
    ).toMatchObject({ kind: "devhub_bug", origin: "leader" });
    expect(
      escalationFrom({ ...base, title: "DevHub への要望: x" }, "e")!,
    ).toMatchObject({ kind: "devhub_bug", origin: "leader" });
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

  it("drops a rule kind once held for the leader (a notice now); keeps an unknown one as a DevHub bug", () => {
    expect(
      escalationFrom({ ...base, origin: "devhub", kind: "stalled" }, "e"),
    ).toBeUndefined();
    expect(
      escalationFrom({ ...base, byDevhub: true, rule: "gate_overdue %1" }, "e"),
    ).toBeUndefined();
    expect(
      escalationFrom({ ...base, byDevhub: true, rule: "mystery thing" }, "e"),
    ).toMatchObject({
      kind: "devhub_bug",
      subject: "unknown-rule mystery thing",
    });
    expect(
      escalationFrom({ ...base, origin: "devhub", kind: "mystery" }, "e"),
    ).toMatchObject({ kind: "devhub_bug", subject: "unknown-rule mystery" });
  });

  it("keeps the file whole: tasksFromJson drops only what it does not keep", () => {
    const file = {
      ...fileWith(1),
      nextEscalation: 3,
      escalations: [
        { ...base, origin: "devhub", kind: "stalled" },
        { ...base, id: 2, origin: "member", class: "approval" },
      ],
    };
    const read = tasksFromJson(JSON.parse(JSON.stringify(file)));
    expect(read.escalations.map((one) => [one.id, one.kind])).toEqual([
      [2, "proceed"],
    ]);
  });
});
