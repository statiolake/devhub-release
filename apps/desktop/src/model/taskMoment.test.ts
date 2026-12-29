import { aFailedAct } from "./failedAct.testKit.js";
import { troubleId, taskId, escalationId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  needsPerson,
  REPORT_AFTER_TRIES,
  type FailedAct,
  type TaskAct,
} from "./failedAct.js";
import { taskSubject } from "./subject.js";
import {
  eventOf,
  failureOf,
  mutedOf,
  nextOf,
  type TaskMoment,
  holdOf,
} from "./taskMoment.js";
import {
  anEscalation,
  aRow,
  aTask,
  aTrouble,
  taskMoment,
  type Said,
} from "./taskMoment.testKit.js";
import { isStep, stepRule, waitMarks, type Wait } from "./wait.js";

/** `act` failed `tries` times in a row, tried again in five minutes. */
const failure = (act: TaskAct, tries: number): FailedAct =>
  aFailedAct({
    act,
    reason: { message: "HTTP 502", shown: "502" },
    tries,
    at: 60_000,
    next: 360_000,
  });

const draft = anEscalation({ draft: { by: "a1", at: 0 } } as never);
const screening = anEscalation({ screening: { by: "a1" } } as never);
const leaders = anEscalation({
  screening: { by: "a1" },
  screener: {},
} as never);
const answer = {
  escalation: escalationId(3),
  at: 0,
  title: "質問",
  answers: [],
};
const words = { from: "leader", text: "続けて", at: 0 } as const;

/** What is due about a task beside its agents and its cards, every way it can be. */
const DUE = [[], [answer]].flatMap((answers) =>
  [[], [words]].flatMap((due) =>
    [[], [draft], [screening], [leaders]].map((escalations) => ({
      answers,
      words: due,
      escalations,
    })),
  ),
);

/**
 * Every value of every fact, combined: each way a task can be 放置. Built
 * once for every rule asked of them, and its agents once for all of `DUE`.
 */
const EVERY_COMBINATION: readonly TaskMoment[] = [...worlds()].flatMap(
  (world) => DUE.map((due) => ({ ...world, ...due })),
);

function* worlds(): Generator<TaskMoment> {
  const both = [false, true] as const;
  for (const ending of both)
    for (const failed of [
      undefined,
      failure(ending ? "cleanup" : "read", 1),
      failure(ending ? "cleanup" : "read", REPORT_AFTER_TRIES),
    ])
      for (const tracking of both)
        for (const leader of both)
          for (const rung of [undefined, "member", "leader", "master"] as const)
            for (const muted of [undefined, aRow("ci_failing")])
              for (const bits of Array.from({ length: 32 }, (_, n) => n))
                yield taskMoment({
                  task: aTask(tracking ? { tracking: true } : {}),
                  ending,
                  failed,
                  leader,
                  event:
                    rung === undefined ? undefined : aRow("no_progress", rung),
                  muted,
                  sessionsRead: (bits & 1) === 0,
                  background: (bits & 2) !== 0,
                  factsRead: (bits & 4) === 0,
                  limited: (bits & 8) !== 0,
                  held:
                    (bits & 16) === 0
                      ? undefined
                      : { kind: "unread", on: { kind: "github" } },
                });
}

