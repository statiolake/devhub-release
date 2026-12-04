import { describe, expect, it } from "vitest";
import { loopStep, type LoopAction, type LoopTask } from "./loop.js";
import { taskStateOf, type TaskStateKind } from "./taskState.js";

/** A small seeded generator: the same seed, the same run. */
function rng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

const base: LoopTask = {
  id: 1,
  instruction: false,
  answer: false,
  events: false,
  screening: false,
  escalated: false,
  member: "live",
  memberWorking: false,
  leaderWorking: false,
  fingerprint: "f1",
};

const kinds = (actions: readonly LoopAction[]) =>
  actions.map((one) => ("via" in one ? `${one.kind}:${one.via}` : one.kind));

describe("loopStep", () => {
  it("does nothing for a task whose member the person talks with directly: every field held", () => {
    const direct = {
      ...base,
      direct: true,
      instruction: true,
      answer: true,
      events: true,
      screening: true,
      member: "live" as const,
    };
    expect(kinds(loopStep(direct))).toEqual([]);
    // Nor a nag, nor stalled, however long nothing moves.
    expect(
      kinds(
        loopStep({
          ...base,
          direct: true,
          nag: { count: 1, fingerprint: base.fingerprint },
        }),
      ),
    ).toEqual([]);
  });

  it("sends the instruction even while the member works", () => {
    expect(
      kinds(loopStep({ ...base, instruction: true, memberWorking: true })),
    ).toEqual(["instruct:send"]);
  });

  it("sends the person's words in off, and nothing else", () => {
    const off = { ...base, suppressed: { kind: "off" as const } };
    expect(
      kinds(loopStep({ ...off, instruction: true, events: true })),
    ).toEqual(["instruct:send"]);
    expect(kinds(loopStep({ ...off, answer: true }))).toEqual(["answer"]);
    expect(kinds(loopStep({ ...off, events: true }))).toEqual([]);
    expect(kinds(loopStep(off))).toEqual([]);
  });

  it("a gate stops only the nagging: words, answers, events and screening still go", () => {
    const gated = { ...base, suppressed: { kind: "plan" as const } };
    expect(
      kinds(loopStep({ ...gated, instruction: true, answer: true })),
    ).toEqual(["instruct:send", "answer"]);
    // Events go to its member, saying it is not its turn yet.
    expect(loopStep({ ...gated, events: true })).toEqual([
      { kind: "deliver", task: 1, via: "send", gated: true },
    ]);
    expect(kinds(loopStep({ ...gated, screening: true }))).toEqual(["screen"]);
    expect(kinds(loopStep({ ...gated, notices: true }))).toEqual(["notify"]);
    // No nag, and no member started for work that is not due.
    expect(kinds(loopStep(gated))).toEqual([]);
    expect(kinds(loopStep({ ...gated, member: "none", events: true }))).toEqual(
      [],
    );
    // A workflow state that holds it is a gate too.
    const parked = {
      ...base,
      suppressed: {
        kind: "cards" as const,
        cards: { kind: "held" as const, why: ["parked" as const] },
      },
    };
    expect(kinds(loopStep({ ...parked, events: true }))).toEqual([
      "deliver:send",
    ]);
    expect(kinds(loopStep(parked))).toEqual([]);
  });

  it("gives the person's answer to the leader, not the member", () => {
    expect(kinds(loopStep({ ...base, answer: true }))).toEqual(["answer"]);
    // Even while the member works: the leader may need to act on it.
    expect(
      kinds(loopStep({ ...base, answer: true, memberWorking: true })),
    ).toEqual(["answer"]);
    // Never two leader turns about a task.
    expect(
      kinds(loopStep({ ...base, answer: true, leaderWorking: true })),
    ).toEqual([]);
  });

  it("delivers events whether or not an escalation is open", () => {
    expect(loopStep({ ...base, events: true, escalated: true })).toEqual([
      { kind: "deliver", task: 1, via: "send", gated: false },
    ]);
    expect(
      kinds(
        loopStep({
          ...base,
          events: true,
          screening: true,
          member: "resumable",
        }),
      ),
    ).toEqual(["deliver:resume"]);
  });

  it("an escalation exempts only from nagging", () => {
    expect(kinds(loopStep({ ...base, escalated: true }))).toEqual([]);
    expect(kinds(loopStep({ ...base, screening: true }))).toEqual(["screen"]);
    expect(
      kinds(loopStep({ ...base, instruction: true, escalated: true })),
    ).toEqual(["instruct:send"]);
  });

  it("an escalation in screening is an escalation: never a nag nor stalled, whatever the nag says", () => {
    const armed = { count: 1, fingerprint: base.fingerprint };
    const held = { ...base, screening: true, escalated: true, nag: armed };
    expect(kinds(loopStep(held))).toEqual(["screen"]);
    // Its screening runs: nothing more.
    expect(kinds(loopStep({ ...held, leaderWorking: true }))).toEqual([]);
    // On the board: nothing.
    expect(kinds(loopStep({ ...base, escalated: true, nag: armed }))).toEqual(
      [],
    );
  });

  it("gives the notices to a leader turn, gated or not, never in off nor beside another leader turn", () => {
    expect(kinds(loopStep({ ...base, notices: true }))).toEqual(["notify"]);
    // Even while the member works: the leader may need to act.
    expect(
      kinds(loopStep({ ...base, notices: true, memberWorking: true })),
    ).toEqual(["notify"]);
    expect(
      kinds(loopStep({ ...base, notices: true, leaderWorking: true })),
    ).toEqual([]);
    expect(kinds(loopStep({ ...base, notices: true, answer: true }))).toEqual([
      "answer",
    ]);
    expect(
      kinds(loopStep({ ...base, notices: true, suppressed: { kind: "off" } })),
    ).toEqual([]);
  });

  it("starts nothing itself for a task with no member: that is the notice start_member's", () => {
    expect(kinds(loopStep({ ...base, member: "none" }))).toEqual([]);
    expect(kinds(loopStep({ ...base, member: "none", events: true }))).toEqual(
      [],
    );
    expect(
      kinds(loopStep({ ...base, member: "none", instruction: true })),
    ).toEqual([]);
  });

  it("nags once; with nothing changed, nags no more (the notice stalled is the leader's)", () => {
    expect(kinds(loopStep(base))).toEqual(["nag:send"]);
    expect(kinds(loopStep({ ...base, member: "resumable" }))).toEqual([
      "nag:resume",
    ]);
    expect(
      kinds(loopStep({ ...base, nag: { count: 1, fingerprint: "f1" } })),
    ).toEqual([]);
    // Something moved: a nag again.
    expect(
      kinds(loopStep({ ...base, nag: { count: 1, fingerprint: "f0" } })),
    ).toEqual(["nag:send"]);
  });
});

