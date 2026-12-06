import { describe, expect, it } from "vitest";
import {
  loopNotice,
  loopReads,
  loopStep,
  loopTells,
  type LoopAction,
  type LoopTask,
} from "./loop.js";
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

  it("does nothing for a task with a terminal agent bound but give the person's answer to a leader turn: no words to it, no other leader turn about it", () => {
    const terminal = {
      ...base,
      waitReason: { kind: "unreadable" as const, agent: "t1" },
    };
    expect(
      kinds(
        loopStep({
          ...terminal,
          instruction: true,
          answer: true,
          events: true,
          question: true,
          notices: true,
        }),
      ),
    ).toEqual(["answer"]);
    expect(
      kinds(
        loopStep({
          ...terminal,
          instruction: true,
          events: true,
          question: true,
          notices: true,
        }),
      ),
    ).toEqual([]);
    expect(
      kinds(loopStep({ ...terminal, answer: true, leaderWorking: true })),
    ).toEqual([]);
    expect(kinds(loopStep({ ...terminal, member: "none" }))).toEqual([]);
    expect(noticeOf({ ...terminal, member: "none" })).toBeUndefined();
    expect(
      noticeOf({
        ...terminal,
        nag: { count: 1, fingerprint: base.fingerprint },
      }),
    ).toBeUndefined();
    expect(loopTells(terminal)).toBe(false);
  });

  it("sends the instruction even while the member works", () => {
    expect(
      kinds(loopStep({ ...base, instruction: true, memberWorking: true })),
    ).toEqual(["instruct:send"]);
  });

  it("sends the person's words in off, and nothing else", () => {
    const off = { ...base, waitReason: { kind: "off" as const } };
    expect(
      kinds(loopStep({ ...off, instruction: true, events: true })),
    ).toEqual(["instruct:send"]);
    expect(kinds(loopStep({ ...off, answer: true }))).toEqual(["answer"]);
    expect(kinds(loopStep({ ...off, events: true }))).toEqual([]);
    expect(kinds(loopStep(off))).toEqual([]);
  });

  it("with its cards not read yet, sends the person's words and nothing of DevHub's own", () => {
    const unknown = {
      ...base,
      waitReason: {
        kind: "cards" as const,
        cards: { kind: "unknown" as const },
      },
    };
    expect(
      kinds(loopStep({ ...unknown, instruction: true, events: true })),
    ).toEqual(["instruct:send"]);
    expect(
      kinds(
        loopStep({ ...unknown, answer: true, notices: true, question: true }),
      ),
    ).toEqual(["answer"]);
    // News, a notice, a question's turn, a screening, a nag: they wait.
    expect(kinds(loopStep({ ...unknown, events: true }))).toEqual([]);
    expect(kinds(loopStep({ ...unknown, notices: true }))).toEqual([]);
    expect(kinds(loopStep({ ...unknown, question: true }))).toEqual([]);
    expect(
      kinds(loopStep({ ...unknown, escalated: true, screening: true })),
    ).toEqual([]);
    expect(kinds(loopStep(unknown))).toEqual([]);
    // Read, and holding it (a gate): DevHub's own go as for any gate.
    expect(
      kinds(
        loopStep({
          ...unknown,
          events: true,
          waitReason: { kind: "cards", cards: { kind: "blocked" } },
        } as LoopTask),
      ),
    ).toEqual(["deliver:send"]);
  });

  it("a gate stops only the nagging: words, answers, events and screening still go", () => {
    const gated = { ...base, waitReason: { kind: "gated" as const } };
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
      waitReason: {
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
      kinds(loopStep({ ...base, notices: true, waitReason: { kind: "off" } })),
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
    waitReason: task.waitReason,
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
 * The loop's own notice, read off the same facts as the service does
 * (`loopNotice`), before it asks: what holds the task past the mode.
 */
function noticeOf(task: LoopTask): ReturnType<typeof loopNotice> {
  const held = task.waitReason?.kind === "off" ? undefined : task.waitReason;
  return loopNotice({ ...task, held });
}

function withNotices(task: LoopTask): LoopTask {
  return { ...task, notices: noticeOf(task) !== undefined };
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
    waitReason: pick([
      undefined,
      undefined,
      undefined,
      { kind: "off" as const },
      { kind: "unreadable" as const, agent: "t1" },
      { kind: "gated" as const },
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
    if (next() < 0.03) changed.waitReason = undefined;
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
  it("leaves nothing behind: after every pass no task that is not waiting is 放置", () => {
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
          if (task.waitReason === undefined || task.waitReason.kind === "off") {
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

describe("no task is left behind (every fact, every combination)", () => {
  const both = [false, true] as const;
  /** Every consistent set of one task's facts: a screening is a pending escalation. */
  function* everyTask(): Generator<LoopTask> {
    for (const waitReason of [
      undefined,
      { kind: "off" as const },
      { kind: "gated" as const },
      { kind: "cards" as const, cards: { kind: "blocked" as const } },
      { kind: "cards" as const, cards: { kind: "unknown" as const } },
    ])
      for (const direct of both)
        for (const instruction of both)
          for (const answer of both)
            for (const events of both)
              for (const member of ["live", "resumable", "none"] as const)
                for (const memberWorking of both)
                  for (const leaderWorking of both)
                    for (const escalated of both)
                      for (const screening of both)
                        for (const question of both)
                          for (const nag of [undefined, "f1", "f2"] as const) {
                            if (screening && !escalated) continue;
                            const facts: LoopTask = {
                              ...base,
                              waitReason,
                              direct,
                              instruction,
                              answer,
                              events,
                              member,
                              memberWorking,
                              leaderWorking,
                              escalated,
                              screening,
                              question,
                              ...(nag === undefined
                                ? {}
                                : { nag: { count: 1, fingerprint: nag } }),
                            };
                            yield withNotices(facts);
                          }
  }

  it("leaves every open task at work, acted on, told to the leader, the person's, gated, in direct talk or off", () => {
    let seen = 0;
    for (const task of everyTask()) {
      seen += 1;
      const actions = loopStep(task);
      const off = task.waitReason?.kind === "off";
      const terminal = task.waitReason?.kind === "unreadable";
      const gated = task.waitReason !== undefined && !off && !terminal;
      const why = [
        terminal && "a terminal agent's (nothing DevHub can read)",
        task.memberWorking && "member working",
        task.leaderWorking && "leader working",
        actions.length > 0 && "acted",
        task.escalated && "the person's (an escalation pending)",
        gated && "gated",
        task.direct === true && "direct talk",
        off && "off",
      ].filter((one) => one !== false);
      expect(why, JSON.stringify(task)).not.toEqual([]);
    }
    expect(seen).toBeGreaterThan(5_000);
  });

  it("gives a member's question first, as a leader turn, unless one is about the task or it is off", () => {
    for (const task of everyTask()) {
      if (task.question !== true || task.direct === true) continue;
      const actions = loopStep(task);
      const asked = actions.some((one) => one.kind === "question");
      const unknown =
        task.waitReason?.kind === "cards" &&
        task.waitReason.cards.kind === "unknown";
      const due =
        !task.leaderWorking && task.waitReason?.kind !== "off" && !unknown;
      // The person's answer to the leader goes first, then the question.
      expect(asked, JSON.stringify(task)).toBe(due && !task.answer);
      if (asked)
        expect(
          actions.some(
            (one) => one.kind === "deliver" || one.kind === "notify",
          ),
          JSON.stringify(task),
        ).toBe(false);
    }
  });

  it("gives the loop's own notice at once when nothing else is about the task", () => {
    for (const task of everyTask()) {
      if (noticeOf(task) === undefined) continue;
      const actions = loopStep(task);
      // A notice that stands is given now, unless a leader turn is about
      // the task already, the mode is off or the person talks with its
      // member: never one that waits on nothing.
      if (!task.leaderWorking && loopTells(task))
        expect(
          actions.some(
            (one) =>
              one.kind === "notify" ||
              one.kind === "answer" ||
              one.kind === "question",
          ),
          JSON.stringify(task),
        ).toBe(true);
    }
  });
  it("reads the loop's own notice past the mode and direct talk: they stop only its saying", () => {
    for (const task of everyTask()) {
      const plain = {
        ...task,
        direct: false,
        waitReason:
          task.waitReason?.kind === "off" ? undefined : task.waitReason,
      };
      if (task.waitReason?.kind === "off" || task.direct === true) {
        expect(noticeOf(task), JSON.stringify(task)).toBe(noticeOf(plain));
        expect(loopTells(task), JSON.stringify(task)).toBe(false);
      } else expect(loopTells(task), JSON.stringify(task)).toBe(true);
    }
  });

  it("knows no notice while its member or its cards are not read yet: a row standing is kept", () => {
    const unread = { ...base, member: "sessionsNotRead" as const };
    expect(loopReads(unread)).toBe(false);
    expect(
      noticeOf({ ...unread, nag: { count: 1, fingerprint: base.fingerprint } }),
    ).toBeUndefined();
    const cards = {
      ...base,
      member: "none" as const,
      waitReason: {
        kind: "cards" as const,
        cards: { kind: "unknown" as const },
      },
    };
    expect(loopReads({ ...cards, held: cards.waitReason })).toBe(false);
    expect(noticeOf(cards)).toBeUndefined();
    // Read, and false: gated by a card that holds it, or a terminal bound.
    for (const held of [
      { kind: "cards" as const, cards: { kind: "blocked" as const } },
      { kind: "gated" as const },
      { kind: "unreadable" as const, agent: "t1" },
    ]) {
      expect(loopReads({ ...cards, held })).toBe(true);
      expect(noticeOf({ ...cards, waitReason: held })).toBeUndefined();
    }
    expect(noticeOf({ ...cards, waitReason: undefined })).toBe("start_member");
  });
});
