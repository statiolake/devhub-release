import { describe, expect, it } from "vitest";
import {
  judge,
  loopConditions,
  loopReads,
  loopStep,
  type LoopAction,
  type LoopTask,
} from "./loop.js";
import type { Rung } from "./standing.js";
import type { WaitReason } from "./taskState.js";

const base: LoopTask = {
  id: 1,
  instruction: false,
  answer: false,
  screening: false,
  escalated: false,
  member: "live",
  memberWorking: false,
  leaderWorking: false,
};

const kinds = (actions: readonly LoopAction[]) =>
  actions.map((one) =>
    one.kind === "tell"
      ? `tell:${one.rung}:${one.via}${one.gated ? ":gated" : ""}`
      : "via" in one
        ? `${one.kind}:${one.via}`
        : one.kind,
  );

describe("judge", () => {
  it("is direct in direct talk, whatever else holds", () => {
    expect(
      judge({ ...base, direct: true, memberWorking: true, escalated: true }),
    ).toBe("direct");
  });

  it("is active while anyone works on the task, or the master's words are not yet carried", () => {
    expect(judge({ ...base, memberWorking: true })).toBe("active");
    expect(judge({ ...base, leaderWorking: true })).toBe("active");
    expect(judge({ ...base, answer: true })).toBe("active");
    expect(judge({ ...base, instruction: true })).toBe("active");
    expect(judge({ ...base, instruction: true, member: "resumable" })).toBe(
      "active",
    );
    // Words with nobody to carry them to: no one works on it.
    expect(judge({ ...base, instruction: true, member: "none" })).toBe(
      "quiescent",
    );
  });

  it("is left in off and with a terminal bound, escalated with an escalation open, else quiescent", () => {
    expect(judge({ ...base, waitReason: { kind: "off" } })).toBe("left");
    expect(
      judge({ ...base, waitReason: { kind: "unreadable", agent: "t" } }),
    ).toBe("left");
    expect(judge({ ...base, escalated: true })).toBe("escalated");
    expect(judge({ ...base, waitReason: { kind: "gated" } })).toBe("quiescent");
    expect(judge(base)).toBe("quiescent");
  });
});

