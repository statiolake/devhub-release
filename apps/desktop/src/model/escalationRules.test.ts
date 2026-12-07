import { describe, expect, it } from "vitest";
import {
  escalationFrom as readEscalation,
  escalationState,
  isOpen,
  isPending,
  PROCEED_OPTIONS,
  kindOptions,
  KIND_CARDS,
  type Escalation,
  type EscalationKind,
  type EscalationOrigin,
  type NewEscalation,
} from "./escalations.js";
import {
  answerInFile,
  editDraft,
  moveInFile,
  premiseProblems,
  promoteDraft,
  raiseByDevhub,
  raiseEscalation,
  releaseScreened,
  reraiseRequest,
  slotFree,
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

/** The leader's DevHub bug, on the board. */
function leaderBug(
  taskId: number,
  patch: Partial<NewEscalation> = {},
): NewEscalation {
  return {
    taskId,
    title: `DevHub の不具合 on ${String(taskId)}`,
    markdown: "壊れた",
    kind: "devhub_bug",
    origin: "leader",
    options: ["リトライ"],
    recommendation: { text: "リトライ", option: "リトライ", reversible: true },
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
  it("makes the task's draft first: not shown, its raiser named", () => {
    const drafted = raiseEscalation(fileWith(1), ask(1), 10, { by: "w" });
    expect(escalationState(drafted.escalation)).toBe("draft");
    expect(drafted.escalation.draft).toEqual({ by: "w" });
  });

  it("shows it once promoted: a member's held for the leader's screening, the leader's on the board, its hour from then", () => {
    const member = raise(fileWith(1), ask(1), 10).escalation;
    expect(escalationState(member)).toBe("screening");
    expect(member).toMatchObject({ kind: "proceed", origin: "member" });
    const drafted = raiseEscalation(fileWith(1), leaderBug(1), 10);
    const bug = promoteDraft(drafted.file, 1, 70).escalation;
    expect(escalationState(bug)).toBe("open");
    expect(bug).toMatchObject({ kind: "devhub_bug", origin: "leader" });
    expect(bug.createdAt).toBe(70);
    expect(bug.question.at).toBe(70);
    expect(() => promoteDraft(drafted.file, 2, 70)).toThrow(/not a draft/u);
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

describe("one draft per task", () => {
  it("refuses a second raise while the task has a draft, naming it and how to amend it", () => {
    const first = raiseEscalation(
      fileWith(2),
      ask(1, { title: "最初の問い" }),
      10,
      { by: "w" },
    );
    expect(() => raiseEscalation(first.file, ask(1), 11, { by: "w" })).toThrow(
      /%1 already has a draft escalation, !1 \(proceed「最初の問い」\).*escalation edit 1/u,
    );
    // Another task: fine.
    expect(raiseEscalation(first.file, ask(2), 11).escalation.id).toBe(2);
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
      /w's draft: only its raiser amends it/u,
    );
    const shown = promoteDraft(edited.file, 1, 20).file;
    expect(() => editDraft(shown, 1, "w", { title: "x" })).toThrow(
      /not a draft/u,
    );
  });

  it("is never answered: not shown yet", () => {
    const first = raiseEscalation(fileWith(1), ask(1), 10, { by: "w" });
    expect(() => answerInFile(first.file, 1, "はい", 30, heads)).toThrow(
      /draft, not shown yet/u,
    );
  });
});

describe("DevHub's raise beside the task's slots (no addenda: the store puts it on a tracking task when the slot is taken)", () => {
  const devhub = (marks: string, kind = "devhub_bug") => ({
    taskId: 1,
    condition: { subject: "task 1", kind, marks },
    title: `DevHub ${marks}`,
    markdown: "壊れた",
  });

  it("is raised on the task it is given while its slot is free; one whose slot is taken (shown or screening) is a DevHub bug, thrown; nothing while one stands for its condition", () => {
    const free = raiseByDevhub(fileWith(1), devhub("cleanup"), 1, 20);
    expect(free.raised.kind).toBe("raised");
    expect(free.raised.escalation).toMatchObject({
      id: 1,
      taskId: 1,
      kind: "devhub_bug",
      origin: "devhub",
      condition: { subject: "task 1", kind: "devhub_bug", marks: "cleanup" },
      question: { options: ["リトライ"] },
    });
    expect(raiseByDevhub(free.file, devhub("cleanup"), 1, 21).raised.kind).toBe(
      "stands",
    );
    const shown = raise(
      fileWith(1),
      leaderBug(1, {
        kind: "blocked_by_mechanism",
        options: undefined,
        recommendation: undefined,
      }),
    );
    expect(slotFree(shown.file, 1)).toBe(false);
    expect(() => raiseByDevhub(shown.file, devhub("cleanup"), 1, 20)).toThrow(
      /DevHub bug: .*one escalation per task/u,
    );
    const screening = raise(fileWith(1), ask(1));
    expect(slotFree(screening.file, 1)).toBe(false);
    expect(slotFree(fileWith(1), 1)).toBe(true);
    // Not an open task: no slot.
    expect(slotFree(fileWith(1), 2)).toBe(false);
  });

  it("a withdrawal takes only the one withdrawn: DevHub's beside it (on another task) stands", () => {
    const shown = raise(
      fileWith(2),
      leaderBug(1, {
        kind: "blocked_by_mechanism",
        options: undefined,
        recommendation: undefined,
      }),
    );
    const beside = raiseByDevhub(shown.file, devhub("cleanup"), 2, 20).file;
    const kept = withdrawInFile(beside, 1, "取り下げ", 30);
    expect(kept.escalation.withdrawn).toEqual({ at: 30, note: "取り下げ" });
    expect(
      kept.file.escalations.filter(isPending).map((one) => one.id),
    ).toEqual([2]);
  });

  it("moves DevHub's pending one to another task whose slot is free, its number and condition kept; refuses an agent's or a closed one", () => {
    const bug = raiseByDevhub(fileWith(2), devhub("cleanup"), 1, 20);
    const moved = moveInFile(bug.file, bug.raised.escalation.id, 2);
    expect(moved.escalation).toMatchObject({
      id: bug.raised.escalation.id,
      taskId: 2,
      condition: { subject: "task 1" },
    });
    expect(() => moveInFile(moved.file, bug.raised.escalation.id, 2)).toThrow(
      /DevHub bug: .*one escalation per task/u,
    );
    const shown = raise(fileWith(2), leaderBug(1));
    expect(() => moveInFile(shown.file, 1, 2)).toThrow(
      /not DevHub's pending escalation/u,
    );
    const closed = withdrawInFile(bug.file, bug.raised.escalation.id, "x", 30);
    expect(() => moveInFile(closed.file, bug.raised.escalation.id, 2)).toThrow(
      /not DevHub's pending escalation/u,
    );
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
    const withdrawn = withdrawInFile(
      first.file,
      1,
      "メンバーが動き出したので取り下げ",
      20,
    ).file;
    const bug = raise(withdrawn, leaderBug(1));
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
    expect(read.escalations.map((one) => [one.id, one.kind])).toEqual([
      [2, "proceed"],
    ]);
  });
});

describe("the two slots: what a raise does beside what the task holds", () => {
  const ROLES: readonly [EscalationKind, EscalationOrigin][] = [
    ["proceed", "member"],
    ["blocked_by_mechanism", "member"],
    ["devhub_bug", "member"],
    ["done", "member"],
    ["proceed", "leader"],
    ["blocked_by_mechanism", "leader"],
    ["devhub_bug", "leader"],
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
  // task", "Raising one: a draft"): an agent's raise is the task's draft,
  // refused while one is there; DevHub's is shown at once: on the task
  // when nothing is shown or screened on it, else on a tracking task (the
  // store's: `TaskStore.raiseByDevhub`).
  const expected = (slot: Slot, raiser: "agent" | "devhub"): string => {
    if (raiser === "agent") return slot === "draft" ? "refused" : "draft";
    return slot === "screening" || slot === "open"
      ? "on a tracking task"
      : "raised on the task";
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
        const devhub = slotFree(file, 1)
          ? `${
              raiseByDevhub(
                file,
                {
                  taskId: 1,
                  condition: {
                    subject: "task 1",
                    kind: "devhub_bug",
                    marks: "x",
                  },
                  title: "DevHub",
                  markdown: "壊れた",
                },
                1,
                3,
              ).raised.kind
            } on the task`
          : "on a tracking task";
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

  it("gives each kind its hour and its special buttons, and nothing else", () => {
    const seen = (Object.keys(KIND_CARDS) as EscalationKind[]).map((kind) =>
      [
        kind,
        KIND_CARDS[kind].hour ? "hour" : "stands",
        KIND_CARDS[kind].specials?.map((one) => one.button).join("・") ?? "-",
        KIND_CARDS[kind].specials?.map((one) => one.effect).join("・") ?? "-",
        kindOptions(kind)?.join("・") ?? "-",
      ].join(" "),
    );
    expect(seen).toEqual([
      "proceed hour すすめてよい approve すすめてよい・直してほしい",
      "blocked_by_mechanism hour - - 済ませた・できない",
      "devhub_bug stands リトライ retry -",
      "done hour 完了 close 完了・直してほしい",
      "observed hour - - -",
      "usage_limit stands 上限回復まで待つ・閉じて開き直す wait_reset・reopen 上限回復まで待つ・閉じて開き直す",
      "suppress_event stands 通知を止めてよい suppress 通知を止めてよい・通知を続ける",
      "browser_handover stands できない decline_browser できない",
    ]);
  });
});