describe("what a task nobody works on waits on next", () => {
  it("is always a step with a bound, a try at a time that is said, a report, or the person's own mute: no combination rests", () => {
    const rests: TaskMoment[] = [];
    for (const now of EVERY_COMBINATION) {
      const { on, overdue } = nextOf(now);
      if (overdue || on.kind === "muted") continue;
      if (on.kind === "retry") {
        if (!Number.isFinite(on.failed.next)) rests.push(now);
        continue;
      }
      // Nothing is reported in these facts, so all else is a step; not done
      // for its whole bound, it is overdue, whatever it is.
      const late = isStep(on)
        ? nextOf(now, {
            stood: { on: waitMarks(on), ms: stepRule(on).limit },
          })
        : undefined;
      if (late?.overdue !== true || waitMarks(late.on) !== waitMarks(on))
        rests.push(now);
    }
    expect(rests).toEqual([]);
  });

  it("is what failed before anything else of it: its next try, or the person once they are needed", () => {
    for (const now of EVERY_COMBINATION) {
      const failed = failureOf(now);
      if (failed === undefined) continue;
      const next = nextOf(now);
      if (
        next.on.kind !== "retry" ||
        next.on.failed !== failed ||
        next.overdue !== needsPerson(failed)
      )
        expect(next).toEqual({
          on: { kind: "retry", failed },
          overdue: needsPerson(failed),
        });
    }
  });

  it("is muted only with nothing else due", () => {
    for (const now of EVERY_COMBINATION)
      if (nextOf(now).on.kind === "muted") {
        expect(holdOf(now)).toBeUndefined();
        expect(mutedOf(now)).toBeDefined();
        expect(eventOf(now)).toBeUndefined();
        expect(failureOf(now)).toBeUndefined();
        expect(now.escalations).toEqual([]);
      }
  });

  const event = aRow("no_progress", "member");
  const start = aRow("start_member", "leader");
  const cases: readonly (readonly [string, Said, Wait])[] = [
    ["nothing recorded yet", {}, { kind: "pass" }],
    [
      "an event for its member, no leader running",
      { event, leader: false },
      { kind: "tell", rung: "member", event: "no_progress" },
    ],
    [
      "an event for the leader, none running",
      { event: start, leader: false },
      { kind: "no_leader" },
    ],
    [
      "an event whose re-read GitHub's limit holds",
      { event, limited: true },
      { kind: "rate_limit" },
    ],
    [
      "an act that failed, another event due beside it",
      { failed: failure("read", 1), event: start },
      { kind: "retry", failed: failure("read", 1) },
    ],
    ["its one event muted", { muted: event }, { kind: "muted" }],
    ["its cleanup running", { ending: true }, { kind: "closing" }],
    [
      "a tracking task",
      { task: aTask({ tracking: true }) },
      { kind: "closing" },
    ],
    ["the person's answer", { answers: [answer] }, { kind: "words" }],
    [
      "the person's answer, no leader running",
      { answers: [answer], leader: false },
      { kind: "no_leader" },
    ],
    ["its instruction", { words: [words] }, { kind: "words" }],
    ["a draft not shown", { escalations: [draft] }, { kind: "draft" }],
    [
      "an escalation the screener has to read",
      { escalations: [screening], leader: false },
      { kind: "screening" },
    ],
    [
      "an escalation for a leader, none running",
      { escalations: [leaders], leader: false },
      { kind: "no_leader", screening: true },
    ],
    ["the sessions not read", { sessionsRead: false }, { kind: "sessions" }],
    [
      "background work behind an ended turn",
      { background: true },
      { kind: "background" },
    ],
    ["GitHub's facts not read", { factsRead: false }, { kind: "github" }],
    [
      "GitHub's facts not read, for its limit",
      { factsRead: false, limited: true },
      { kind: "rate_limit" },
    ],
    [
      "its cards not read, an event due",
      { held: { kind: "unread", on: { kind: "github" } }, event },
      { kind: "github" },
    ],
    [
      "a card of it that could not be read",
      {
        held: {
          kind: "unread",
          on: { kind: "retry", failed: failure("read", 1) },
        },
      },
      { kind: "retry", failed: failure("read", 1) },
    ],
  ];
  it.each(cases)("%s", (_name, facts, on) => {
    expect(nextOf(taskMoment(facts))).toEqual({ on, overdue: false });
  });

  it("is overdue at once for a card that keeps failing to be read, and for a leader turn no profile can run, whatever else is due", () => {
    const failed = failure("read", REPORT_AFTER_TRIES);
    expect(
      nextOf(
        taskMoment({ held: { kind: "unread", on: { kind: "retry", failed } } }),
      ),
    ).toEqual({ on: { kind: "retry", failed }, overdue: true });
    expect(
      nextOf(
        taskMoment({
          leaderTurn: "no_profile",
          failed: failure("send", 1),
          event: start,
        }),
      ),
    ).toEqual({ on: { kind: "no_profile" }, overdue: true });
  });

  it("is told to be before the person already, only where nothing else acts", () => {
    const troubles = [
      aTrouble(
        { subject: taskSubject(taskId(1)), kind: "unseen_words", marks: "m" },
        { id: troubleId(7), taskId: taskId(2) },
      ),
    ];
    const next = (facts: Said) =>
      nextOf(taskMoment({ troubles, ...facts })).on.kind;
    expect(next({})).toBe("reported");
    // What keeps failing is this task's own report, whatever stands on another.
    expect(next({ failed: failure("send", REPORT_AFTER_TRIES) })).toBe("retry");
    // A telling due goes on: the report is on something else of the task.
    expect(next({ event })).toBe("tell");
  });
});
