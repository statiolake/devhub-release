import { describe, expect, it } from "vitest";
import {
  EscalationError,
  escalationState,
  isOpen,
  isPending,
  type Escalation,
  type NewEscalation,
} from "./escalations.js";
import {
  activateWaiting,
  answerInFile,
  footprintOfEscalation,
  overlapWords,
  premiseProblems,
  raiseEscalation,
  refuseGatesOnAsked,
  withdrawMoved,
  type BranchHeads,
} from "./escalationRules.js";
import {
  EMPTY_TASKS,
  createTask,
  editTask,
  planOf,
  setDeadline,
  tasksFromJson,
  withEdges,
  withoutEdges,
  type TasksFile,
} from "./tasks.js";
import { gateRef, taskRef, type Gate, type NodeRef } from "./plan.js";

const H = 3_600_000;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function fileWith(
  count: number,
  scopes: Record<number, string[]> = {},
): TasksFile {
  const tasks = Array.from({ length: count }, (_, index) =>
    createTask(
      index + 1,
      {
        title: `task ${String(index + 1)}`,
        ...(scopes[index + 1] === undefined
          ? {}
          : { scope: scopes[index + 1] }),
      },
      0,
    ),
  );
  return { ...EMPTY_TASKS, nextTask: count + 1, tasks };
}

function ask(
  taskId: number,
  patch: Partial<NewEscalation> = {},
): NewEscalation {
  return {
    taskId,
    title: `q on ${String(taskId)}`,
    markdown: "## 決めてほしいこと\nどうするか",
    recommendation: { text: "推奨どおり", reversible: true },
    ...patch,
  };
}

const heads: BranchHeads = (name) => ({ main: SHA_A, feature: SHA_B })[name];

function raise(
  file: TasksFile,
  request: NewEscalation,
  now = 10,
): { file: TasksFile; escalation: Escalation } {
  return raiseEscalation(file, request, now);
}

describe("an escalation's recommendation and footprint", () => {
  it("records its footprint (task, about, scopes, branches) and its premise", () => {
    const base = fileWith(3, { 1: ["apps/desktop/src/model"] });
    const { escalation } = raise(
      base,
      ask(1, { about: [2], branches: [`main@${SHA_A}`], scopes: ["docs"] }),
    );
    expect(escalation.footprint).toEqual({
      tasks: [1, 2],
      scopes: ["apps/desktop/src/model", "docs"],
      branches: ["main"],
    });
    expect(escalation.premise).toEqual({
      tasks: { "1": 1, "2": 1 },
      branches: { main: SHA_A },
      at: 10,
    });
  });

  it("puts every task before a deadline's target in its footprint: the deadline rests on their work", () => {
    let base = fileWith(3);
    base = withEdges(
      base,
      [
        { from: "t1", to: "t2" },
        { from: "t2", to: "t3" },
      ],
      1,
    );
    const { escalation } = raise(
      base,
      ask(3, {
        recommendation: {
          text: "期限を延ばす",
          reversible: true,
          action: { kind: "deadline", task: 3, at: 100 * H },
        },
      }),
    );
    expect(escalation.footprint?.tasks).toEqual([1, 2, 3]);
  });
});