/**
 * A world of tasks the loop drives/**
 * A world of tasks the loop drives: its actions carried out at once (a
 * member's run or a leader turn starts; the field it acted on is cleared
 * when delivered), and between passes random things happen — turns end, a
 * leader starts a member or does not, events and instructions arrive.
 */
interface World {
  tasks: Map<number, LoopTask & { onBoard: boolean }>;
  /** Runs accepted, waiting for a slot (`run_background`). */
  waiting: Map<number, () => void>;
  limit: number;
}

function stateOf(
  task: LoopTask & { onBoard: boolean },
  world: World,
): TaskStateKind {
  return taskStateOf({
    done: false,
    member: task.memberWorking || world.waiting.has(task.id),
    leader: task.leaderWorking,
    answer: task.onBoard,
    suppressed: task.suppressed,
  }).kind;
}

function carryOut(world: World, action: LoopAction): void {
  const task = world.tasks.get(action.task)!;
  const set = (change: Partial<LoopTask & { onBoard: boolean }>) => {
    world.tasks.set(action.task, {
      ...world.tasks.get(action.task)!,
      ...change,
    });
  };
  const memberRun = (done: () => void) => {
    const running = [...world.tasks.values()].filter(
      (one) => one.memberWorking,
    ).length;
    if (running < world.limit) done();
    else world.waiting.set(action.task, done);
  };
  switch (action.kind) {
    case "instruct":
      if (task.memberWorking || action.via === "send") {
        set({ instruction: false, memberWorking: true, member: "live" });
        return;
      }
      memberRun(() => {
        set({ instruction: false, memberWorking: true, member: "live" });
      });
      return;
    case "answer":
      set({ answer: false, leaderWorking: true });
      return;
    case "deliver":
      memberRun(() => {
        set({
          events: false,
          memberWorking: true,
          member: "live",
          nag: undefined,
        });
      });
      return;
    case "screen":
    case "notify":
      set({ leaderWorking: true });
      return;
    case "nag":
      memberRun(() => {
        set({
          memberWorking: true,
          member: "live",
          nag: {
            count: 1,
            fingerprint: world.tasks.get(action.task)!.fingerprint,
          },
        });
      });
      return;
  }
}