describe("loopStep", () => {
  it("in direct talk, gives only the person's own words: their instruction to the member, their answer to the leader; no event", () => {
    const talk = { ...base, direct: true, event: "member" as const };
    expect(kinds(loopStep(talk))).toEqual([]);
    expect(
      kinds(loopStep({ ...talk, instruction: true, personWords: true })),
    ).toEqual(["instruct:send"]);
    // The leader's or DevHub's words alone wait for the talk to end.
    expect(kinds(loopStep({ ...talk, instruction: true }))).toEqual([]);
    expect(kinds(loopStep({ ...talk, answer: true }))).toEqual(["answer"]);
    expect(
      kinds(loopStep({ ...talk, question: true, screening: true })),
    ).toEqual([]);
  });

  it("does nothing for a task with a terminal agent bound but give the person's answer to a leader turn", () => {
    const terminal: LoopTask = {
      ...base,
      waitReason: { kind: "unreadable", agent: "t1" },
      instruction: true,
      event: "member",
      question: true,
    };
    expect(kinds(loopStep(terminal))).toEqual([]);
    expect(kinds(loopStep({ ...terminal, answer: true }))).toEqual(["answer"]);
    expect(
      kinds(loopStep({ ...terminal, answer: true, leaderWorking: true })),
    ).toEqual([]);
  });

  it("sends the instruction even while the member works, and tells nothing beside it", () => {
    expect(
      kinds(
        loopStep({
          ...base,
          instruction: true,
          memberWorking: true,
          event: "member",
        }),
      ),
    ).toEqual(["instruct:send"]);
    expect(
      kinds(
        loopStep({
          ...base,
          instruction: true,
          member: "resumable",
          event: "member",
        }),
      ),
    ).toEqual(["instruct:resume"]);
  });

  it("in off, sends the person's words and nothing of DevHub's", () => {
    const off: LoopTask = {
      ...base,
      waitReason: { kind: "off" },
      event: "leader",
      question: true,
    };
    expect(kinds(loopStep(off))).toEqual([]);
    expect(kinds(loopStep({ ...off, instruction: true }))).toEqual([
      "instruct:send",
    ]);
    expect(kinds(loopStep({ ...off, answer: true }))).toEqual(["answer"]);
  });

  it("with its cards not read yet, sends the person's words and nothing of DevHub's own", () => {
    const unread: LoopTask = {
      ...base,
      waitReason: { kind: "cards", cards: { kind: "unknown" } },
      event: "member",
      question: true,
      screening: true,
      escalated: true,
    };
    expect(kinds(loopStep(unread))).toEqual([]);
    expect(
      kinds(loopStep({ ...unread, instruction: true, answer: true })),
    ).toEqual(["instruct:send", "answer"]);
  });

  it("a gate holds nothing: the event is told, saying it is not the task's turn", () => {
    for (const waitReason of [
      { kind: "gated" },
      { kind: "cards", cards: { kind: "blocked" } },
    ] satisfies WaitReason[])
      expect(
        kinds(loopStep({ ...base, waitReason, event: "member" })),
        JSON.stringify(waitReason),
      ).toEqual(["tell:member:send:gated"]);
  });

  it("an escalation open holds every telling: it waits for the master, but for its own screening", () => {
    const held = { ...base, escalated: true, event: "member" as const };
    expect(kinds(loopStep(held))).toEqual([]);
    expect(kinds(loopStep({ ...held, screening: true }))).toEqual(["screen"]);
    // Screening is DevHub's: not while someone works on the task.
    expect(
      kinds(loopStep({ ...held, screening: true, memberWorking: true })),
    ).toEqual([]);
  });

  it("tells nothing while anyone works on the task, the leader on it with its member idle included", () => {
    for (const busy of [
      { memberWorking: true },
      { leaderWorking: true },
    ] as const)
      for (const event of ["member", "leader", "master"] as const)
        expect(kinds(loopStep({ ...base, ...busy, event }))).toEqual([]);
  });

  it("the person's answer goes to the leader and keeps the task active: no event beside it", () => {
    expect(kinds(loopStep({ ...base, answer: true, event: "leader" }))).toEqual(
      ["answer"],
    );
    expect(
      kinds(
        loopStep({
          ...base,
          answer: true,
          leaderWorking: true,
          event: "leader",
        }),
      ),
    ).toEqual([]);
  });

  it("a quiescent task's event in flight is told on its next rung: the member, the leader, the master", () => {
    expect(kinds(loopStep({ ...base, event: "member" }))).toEqual([
      "tell:member:send",
    ]);
    expect(
      kinds(loopStep({ ...base, event: "member", member: "resumable" })),
    ).toEqual(["tell:member:resume"]);
    expect(kinds(loopStep({ ...base, event: "leader" }))).toEqual([
      "tell:leader:send",
    ]);
    expect(kinds(loopStep({ ...base, event: "master" }))).toEqual([
      "tell:master:send",
    ]);
    // A member's rung with no member to reach: nothing (the leader's
    // rung is `eventInFlight`'s to pick).
    for (const member of ["none", "unfollowed", "sessionsNotRead"] as const)
      expect(kinds(loopStep({ ...base, event: "member", member }))).toEqual([]);
    expect(kinds(loopStep(base))).toEqual([]);
  });

  it("gives a member's question to a leader turn of its own, gated or not, never in off nor beside another leader turn; no event beside it", () => {
    const asks = { ...base, question: true, event: "member" as const };
    expect(kinds(loopStep(asks))).toEqual(["question"]);
    expect(kinds(loopStep({ ...asks, waitReason: { kind: "gated" } }))).toEqual(
      ["question"],
    );
    expect(kinds(loopStep({ ...asks, waitReason: { kind: "off" } }))).toEqual(
      [],
    );
    expect(kinds(loopStep({ ...asks, leaderWorking: true }))).toEqual([]);
    expect(kinds(loopStep({ ...asks, answer: true }))).toEqual(["answer"]);
  });
});

describe("loopConditions", () => {
  it("is start_member with no member, no_progress with one nobody moves", () => {
    expect(loopConditions({ member: "none", memberWorking: false })).toBe(
      "start_member",
    );
    expect(loopConditions({ member: "live", memberWorking: false })).toBe(
      "no_progress",
    );
    expect(loopConditions({ member: "resumable", memberWorking: false })).toBe(
      "no_progress",
    );
  });

  it("is not no_progress while the member's ended turn left background work: the watch's (#261)", () => {
    for (const member of ["live", "resumable"] as const)
      expect(
        loopConditions({
          member,
          memberWorking: false,
          memberBackground: true,
        }),
      ).toBeUndefined();
    // No member is still the leader's to start.
    expect(
      loopConditions({
        member: "none",
        memberWorking: false,
        memberBackground: true,
      }),
    ).toBe("start_member");
  });

  it("is nothing while the member works, is unfollowed, or the task is held", () => {
    expect(
      loopConditions({ member: "live", memberWorking: true }),
    ).toBeUndefined();
    expect(
      loopConditions({ member: "unfollowed", memberWorking: false }),
    ).toBeUndefined();
    for (const held of [
      { kind: "gated" },
      { kind: "cards", cards: { kind: "blocked" } },
      { kind: "unreadable", agent: "t1" },
    ] satisfies Exclude<WaitReason, { kind: "off" }>[])
      expect(
        loopConditions({ member: "none", memberWorking: false, held }),
        JSON.stringify(held),
      ).toBeUndefined();
  });

  it("knows nothing while its member or its cards are not read yet: a row standing is kept", () => {
    const unread = {
      member: "sessionsNotRead" as const,
      memberWorking: false,
    };
    expect(loopReads(unread)).toBe(false);
    expect(loopConditions(unread)).toBeUndefined();
    const cards = {
      member: "none" as const,
      memberWorking: false,
      held: { kind: "cards" as const, cards: { kind: "unknown" as const } },
    };
    expect(loopReads(cards)).toBe(false);
    expect(loopConditions(cards)).toBeUndefined();
  });
});