describe("independence of open escalations", () => {
  it("refuses one that overlaps an open one: alternatives are one escalation, a dependent one waits after", () => {
    const first = raise(fileWith(2), ask(1));
    expect(() => raise(first.file, ask(2, { about: [1] }))).toThrow(
      /overlaps open esc=1.*task=1.*make them one escalation.*--after esc=1/u,
    );
    // Overlap by scope, through the tasks' own scopes.
    const scoped = raise(
      fileWith(2, { 1: ["apps/x"], 2: ["apps/x/y.ts"] }),
      ask(1),
    );
    expect(() => raise(scoped.file, ask(2))).toThrow(/scope apps\/x\/y\.ts/u);
    // And by branch.
    const branched = raise(
      fileWith(2),
      ask(1, { branches: [`main@${SHA_A}`] }),
    );
    expect(() =>
      raise(branched.file, ask(2, { branches: [`main@${SHA_A}`] })),
    ).toThrow(/branch main/u);
    // Disjoint: fine.
    expect(() => raise(first.file, ask(2))).not.toThrow();
  });

  it("makes a dependent question wait, shown once the one it depends on is answered, its premise taken then", () => {
    const first = raise(fileWith(2), ask(1));
    const second = raise(first.file, ask(2, { about: [1], after: [1] }), 20);
    expect(escalationState(second.escalation)).toBe("waiting");
    expect(isOpen(second.escalation)).toBe(false);
    // A "yes" that reaches it early changes nothing.
    expect(answerInFile(second.file, 2, "はい", 30, heads).outcome).toEqual({
      kind: "unchanged",
      state: "waiting",
    });
    const answered = answerInFile(second.file, 1, "はい", 40, heads);
    const shown = answered.file.escalations.find((one) => one.id === 2)!;
    expect(escalationState(shown)).toBe("open");
    expect(shown.activatedAt).toBe(40);
    expect(shown.premise?.tasks).toEqual({ "1": 1, "2": 1 });
  });

  it("withdraws a dependent question when the one it rests on is withdrawn", () => {
    const first = raise(fileWith(2), ask(1));
    const second = raise(first.file, ask(2, { about: [1], after: [1] }));
    const moved = {
      ...second.file,
      tasks: second.file.tasks.map((one) => editTask(one, { title: "x" }, 30)),
    };
    const stale = answerInFile(moved, 1, "はい", 40, heads);
    expect(stale.outcome.kind).toBe("stale");
    const dependent = stale.file.escalations.find((one) => one.id === 2)!;
    expect(escalationState(dependent)).toBe("withdrawn");
  });

  it("lets an irreversible question overlap nothing, not even with --after", () => {
    const first = raise(fileWith(2), ask(1));
    const irreversible = ask(2, {
      about: [1],
      after: [1],
      recommendation: { text: "force-push する", reversible: false },
    });
    expect(() => raise(first.file, irreversible)).toThrow(
      /cannot be undone and it overlaps esc=1/u,
    );
    const alone = raise(
      fileWith(2),
      irreversible.recommendation === undefined
        ? ask(1)
        : { ...irreversible, after: [] },
    );
    expect(() => raise(alone.file, ask(1, { about: [2], after: [1] }))).toThrow(
      /esc=1 cannot be undone/u,
    );
  });

  it("refuses actions that cannot all be carried out: incompatible alternatives", () => {
    const base = fileWith(2);
    const first = raise(
      base,
      ask(1, {
        recommendation: {
          text: "2 を 1 の後に",
          reversible: true,
          action: { kind: "after", task: 2, after: "t1" },
        },
      }),
    );
    expect(() =>
      raise(
        first.file,
        ask(2, {
          after: [1],
          recommendation: {
            text: "1 を 2 の後に",
            reversible: true,
            action: { kind: "after", task: 1, after: "t2" },
          },
        }),
      ),
    ).toThrow(/cannot both be carried out .* incompatible alternatives/u);
  });
});

