import { anAnswerDelivery } from "./tasks.testKit.js";
import { escalationId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { judge, loopCondition, loopStep, type LoopAction } from "./loop.js";
import type { Rung } from "./row.js";
import {
  eventOf,
  requestsOf,
  type TaskMoment,
  heldPastMode,
  loopReads,
  memberReached,
} from "./taskMoment.js";
import {
  anEscalation,
  aRow,
  aTask,
  taskMoment,
  type Said,
  type OwnHold,
} from "./taskMoment.testKit.js";

const DIRECT: Said = {
  task: aTask({ agents: [{ ...aTask().agents[0]!, directTalk: 1 }] }),
};
const WORKING: Said = {
  working: true,
};
const LEADER: Said = { leaderTurn: "going" };
const OFF: Said = { off: true };
const TERMINAL: Said = { holder: "terminal" };
const GATED: Said = { held: { kind: "gated" } };
const UNREAD: Said = {
  held: { kind: "unread", on: { kind: "github" } },
};
const ESCALATED: Said = { escalations: [anEscalation()] };
const INSTRUCTED: Said = {
  words: [{ from: "leader", text: "続けて", at: 0 }],
};
const PERSONS_WORDS: Said = {
  words: [{ from: "person", text: "続けて", at: 0 }],
};
const ANSWERED: Said = {
  answers: [anAnswerDelivery({ escalation: escalationId(3) })],
};
const ASKED: Said = { requests: [aRow("question")] };
const TO_SCREEN: Said = { requests: [aRow("screening")] };
const RESUMABLE: Said = { holder: "resumable" };
const event = (rung: Rung): Said => ({
  event: aRow("no_progress", rung),
});

/** The task all of `facts` hold of. */
const now = (...facts: readonly Said[]) =>
  taskMoment(facts.reduce<Said>((all, one) => ({ ...all, ...one }), {}));

const kinds = (actions: readonly LoopAction[]) =>
  actions.map((one) =>
    one.kind === "tell"
      ? `tell:${one.rung}:${one.via}${one.hold === undefined ? "" : ":held"}`
      : "via" in one
        ? `${one.kind}:${one.via}`
        : one.kind,
  );
/** What the pass does for the task all of `facts` hold of. */
const does = (...facts: readonly Said[]) => kinds(loopStep(now(...facts)));

describe("judge", () => {
  it("is active while anyone works on the task or talks with its member, or the master's words are not yet carried", () => {
    for (const facts of [
      DIRECT,
      WORKING,
      LEADER,
      ANSWERED,
      INSTRUCTED,
    ] as const)
      expect(judge(now(facts, ESCALATED))).toBe("active");
  });

  it("is left in off and with a terminal bound, escalated with an escalation open, else quiescent", () => {
    expect(judge(now(OFF, ESCALATED))).toBe("left");
    expect(judge(now(TERMINAL, ESCALATED))).toBe("left");
    expect(judge(now(ESCALATED))).toBe("escalated");
    expect(judge(now(GATED))).toBe("quiescent");
    expect(judge(now())).toBe("quiescent");
  });
});

describe("loopStep", () => {
  it("in direct talk, gives only the person's own words: their instruction to the member, their answer to the leader; no event", () => {
    const talk = { ...DIRECT, ...event("member") };
    expect(does(talk)).toEqual([]);
    expect(does(talk, PERSONS_WORDS)).toEqual(["instruct:send"]);
    // The leader's or DevHub's words alone wait for the talk to end.
    expect(does(talk, INSTRUCTED)).toEqual([]);
    expect(does(talk, ANSWERED)).toEqual(["answer"]);
    expect(does(talk, ASKED)).toEqual([]);
    expect(does(talk, TO_SCREEN)).toEqual([]);
  });

  it("does nothing for a task with a terminal agent bound but give the person's answer to a leader turn", () => {
    const terminal = {
      ...TERMINAL,
      ...INSTRUCTED,
      ...event("member"),
      ...ASKED,
    };
    expect(does(terminal)).toEqual([]);
    expect(does(terminal, ANSWERED)).toEqual(["answer"]);
    expect(does(terminal, ANSWERED, LEADER)).toEqual([]);
  });

  it("sends the instruction even while the member works, and tells nothing beside it", () => {
    expect(does(INSTRUCTED, WORKING, event("member"))).toEqual([
      "instruct:send",
    ]);
    expect(does(INSTRUCTED, RESUMABLE, event("member"))).toEqual([
      "instruct:resume",
    ]);
  });

  it("in off, sends the person's words and nothing of DevHub's", () => {
    const off = { ...OFF, ...event("leader"), ...ASKED };
    expect(does(off)).toEqual([]);
    expect(does(off, INSTRUCTED)).toEqual(["instruct:send"]);
    expect(does(off, ANSWERED)).toEqual(["answer"]);
  });

  it("with its cards not read yet, sends the person's words and nothing of DevHub's own", () => {
    const unread = {
      ...UNREAD,
      ...event("member"),
      ...ESCALATED,
      requests: [aRow("question"), aRow("screening")],
    };
    expect(does(unread)).toEqual([]);
    expect(does(unread, INSTRUCTED, ANSWERED)).toEqual([
      "instruct:send",
      "answer",
    ]);
  });

  it("a gate holds nothing: the event is told, saying it is not the task's turn", () => {
    for (const held of [
      { kind: "gated" },
      { kind: "cards", cards: { kind: "blocked" } },
    ] satisfies OwnHold[])
      expect(does({ held }, event("member")), JSON.stringify(held)).toEqual([
        "tell:member:send:held",
      ]);
  });

  it("an escalation open holds every telling: it waits for the master, but for its own screening", () => {
    const held = { ...ESCALATED, ...event("member") };
    expect(does(held)).toEqual([]);
    expect(does(held, TO_SCREEN)).toEqual(["screen"]);
    // Screening is DevHub's: not while someone works on the task.
    expect(does(held, TO_SCREEN, WORKING)).toEqual([]);
  });

  it("raises what the leader did not settle, an escalation open or not, never while anyone works on the task nor in off", () => {
    const exhausted = { requests: [aRow("question", "master")] };
    expect(does(exhausted)).toEqual(["raise"]);
    expect(does(exhausted, ESCALATED)).toEqual(["raise"]);
    expect(does(exhausted, WORKING)).toEqual([]);
    expect(does(exhausted, OFF)).toEqual([]);
  });

  it("tells nothing while anyone works on the task, the leader on it with its member idle included", () => {
    for (const busy of [WORKING, LEADER])
      for (const rung of ["member", "leader", "master"] as const)
        expect(does(busy, event(rung))).toEqual([]);
  });

  it("the person's answer goes to the leader and keeps the task active: no event beside it", () => {
    expect(does(ANSWERED, event("leader"))).toEqual(["answer"]);
    expect(does(ANSWERED, LEADER, event("leader"))).toEqual([]);
  });

  it("a quiescent task's event in flight is told on its next rung: the member, the leader, the master", () => {
    for (const rung of ["member", "leader", "master"] as const)
      expect(does(event(rung))).toEqual([`tell:${rung}:send`]);
    expect(does(event("member"), RESUMABLE)).toEqual(["tell:member:resume"]);
    // A member's rung with no member to reach: nothing (the leader's
    // rung is `eventInFlight`'s to pick).
    for (const kind of ["none", "sessionsNotRead"] as const)
      expect(does(event("member"), { holder: kind })).toEqual([]);
    expect(does()).toEqual([]);
  });

  it("gives a member's question to a leader turn of its own, gated or not, never in off nor beside another leader turn; no event beside it", () => {
    const asks = { ...ASKED, ...event("member") };
    expect(does(asks)).toEqual(["question"]);
    expect(does(asks, GATED)).toEqual(["question"]);
    expect(does(asks, OFF)).toEqual([]);
    expect(does(asks, LEADER)).toEqual([]);
    expect(does(asks, ANSWERED)).toEqual(["answer"]);
  });
});

describe("loopCondition", () => {
  const NO_MEMBER: Said = { holder: "none" };
  const BACKGROUND: Said = {
    background: true,
  };
  const of = (...facts: readonly Said[]) => loopCondition(now(...facts));

  it("is start_member with no member, no_progress with one nobody moves", () => {
    expect(of(NO_MEMBER)).toBe("start_member");
    expect(of()).toBe("no_progress");
    expect(of(RESUMABLE)).toBe("no_progress");
  });

  it("is not no_progress while the member's ended turn left background work: the watch's, until it has looked", () => {
    expect(of(BACKGROUND)).toBeUndefined();
    expect(of(BACKGROUND, RESUMABLE)).toBeUndefined();
    expect(of(BACKGROUND, { background: false })).toBe("no_progress");
    // No member is still the leader's to start.
    expect(of(BACKGROUND, NO_MEMBER)).toBe("start_member");
  });

  it("is nothing while the member works, is unfollowed or a terminal, or the task is held", () => {
    expect(of(WORKING)).toBeUndefined();
    expect(of(TERMINAL)).toBeUndefined();
    expect(of({ holder: "unfollowed" })).toBeUndefined();
    expect(of(NO_MEMBER, GATED)).toBeUndefined();
  });

  it("is read past the mode, the network, direct talk and an open escalation: they stop only its telling", () => {
    for (const facts of [OFF, { away: true }, DIRECT, ESCALATED])
      expect(of(facts)).toBe("no_progress");
  });

  it("knows nothing while its member or its cards are not read yet: a row standing is kept", () => {
    for (const unread of [
      { holder: "sessionsNotRead" },
      { ...NO_MEMBER, ...UNREAD },
    ] satisfies readonly Said[]) {
      expect(loopReads(now(unread))).toBe(false);
      expect(of(unread)).toBeUndefined();
    }
  });
});

describe("no task is left behind (every fact, every combination)", () => {
  /** Every consistent set of one task's facts: a screening is an open escalation. */
  function* everyTask(): Generator<TaskMoment> {
    const or = (facts: Said) => [{}, facts];
    for (const held of [
      {},
      OFF,
      GATED,
      { held: { kind: "cards", cards: { kind: "blocked" } } },
      UNREAD,
      TERMINAL,
    ] satisfies readonly Said[])
      for (const direct of or(DIRECT))
        for (const instruction of or(INSTRUCTED))
          for (const answer of or(ANSWERED))
            for (const holder of ["live", "resumable", "none"] as const)
              for (const working of or(WORKING))
                for (const leader of or(LEADER))
                  for (const escalated of or(ESCALATED))
                    for (const request of [{}, ASKED, TO_SCREEN])
                      for (const other of [
                        undefined,
                        "member",
                        "leader",
                      ] as const) {
                        if (request === TO_SCREEN && escalated !== ESCALATED)
                          continue;
                        // Words are due only to a member they reach.
                        if (instruction === INSTRUCTED && holder === "none")
                          continue;
                        const facts = [
                          { holder },
                          held,
                          direct,
                          instruction,
                          answer,
                          working,
                          leader,
                          escalated,
                          request,
                        ];
                        yield now(...facts, {
                          event: inFlight(now(...facts), other),
                        });
                      }
  }

  /**
   * The event in flight as the service reads it: an event of the task's
   * own, else the loop's condition (`no_progress` the member's,
   * `start_member` the leader's); a member's event with no member to
   * reach is the leader's.
   */
  function inFlight(
    task: TaskMoment,
    other: "member" | "leader" | undefined,
  ): Said["event"] {
    const own = loopCondition(task);
    const first =
      other ??
      (own === undefined
        ? undefined
        : own === "no_progress"
          ? "member"
          : "leader");
    if (first === undefined) return undefined;
    return aRow("no_progress", memberReached(task) ? first : "leader");
  }

  it("leaves every open task at work, acted on, the master's, held, in direct talk or off", () => {
    let seen = 0;
    const left: TaskMoment[] = [];
    for (const task of everyTask()) {
      seen += 1;
      if (
        heldPastMode(task) === undefined &&
        judge(task) === "quiescent" &&
        loopStep(task).length === 0
      )
        left.push(task);
    }
    expect(left).toEqual([]);
    expect(seen).toBeGreaterThan(5_000);
  });

  it("tells a quiescent task's event at once, one action, the rung it is on, and nothing about one that is not", () => {
    for (const task of everyTask()) {
      const tells = loopStep(task).filter((one) => one.kind === "tell");
      const told =
        judge(task) === "quiescent" &&
        requestsOf(task).length === 0 &&
        heldPastMode(task)?.kind !== "unread" &&
        eventOf(task) !== undefined;
      if (tells.length !== (told ? 1 : 0))
        expect(tells, JSON.stringify(task)).toHaveLength(told ? 1 : 0);
    }
  });
});