/**
 * The notices the service records from the same facts before it asks
 * (`OrchestratorService.#noticeConditions`): no member while it needs one
 * (`start_member`), the nag answered with nothing changed (`stalled`).
 */
function withNotices(task: LoopTask): LoopTask {
  const gated = task.suppressed !== undefined;
  const pending = task.escalated || task.screening;
  const notices =
    !gated &&
    ((task.member === "none" &&
      (!pending || task.instruction || task.events)) ||
      (task.member !== "none" &&
        !pending &&
        !task.memberWorking &&
        task.nag !== undefined &&
        task.nag.fingerprint === task.fingerprint));
  return { ...task, notices };
}

function pass(world: World): Map<number, readonly LoopAction[]> {
  const done = new Map<number, readonly LoopAction[]>();
  for (const id of [...world.tasks.keys()].sort((a, b) => a - b)) {
    const task = world.tasks.get(id)!;
    const actions = loopStep(
      withNotices({
        ...task,
        memberWorking: task.memberWorking || world.waiting.has(id),
      }),
    );
    done.set(id, actions);
    for (const action of actions) carryOut(world, action);
  }
  return done;
}

function randomTask(
  id: number,
  next: () => number,
): LoopTask & { onBoard: boolean } {
  const pick = <T>(values: readonly T[]): T =>
    values[Math.floor(next() * values.length)]!;
  const onBoard = next() < 0.15;
  return {
    id,
    suppressed: pick([
      undefined,
      undefined,
      undefined,
      { kind: "off" as const },
      { kind: "plan" as const },
    ]),
    instruction: next() < 0.2,
    answer: next() < 0.15,
    events: next() < 0.3,
    screening: next() < 0.15,
    escalated: onBoard,
    onBoard,
    member: pick(["live", "resumable", "none"] as const),
    memberWorking: next() < 0.3,
    leaderWorking: next() < 0.2,
    ...(next() < 0.3
      ? { nag: { count: 1, fingerprint: pick(["a", "b"]) } }
      : {}),
    fingerprint: pick(["a", "b"]),
  };
}

/** Between passes: turns end, leaders start members or do not, things arrive. */
function weather(world: World, next: () => number): void {
  for (const [id, task] of world.tasks) {
    let changed = { ...task };
    if (changed.memberWorking && next() < 0.5) changed.memberWorking = false;
    if (changed.leaderWorking && next() < 0.5) {
      changed.leaderWorking = false;
      if (changed.member === "none" && next() < 0.5) changed.member = "live";
      if (changed.screening && next() < 0.6) {
        changed.screening = false;
        if (next() < 0.3) {
          changed.escalated = true;
          changed.onBoard = true;
        }
      }
    }
    if (next() < 0.05) changed.events = true;
    if (next() < 0.05) changed.instruction = true;
    if (next() < 0.1)
      changed.fingerprint = changed.fingerprint === "a" ? "b" : "a";
    if (changed.onBoard && next() < 0.1) {
      changed = { ...changed, onBoard: false, escalated: false, answer: true };
    }
    if (next() < 0.03) changed.suppressed = undefined;
    world.tasks.set(id, changed);
  }
  // A slot frees: the waiting runs start in order.
  for (const [id, start] of [...world.waiting]) {
    const running = [...world.tasks.values()].filter(
      (one) => one.memberWorking,
    ).length;
    if (running >= world.limit) break;
    world.waiting.delete(id);
    start();
  }
}