describe("one escalation per task", () => {
  it("refuses a second on a task with one pending, naming it and saying to combine", () => {
    const first = raise(fileWith(2), ask(1, { title: "最初の問い" }));
    expect(() => raise(first.file, ask(1))).toThrow(
      /task=1 already has an open escalation: esc=1「最初の問い」.*combine them.*--option.*joint decision.*--replaces 1/u,
    );
    // --after does not make a second one on it either.
    expect(() => raise(first.file, ask(1, { after: [1] }))).toThrow(
      /already has an open escalation: esc=1/u,
    );
    // A waiting or screening one counts.
    const screening = raise(fileWith(1), ask(1, { screeningBy: "w" }));
    expect(() => raise(screening.file, ask(1))).toThrow(/esc=1/u);
    // Another task, apart in footprint: fine, as before.
    expect(raise(first.file, ask(2)).escalation.id).toBe(2);
  });

  it("--replaces withdraws the one merged into it and raises the new one, in one write", () => {
    const first = raise(fileWith(1), ask(1));
    const merged = raiseEscalation(
      first.file,
      ask(1, { title: "まとめた問い", options: ["(a)", "(b)"] }),
      20,
      { replaces: 1 },
    );
    expect(merged.escalation.id).toBe(2);
    expect(isOpen(merged.escalation)).toBe(true);
    const old = merged.file.escalations.find((one) => one.id === 1)!;
    expect(escalationState(old)).toBe("withdrawn");
    expect(old.withdrawn?.note).toMatch(/merged into esc=2/u);
    expect(merged.withdrawn.map((one) => one.id)).toEqual([1]);
    // Refused: nothing written at all (esc=1 still open).
    expect(() =>
      raiseEscalation(first.file, ask(1, { title: "" }), 20, { replaces: 1 }),
    ).toThrow();
    expect(isOpen(first.file.escalations[0]!)).toBe(true);
    expect(() =>
      raiseEscalation(first.file, ask(1), 20, { replaces: 9 }),
    ).toThrow(/--replaces esc=9/u);
  });

  it("a direct conversation supersedes what is pending on its task, as stale", () => {
    let file = raise(fileWith(2), ask(1)).file;
    file = raise(file, ask(2)).file;
    const direct = raiseEscalation(
      file,
      ask(1, { byDevhub: true, rule: "direct-mode agent=a" }),
      20,
      { autoAfter: true, supersede: true },
    );
    expect(isOpen(direct.escalation)).toBe(true);
    expect(direct.withdrawn.map((one) => one.id)).toEqual([1]);
    const old = direct.file.escalations.find((one) => one.id === 1)!;
    expect(old.withdrawn?.note).toMatch(/superseded by esc=3/u);
    expect(old.withdrawn?.stale?.[0]).toMatch(/superseded by esc=3/u);
    // The other task's question stands.
    expect(isOpen(direct.file.escalations.find((one) => one.id === 2)!)).toBe(
      true,
    );
  });

  it("a DevHub bug supersedes what is pending on its task, but waits behind a direct conversation", () => {
    const first = raise(fileWith(1), ask(1));
    const bug = raiseEscalation(
      first.file,
      ask(1, { byDevhub: true, rule: "devhub-bug x task=1" }),
      20,
      { autoAfter: true, supersede: true },
    );
    expect(isOpen(bug.escalation)).toBe(true);
    expect(bug.withdrawn.map((one) => one.id)).toEqual([1]);
    const direct = raiseEscalation(
      fileWith(1),
      ask(1, { byDevhub: true, rule: "direct-mode agent=a" }),
      10,
      { autoAfter: true, supersede: true },
    );
    const behind = raiseEscalation(
      direct.file,
      ask(1, { byDevhub: true, rule: "devhub-bug x task=1" }),
      20,
      { autoAfter: true, supersede: true },
    );
    expect(behind.withdrawn).toEqual([]);
    expect(escalationState(behind.escalation)).toBe("waiting");
    expect(behind.escalation.after).toEqual([1]);
  });

  it("DevHub's other rule-based ones wait behind the one on their task", () => {
    const first = raise(fileWith(1), ask(1));
    const ladder = raiseEscalation(
      first.file,
      ask(1, { byDevhub: true, rule: "ladder task=1 ci_failing" }),
      20,
      { autoAfter: true },
    );
    expect(ladder.withdrawn).toEqual([]);
    expect(escalationState(ladder.escalation)).toBe("waiting");
    expect(isOpen(ladder.file.escalations[0]!)).toBe(true);
  });

  it("keeps a file that already holds several on a task, and refuses one more there", () => {
    const one = raise(fileWith(1), ask(1)).file;
    const second = createdOn(one, 1);
    const back = tasksFromJson(JSON.parse(JSON.stringify(second)));
    expect(back.escalations.filter(isPending).map((one) => one.id)).toEqual([
      1, 2,
    ]);
    expect(activateWaiting(back, 30).escalations).toEqual(back.escalations);
    expect(() => raise(back, ask(1))).toThrow(
      /already has an open escalation/u,
    );
  });
});

/** `file` with a second open escalation on `taskId`, as an old file has. */
function createdOn(file: TasksFile, taskId: number): TasksFile {
  const made = raise(fileWith(1), ask(taskId)).escalation;
  return {
    ...file,
    nextEscalation: file.nextEscalation + 1,
    escalations: [...file.escalations, { ...made, id: file.nextEscalation }],
  };
}

// --- asking takes the gates off the task ------------------------------------------

function gateOf(id: number, what: string, satisfied = false): Gate {
  return {
    id,
    conditions: [{ kind: "external", what }],
    by: { kind: "party", name: "human: Bob" },
    createdAt: 0,
    ...(satisfied ? { satisfied: { at: 1, how: "ok" } } : {}),
  };
}

/** Tasks 1..count, gates as given, and the edges `from>to` (`t1`, `g5`). */
function planned(
  count: number,
  gates: readonly Gate[],
  edges: readonly string[],
): TasksFile {
  const base = fileWith(count);
  return {
    ...base,
    gates,
    nextGate: Math.max(0, ...gates.map((one) => one.id)) + 1,
    edges: edges.map((one) => {
      const [from, to] = one.split(">") as [NodeRef, NodeRef];
      return { from, to };
    }),
  };
}

const edgeWords = (file: TasksFile) =>
  file.edges.map((edge) => `${edge.from}>${edge.to}`).sort();