describe("no task is left behind (every fact, every combination)", () => {
  const both = [false, true] as const;
  /** Every consistent set of one task's facts: a screening is an open escalation. */
  function* everyTask(): Generator<LoopTask> {
    for (const waitReason of [
      undefined,
      { kind: "off" as const },
      { kind: "gated" as const },
      { kind: "cards" as const, cards: { kind: "blocked" as const } },
      { kind: "cards" as const, cards: { kind: "unknown" as const } },
      { kind: "unreadable" as const, agent: "t1" },
    ])
      for (const direct of both)
        for (const instruction of both)
          for (const answer of both)
            for (const member of ["live", "resumable", "none"] as const)
              for (const memberWorking of both)
                for (const leaderWorking of both)
                  for (const escalated of both)
                    for (const screening of both)
                      for (const question of both)
                        for (const other of [
                          undefined,
                          "member",
                          "leader",
                        ] as const) {
                          if (screening && !escalated) continue;
                          const facts: LoopTask = {
                            ...base,
                            waitReason,
                            direct,
                            instruction,
                            answer,
                            member,
                            memberWorking,
                            leaderWorking,
                            escalated,
                            screening,
                            question,
                          };
                          yield { ...facts, event: inFlight(facts, other) };
                        }
  }

  /**
   * The event in flight as the service reads it: an event of the task's
   * own, else the loop's condition (`no_progress` the member's,
   * `start_member` the leader's); a member's event with no member to
   * reach is the leader's.
   */
  function inFlight(
    task: LoopTask,
    other: "member" | "leader" | undefined,
  ): Rung | undefined {
    const reach = task.member === "live" || task.member === "resumable";
    const own = loopConditions({
      member: task.member,
      memberWorking: task.memberWorking,
      ...(task.waitReason === undefined || task.waitReason.kind === "off"
        ? {}
        : { held: task.waitReason }),
    });
    const first =
      other ??
      (own === "no_progress"
        ? "member"
        : own === "start_member"
          ? "leader"
          : undefined);
    if (first === undefined) return undefined;
    return first === "member" && !reach ? "leader" : first;
  }

  it("leaves every open task at work, acted on, the master's, gated, in direct talk or off", () => {
    let seen = 0;
    for (const task of everyTask()) {
      seen += 1;
      const actions = loopStep(task);
      const off = task.waitReason?.kind === "off";
      const terminal = task.waitReason?.kind === "unreadable";
      const unread =
        task.waitReason?.kind === "cards" &&
        task.waitReason.cards.kind === "unknown";
      const gated = task.waitReason !== undefined && !off && !terminal;
      const why = [
        terminal && "a terminal agent's (nothing DevHub can read)",
        unread && "its cards not read yet",
        task.memberWorking && "member working",
        task.leaderWorking && "leader working",
        actions.length > 0 && "acted",
        task.escalated && "the master's (an escalation open)",
        gated && "gated",
        task.direct === true && "direct talk",
        off && "off",
      ].filter((one) => one !== false);
      expect(why, JSON.stringify(task)).not.toEqual([]);
    }
    expect(seen).toBeGreaterThan(5_000);
  });

  it("tells a quiescent task's event at once, one action, the rung it is on", () => {
    for (const task of everyTask()) {
      if (judge(task) !== "quiescent" || task.screening) continue;
      if (task.question === true) continue;
      const unread =
        task.waitReason?.kind === "cards" &&
        task.waitReason.cards.kind === "unknown";
      if (unread || task.event === undefined) continue;
      const tells = loopStep(task).filter((one) => one.kind === "tell");
      expect(tells.length, JSON.stringify(task)).toBe(1);
      expect(tells[0]?.kind === "tell" && tells[0].rung).toBe(task.event);
    }
  });

  it("never tells anything about a task that is not quiescent", () => {
    for (const task of everyTask())
      if (judge(task) !== "quiescent")
        expect(
          loopStep(task).some((one) => one.kind === "tell"),
          JSON.stringify(task),
        ).toBe(false);
  });

  it("reads the loop's own condition past the mode, direct talk and an open escalation: they stop only its telling", () => {
    for (const task of everyTask()) {
      const facts = (one: LoopTask) =>
        loopConditions({
          member: one.member,
          memberWorking: one.memberWorking,
          ...(one.waitReason === undefined || one.waitReason.kind === "off"
            ? {}
            : { held: one.waitReason }),
        });
      expect(facts(task), JSON.stringify(task)).toBe(
        facts({
          ...task,
          direct: false,
          escalated: false,
          waitReason:
            task.waitReason?.kind === "off" ? undefined : task.waitReason,
        }),
      );
    }
  });
});