describe("the loop over many passes", () => {
  it("leaves nothing behind: after every pass no unsuppressed task is 放置", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = rng(seed);
      const world: World = {
        tasks: new Map(),
        waiting: new Map(),
        limit: 1 + Math.floor(next() * 4),
      };
      for (let id = 1; id <= 6; id += 1)
        world.tasks.set(id, randomTask(id, next));
      for (let round = 0; round < 25; round += 1) {
        pass(world);
        for (const task of world.tasks.values()) {
          const state = stateOf(task, world);
          expect(
            state,
            `seed ${String(seed)} round ${String(round)} ${JSON.stringify(task)}`,
          ).not.toBe("neglected");
          // The person's words never wait behind anything but a running turn.
          if (task.suppressed === undefined || task.suppressed.kind === "off") {
            if (task.instruction) expect(task.member === "live").toBe(false);
            if (task.answer) expect(task.leaderWorking).toBe(true);
          }
        }
        // A second pass on the same facts asks for nothing new.
        for (const [id, actions] of pass(world))
          expect(
            kinds(actions),
            `seed ${String(seed)} %${String(id)} again`,
          ).toEqual([]);
        weather(world, next);
      }
    }
  }, 30_000);

  it("decides the same whether the slots are free or full", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const tasks = (() => {
        const next = rng(seed);
        return [1, 2, 3, 4, 5].map((id) => randomTask(id, next));
      })();
      const run = (limit: number) => {
        const world: World = {
          tasks: new Map(tasks.map((one) => [one.id, { ...one }])),
          waiting: new Map(),
          limit,
        };
        const actions = pass(world);
        return {
          actions: [...actions].map(([id, list]) => [id, kinds(list)]),
          states: [...world.tasks.values()].map((one) => stateOf(one, world)),
        };
      };
      expect(run(0)).toEqual(run(100));
    }
  });

  it("gives the notice again only once the leader's turn ended, never overlapping", () => {
    const world: World = {
      tasks: new Map([
        [1, { ...base, member: "none" as const, onBoard: false }],
      ]),
      waiting: new Map(),
      limit: 5,
    };
    const asked: number[] = [];
    for (let round = 0; round < 6; round += 1) {
      const actions = pass(world).get(1) ?? [];
      asked.push(actions.filter((one) => one.kind === "notify").length);
      // The leader's turn ends every other round, with no member started.
      if (round % 2 === 1)
        world.tasks.set(1, { ...world.tasks.get(1)!, leaderWorking: false });
    }
    expect(asked).toEqual([1, 0, 1, 0, 1, 0]);
  });

  it("nags, then gives the leader stalled, then stops nagging", () => {
    const world: World = {
      tasks: new Map([[1, { ...base, onBoard: false }]]),
      waiting: new Map(),
      limit: 5,
    };
    expect(kinds(pass(world).get(1)!)).toEqual(["nag:send"]);
    // The member's turn ends with nothing changed.
    world.tasks.set(1, { ...world.tasks.get(1)!, memberWorking: false });
    expect(kinds(pass(world).get(1)!)).toEqual(["notify"]);
    world.tasks.set(1, { ...world.tasks.get(1)!, leaderWorking: false });
    // Still the leader's, never nagged again.
    expect(kinds(pass(world).get(1)!)).toEqual(["notify"]);
  });
});