describe("asking takes the gates off its task", () => {
  it("takes a gate that held only the task out of the plan, with its edges in, and records it", () => {
    const base = planned(2, [gateOf(5, "Bob の承認")], ["t1>g5", "g5>t2"]);
    const { file, escalation } = raise(base, ask(2));
    expect(file.gates).toEqual([]);
    expect(edgeWords(file)).toEqual([]);
    expect(escalation.gatesReleased).toEqual([
      {
        id: 5,
        words: "「Bob の承認」",
        until: `"external:'Bob の承認'"`,
        by: `"human: Bob"`,
        whole: true,
      },
    ]);
    // Only the task's plan moved (rev), not its substance (premiseRev).
    expect(file.tasks.map((one) => one.rev)).toEqual([1, 2]);
    expect(file.tasks.map((one) => one.premiseRev)).toEqual([1, 1]);
    expect(escalation.premise?.tasks).toEqual({ "2": 1 });
    expect(premiseProblems(file, escalation, heads)).toEqual([]);
    // It reads back.
    const back = tasksFromJson(JSON.parse(JSON.stringify(file)));
    expect(back.escalations[0]!.gatesReleased).toEqual(
      escalation.gatesReleased,
    );
  });

  it("keeps a gate that holds other work, with its other edges, taking only its edge to the task", () => {
    const base = planned(3, [gateOf(5, "Bob の承認")], ["g5>t2", "g5>t3"]);
    const { file, escalation } = raise(base, ask(2));
    expect(file.gates.map((one) => one.id)).toEqual([5]);
    expect(edgeWords(file)).toEqual(["g5>t3"]);
    expect(escalation.gatesReleased).toMatchObject([{ id: 5, whole: false }]);
    expect(planOf(file).taskState(3)).toBe("waiting");
  });

  it("keeps the task edges, the gates further back and the gates already met", () => {
    const base = planned(
      3,
      [gateOf(4, "前の"), gateOf(5, "済み", true)],
      ["t1>t3", "g4>t1", "g5>t3"],
    );
    const { file, escalation } = raise(base, ask(3));
    expect(edgeWords(file)).toEqual(["g4>t1", "g5>t3", "t1>t3"]);
    expect(escalation.gatesReleased).toBeUndefined();
    expect(file.tasks.map((one) => one.rev)).toEqual([1, 1, 1]);
  });

  it("takes nothing off for DevHub's deadline question, nor for one waiting until it is shown", () => {
    const base = planned(2, [gateOf(5, "Bob の承認")], ["g5>t2"]);
    const own = raise(base, ask(2, { byDevhub: true }));
    expect(edgeWords(own.file)).toEqual(["g5>t2"]);
    expect(own.escalation.gatesReleased).toBeUndefined();

    const first = raise(base, ask(2)).file;
    expect(edgeWords(first)).toEqual([]);
    const withGate: TasksFile = {
      ...first,
      gates: [gateOf(6, "Carol の承認")],
      nextGate: 7,
      edges: [{ from: gateRef(6), to: taskRef(2) }],
    };
    // DevHub's rule-based one on the same task waits behind it.
    const waiting = raiseEscalation(
      withGate,
      ask(2, { title: "次", byDevhub: true, rule: "ladder task=2 x" }),
      11,
      { autoAfter: true },
    );
    expect(escalationState(waiting.escalation)).toBe("waiting");
    expect(edgeWords(waiting.file)).toEqual(["g6>t2"]);
    // Shown once the first is answered: its gates go then, premise after.
    const answered = answerInFile(waiting.file, 1, "いいえ", 20, heads).file;
    const shown = answered.escalations.find((one) => one.id === 2)!;
    expect(isOpen(shown)).toBe(true);
    expect(edgeWords(answered)).toEqual([]);
    expect(shown.gatesReleased).toMatchObject([{ id: 6, whole: true }]);
    expect(premiseProblems(answered, shown, heads)).toEqual([]);
    expect(activateWaiting(answered, 30)).toEqual(answered);
    // Shown now, it refuses a new gate before its task too.
    const again: TasksFile = {
      ...answered,
      gates: [gateOf(7, "Dan")],
      nextGate: 8,
    };
    expect(() =>
      refuseGatesOnAsked(again, withEdges(again, [gateEdge(7, 2)], 31)),
    ).toThrow(/esc=2/u);
  });

  it("takes the gates off for DevHub's rule-based question, as for the orchestrator's", () => {
    const base = planned(2, [gateOf(5, "Bob の承認")], ["g5>t2"]);
    const rule = raise(
      base,
      ask(2, { byDevhub: true, rule: "ladder task=2 ci_failing" }),
    );
    expect(edgeWords(rule.file)).toEqual([]);
    expect(rule.escalation.gatesReleased).toMatchObject([{ id: 5 }]);
  });
});

const gateEdge = (gate: number, task: number) => ({
  from: gateRef(gate),
  to: taskRef(task),
});

function adding(file: TasksFile, gate: Gate, task: number): () => void {
  const withGate: TasksFile = {
    ...file,
    gates: [...file.gates, gate],
    nextGate: gate.id + 1,
  };
  return () =>
    refuseGatesOnAsked(
      withGate,
      withEdges(withGate, [gateEdge(gate.id, task)], 50),
    );
}

