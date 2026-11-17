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
  answerInFile,
  footprintOfEscalation,
  overlapWords,
  premiseProblems,
  raiseEscalation,
  type BranchHeads,
} from "./escalationRules.js";
import {
  EMPTY_TASKS,
  createTask,
  editTask,
  planOf,
  tasksFromJson,
  withEdges,
  type TasksFile,
} from "./tasks.js";
import { taskRef } from "./plan.js";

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
    expect(() => raise(first.file, ask(1))).toThrow(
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
    const second = raise(first.file, ask(1, { after: [1] }), 20);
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
    expect(shown.premise?.tasks).toEqual({ "1": 1 });
  });

  it("withdraws a dependent question when the one it rests on is withdrawn", () => {
    const first = raise(fileWith(1), ask(1));
    const second = raise(first.file, ask(1, { after: [1] }));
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
    const irreversible = ask(1, {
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
    expect(() => raise(alone.file, ask(1, { after: [1] }))).toThrow(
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
        ask(1, {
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
  return { tasks, edges, scopes, requests, edits, moved };
}

function build(one: Case): { file: TasksFile; raised: number } {
  let file = fileWith(one.tasks, one.scopes);
  file = withEdges(
    file,
    one.edges.map(([a, b]) => ({ from: taskRef(a), to: taskRef(b) })),
    1,
  );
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
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const one = generate(seed);
      const built = build(one);
      raised += built.raised;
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