describe("no gate goes before a task while its question is shown", () => {
  const lane: Gate = {
    id: 9,
    conditions: [{ kind: "changed", item: "https://github.com/o/r/issues/1" }],
    by: { kind: "party", name: "upstream" },
    createdAt: 0,
  };

  it("refuses a gate (a changed: one too) before it while open, allows it after an answer or a withdrawal", () => {
    const asked = raise(fileWith(3), ask(2)).file;
    expect(adding(asked, gateOf(8, "Bob"), 2)).toThrow(
      /waits on the answer, not on a gate/u,
    );
    expect(adding(asked, lane, 2)).toThrow(/esc=1/u);
    // Other tasks are not affected.
    expect(adding(asked, gateOf(8, "Bob"), 3)).not.toThrow();
    const answered = answerInFile(asked, 1, "いいえ", 20, heads).file;
    expect(adding(answered, gateOf(8, "Bob"), 2)).not.toThrow();
    expect(adding(answered, lane, 2)).not.toThrow();
    const withdrawn = withdrawMoved(
      {
        ...asked,
        tasks: asked.tasks.map((one) =>
          one.id === 2 ? editTask(one, { title: "別の" }, 30) : one,
        ),
      },
      30,
      heads,
    ).file;
    expect(isOpen(withdrawn.escalations[0]!)).toBe(false);
    expect(adding(withdrawn, gateOf(8, "Bob"), 2)).not.toThrow();
  });

  it("refuses for a rule-based question, not for a deadline one or one still waiting", () => {
    const rule = raise(
      fileWith(2),
      ask(2, { byDevhub: true, rule: "direct agent=a" }),
    ).file;
    expect(adding(rule, gateOf(8, "Bob"), 2)).toThrow(/esc=1/u);
    const deadline = raise(fileWith(2), ask(2, { byDevhub: true })).file;
    expect(adding(deadline, gateOf(8, "Bob"), 2)).not.toThrow();
    const first = raise(fileWith(2), ask(1)).file;
    const waiting = raiseEscalation(
      first,
      ask(2, { title: "次", about: [1], after: [1] }),
      11,
    ).file;
    expect(escalationState(waiting.escalations[1]!)).toBe("waiting");
    expect(adding(waiting, gateOf(8, "Bob"), 2)).not.toThrow();
  });
});

describe('applying "yes": revalidated, idempotent', () => {
  it("carries out the recommendation's action when the premise holds", () => {
    const base = fileWith(2);
    const { file } = raise(
      base,
      ask(2, {
        recommendation: {
          text: "期限を延ばす",
          reversible: true,
          action: { kind: "deadline", task: 2, at: 50 * H },
        },
      }),
    );
    const yes = answerInFile(file, 1, "はい (推奨どおり)", 20, heads);
    expect(yes.outcome.kind).toBe("accepted");
    expect(yes.escalation.answer).toMatchObject({ accepted: true });
    const task = yes.file.tasks.find((one) => one.id === 2)!;
    expect(task.deadline).toMatchObject({ at: 50 * H, setAt: 20 });
    expect(task.rev).toBe(2);
    // The same "yes" again, or late: nothing changes.
    const again = answerInFile(yes.file, 1, "はい", 30, heads);
    expect(again.outcome.kind).toBe("unchanged");
    expect(again.file).toBe(yes.file);
  });

  it("does not carry out a yes whose premise moved: the task changed, or the branch moved or cannot be read", () => {
    const { file } = raise(
      fileWith(1),
      ask(1, {
        branches: [`main@${SHA_A}`],
        recommendation: {
          text: "期限を延ばす",
          reversible: true,
          action: { kind: "deadline", task: 1, at: 50 * H },
        },
      }),
    );
    const edited = {
      ...file,
      tasks: file.tasks.map((one) => editTask(one, { title: "別の話" }, 15)),
    };
    const stale = answerInFile(edited, 1, "yes", 20, heads);
    expect(stale.outcome).toEqual({
      kind: "stale",
      reasons: ["task=1 が変わった (rev 1 → 2)"],
    });
    expect(stale.file.tasks[0]!.deadline).toBeUndefined();
    expect(escalationState(stale.escalation)).toBe("withdrawn");
    expect(stale.escalation.withdrawn?.stale).toEqual([
      "task=1 が変わった (rev 1 → 2)",
    ]);
    const moved = answerInFile(file, 1, "yes", 20, () => SHA_B);
    expect(moved.outcome).toMatchObject({
      kind: "stale",
      reasons: ["branch main が動いた (aaaaaaa → bbbbbbb)"],
    });
    const unread = answerInFile(file, 1, "yes", 20, () => undefined);
    expect(unread.outcome).toMatchObject({
      kind: "stale",
      reasons: ["branch main の先頭を読めない"],
    });
  });

  it("takes words that are not yes as the person's answer, carrying nothing out", () => {
    const { file } = raise(
      fileWith(1),
      ask(1, {
        recommendation: {
          text: "期限を延ばす",
          reversible: true,
          action: { kind: "deadline", task: 1, at: 50 * H },
        },
      }),
    );
    const words = answerInFile(file, 1, "いや、範囲を減らして", 20, heads);
    expect(words.outcome.kind).toBe("answered");
    expect(words.file.tasks[0]!.deadline).toBeUndefined();
  });
});

// --- the property: "yes" to every open escalation, in any order ---------------------

/** A seeded generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const SCOPES = ["apps/a", "apps/a/x.ts", "apps/b", "docs", "docs/plan.md"];
const BRANCHES = ["main", "feature", "fix"];

interface Case {
  readonly tasks: number;
  readonly edges: readonly [number, number][];
  readonly scopes: Readonly<Record<number, string[]>>;
  readonly requests: readonly NewEscalation[];
  /** Tasks the orchestrator edits after asking: their premises move. */
  readonly edits: readonly number[];
  /** Branches that moved after asking. */
  readonly moved: readonly string[];
  /** Gates, each before the tasks listed (and after the task given). */
  readonly gates?: readonly { before: number[]; after?: number }[];
  /**
   * Plan bookkeeping after asking — a deadline, an estimate, an edge taken
   * out — on these tasks: it never moves a premise.
   */
  readonly bookkeeping?: readonly number[];
}

function generate(seed: number): Case {
  const next = random(seed);
  const pick = <T>(all: readonly T[]): T =>
    all[Math.floor(next() * all.length)]!;
  const tasks = 3 + Math.floor(next() * 6);
  const edges: [number, number][] = [];
  for (let a = 1; a <= tasks; a += 1)
    for (let b = a + 1; b <= tasks; b += 1)
      if (next() < 0.25) edges.push([a, b]);
  const scopes: Record<number, string[]> = {};
  for (let id = 1; id <= tasks; id += 1)
    if (next() < 0.4) scopes[id] = [pick(SCOPES)];
  const requests: NewEscalation[] = [];
  const count = 1 + Math.floor(next() * 7);
  for (let index = 0; index < count; index += 1) {
    const taskId = 1 + Math.floor(next() * tasks);
    const kind = next();
    const target = 1 + Math.floor(next() * tasks);
    const other = 1 + Math.floor(next() * tasks);
    requests.push({
      taskId,
      title: `q${String(index + 1)}`,
      markdown: "## 決めてほしいこと\nq",
      ...(next() < 0.3 ? { about: [other] } : {}),
      ...(next() < 0.3 ? { scopes: [pick(SCOPES)] } : {}),
      ...(next() < 0.3 ? { branches: [`${pick(BRANCHES)}@${SHA_A}`] } : {}),
      ...(next() < 0.25 && index > 0
        ? { after: [1 + Math.floor(next() * index)] }
        : {}),
      recommendation: {
        text: "r",
        reversible: next() < 0.85,
        ...(kind < 0.35
          ? {
              action: {
                kind: "deadline" as const,
                task: target,
                at: (200 + Math.floor(next() * 100)) * H,
              },
            }
          : kind < 0.6 && target !== other
            ? {
                action: {
                  kind: "after" as const,
                  task: target,
                  after: taskRef(other),
                },
              }
            : {}),
      },
    });
  }
  const edits = next() < 0.3 ? [1 + Math.floor(next() * tasks)] : [];
  const moved = next() < 0.3 ? [pick(BRANCHES)] : [];
  const gates: { before: number[]; after?: number }[] = [];
  const gateCount = Math.floor(next() * 3);
  for (let index = 0; index < gateCount; index += 1) {
    const first = 2 + Math.floor(next() * (tasks - 1));
    const before = [first];
    // Shared, sometimes: it holds a later task too.
    if (next() < 0.4 && first < tasks)
      before.push(first + 1 + Math.floor(next() * (tasks - first)));
    gates.push({
      before,
      ...(next() < 0.5 ? { after: 1 + Math.floor(next() * (first - 1)) } : {}),
    });
  }
  const bookkeeping =
    next() < 0.6
      ? [1 + Math.floor(next() * tasks), 1 + Math.floor(next() * tasks)]
      : [];
  return { tasks, edges, scopes, requests, edits, moved, gates, bookkeeping };
}

function build(one: Case): { file: TasksFile; raised: number } {
  let file = fileWith(one.tasks, one.scopes);
  file = withEdges(
    file,
    one.edges.map(([a, b]) => ({ from: taskRef(a), to: taskRef(b) })),
    1,
  );
  (one.gates ?? []).forEach((gate, index) => {
    const id = index + 1;
    file = withEdges(
      {
        ...file,
        nextGate: id + 1,
        gates: [...file.gates, gateOf(id, `g${String(id)}`)],
      },
      [
        ...gate.before.map((to) => ({ from: gateRef(id), to: taskRef(to) })),
        ...(gate.after === undefined
          ? []
          : [{ from: taskRef(gate.after), to: gateRef(id) }]),
      ],
      1,
    );
  });
  let raised = 0;
  for (const request of one.requests) {
    try {
      // Ids name requests by position: one refused leaves a gap.
      file = { ...file, nextEscalation: one.requests.indexOf(request) + 1 };
      file = raiseEscalation(file, request, 2).file;
      raised += 1;
    } catch (error) {
      if (!(error instanceof EscalationError)) throw error;
    }
  }
  // The plan's bookkeeping after asking: no premise moves.
  for (const [index, id] of (one.bookkeeping ?? []).entries()) {
    const at = 10 + index;
    file = {
      ...file,
      tasks: file.tasks.map((task) =>
        task.id !== id
          ? task
          : index % 2 === 0
            ? setDeadline(
                task,
                { at: (500 + index) * H, setAt: at, weight0: 1 },
                at,
              )
            : editTask(task, { estimate: "L" }, at),
      ),
    };
    const edge = file.edges.find((one) => one.to === taskRef(id));
    if (edge !== undefined) file = withoutEdges(file, [edge], at);
  }
  // The orchestrator moves on after asking: those premises are stale now.
  for (const id of one.edits)
    file = {
      ...file,
      tasks: file.tasks.map((task) =>
        task.id === id
          ? editTask(task, { title: `edited ${String(id)}` }, 3)
          : task,
      ),
    };
  return { file, raised };
}

/** The end state, without the times of when each answer happened to arrive. */
function endState(file: TasksFile): string {
  return JSON.stringify({
    escalations: file.escalations.map((one) => ({
      id: one.id,
      state: escalationState(one),
      accepted: one.answer?.accepted === true,
      stale: one.withdrawn?.stale ?? null,
    })),
    tasks: file.tasks.map((one) => ({
      id: one.id,
      rev: one.rev,
      deadline:
        one.deadline === undefined
          ? null
          : [one.deadline.at, one.deadline.weight0],
    })),
    edges: [...file.edges].map((edge) => `${edge.from}>${edge.to}`).sort(),
    gates: file.gates.map((one) => one.id),
  });
}

function acyclic(file: TasksFile): boolean {
  const plan = planOf(file);
  return file.edges.every((edge) => !plan.reaches(edge.to, edge.from));
}

/** One order of "yes": a failure, in words, or undefined. */
function runOrder(one: Case, seed: number): { failure?: string; end: string } {
  const next = random(seed);
  let { file } = build(one);
  const branch: BranchHeads = (name) =>
    one.moved.includes(name) ? SHA_B : SHA_A;
  let now = 10;
  for (let step = 0; step < 200; step += 1) {
    const open = file.escalations.filter(isOpen);
    // Open ones never share a footprint.
    for (let i = 0; i < open.length; i += 1)
      for (let j = i + 1; j < open.length; j += 1)
        if (
          overlapWords(
            footprintOfEscalation(open[i]!),
            footprintOfEscalation(open[j]!),
          ).length > 0
        )
          return {
            failure: `esc=${String(open[i]!.id)} and esc=${String(open[j]!.id)} are open together and overlap`,
            end: "",
          };
    if (open.length === 0) break;
    const chosen = open[Math.floor(next() * open.length)]!;
    const problems = premiseProblems(file, chosen, branch);
    now += 1;
    const result = answerInFile(file, chosen.id, "はい", now, branch);
    if (result.outcome.kind === "accepted" && problems.length > 0)
      return {
        failure: `esc=${String(chosen.id)} was carried out on a stale premise: ${problems.join("; ")}`,
        end: "",
      };
    if (result.outcome.kind === "stale" && problems.length === 0)
      return {
        failure: `esc=${String(chosen.id)} was withdrawn though its premise held: ${result.outcome.reasons.join("; ")}`,
        end: "",
      };
    file = result.file;
    // A duplicate delivery, and a reordered one to something not shown yet.
    if (next() < 0.5) {
      const again = answerInFile(file, chosen.id, "はい", now + 1, branch);
      if (again.file !== file)
        return {
          failure: `a duplicate yes to esc=${String(chosen.id)} changed the state`,
          end: "",
        };
    }
    const waiting = file.escalations.find(
      (candidate) => escalationState(candidate) === "waiting",
    );
    if (waiting !== undefined) {
      const early = answerInFile(file, waiting.id, "はい", now + 1, branch);
      if (early.file !== file)
        return {
          failure: `a yes to waiting esc=${String(waiting.id)} changed the state`,
          end: "",
        };
    }
    if (!acyclic(file)) return { failure: "the plan has a cycle", end: "" };
    try {
      tasksFromJson(JSON.parse(JSON.stringify(file)));
    } catch (error) {
      return {
        failure: `the file does not read back: ${String(error)}`,
        end: "",
      };
    }
  }
  // Bookkeeping alone moves no premise: nothing withdrawn as stale.
  if (one.edits.length === 0 && one.moved.length === 0) {
    const stale = file.escalations.find(
      (escalation) => escalation.withdrawn?.stale !== undefined,
    );
    if (stale !== undefined)
      return {
        failure: `esc=${String(stale.id)} was withdrawn by bookkeeping alone: ${stale.withdrawn!.stale!.join("; ")}`,
        end: "",
      };
  }
  const left = file.escalations.filter(isPending);
  if (left.length > 0)
    return {
      failure: `still pending after every yes: ${left.map((e) => `esc=${String(e.id)}`).join(", ")}`,
      end: "",
    };
  return { end: endState(file) };
}

const ORDERS = 6;

/** A case's failure: an order that breaks an invariant, or two that end apart. */
function failureOf(one: Case, seed: number): string | undefined {
  let first: string | undefined;
  for (let order = 0; order < ORDERS; order += 1) {
    const result = runOrder(one, seed * 31 + order);
    if (result.failure !== undefined) return result.failure;
    if (first === undefined) first = result.end;
    else if (result.end !== first)
      return `orders ended apart:\n${first}\n${result.end}`;
  }
  return undefined;
}

/** The smallest case that still fails: requests, edits, edges dropped one by one. */
function shrink(one: Case, fails: (candidate: Case) => boolean): Case {
  let current = one;
  let progress = true;
  while (progress) {
    progress = false;
    const candidates: Case[] = [
      ...current.requests.map((_, index) => ({
        ...current,
        requests: current.requests
          .filter((__, at) => at !== index)
          .map((request) => ({
            ...request,
            ...(request.after === undefined
              ? {}
              : {
                  after: request.after
                    .filter((id) => id !== index + 1)
                    .map((id) => (id > index + 1 ? id - 1 : id)),
                }),
          })),
      })),
      ...current.edges.map((_, index) => ({
        ...current,
        edges: current.edges.filter((__, at) => at !== index),
      })),
      ...(current.gates ?? []).map((_, index) => ({
        ...current,
        gates: (current.gates ?? []).filter((__, at) => at !== index),
      })),
      ...((current.bookkeeping ?? []).length > 0
        ? [{ ...current, bookkeeping: [] }]
        : []),
      ...(current.edits.length > 0 ? [{ ...current, edits: [] }] : []),
      ...(current.moved.length > 0 ? [{ ...current, moved: [] }] : []),
    ];
    for (const candidate of candidates)
      if (fails(candidate)) {
        current = candidate;
        progress = true;
        break;
      }
  }
  return current;
}

describe("the invariant: yes to every open escalation, in any order, breaks nothing", () => {
  it("holds over generated plans and escalations (seeded, shrunk on failure)", () => {
    const SEEDS = 300;
    let raised = 0;
    let refused = 0;
    let stale = 0;
    let released = 0;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const one = generate(seed);
      const built = build(one);
      raised += built.raised;
      released += built.file.escalations.filter(
        (escalation) => escalation.gatesReleased !== undefined,
      ).length;
      refused += one.requests.length - built.raised;
      stale += one.edits.length + one.moved.length;
      const failure = failureOf(one, seed);
      if (failure !== undefined) {
        const small = shrink(
          one,
          (candidate) => failureOf(candidate, seed) !== undefined,
        );
        throw new Error(
          `seed ${String(seed)}: ${failureOf(small, seed) ?? failure}\nshrunk case: ${JSON.stringify(small)}`,
        );
      }
    }
    // The generator exercises both sides: many raised, many refused.
    expect(raised).toBeGreaterThan(300);
    expect(refused).toBeGreaterThan(100);
    expect(stale).toBeGreaterThan(50);
    // And questions that take gates off their tasks.
    expect(released).toBeGreaterThan(50);
  });

  it("shrinks a failing case to what still fails", () => {
    const request = (action: boolean): NewEscalation =>
      ask(1, {
        recommendation: {
          text: "r",
          reversible: true,
          ...(action
            ? { action: { kind: "deadline" as const, task: 1, at: 9 * H } }
            : {}),
        },
      });
    const big: Case = {
      tasks: 3,
      edges: [
        [1, 2],
        [2, 3],
      ],
      scopes: {},
      requests: [request(false), request(true), request(false)],
      edits: [2],
      moved: ["main"],
    };
    const withAction = (candidate: Case) =>
      candidate.requests.some((one) => one.recommendation.action !== undefined);
    const small = shrink(big, withAction);
    expect(small).toEqual({
      tasks: 3,
      edges: [],
      scopes: {},
      requests: [request(true)],
      edits: [],
      moved: [],
    });
  });

  it("keeps every edge of the plan acyclic, with every after-action applied", () => {
    const one = generate(42);
    const { file } = build(one);
    expect(acyclic(file)).toBe(true);
  });
});
