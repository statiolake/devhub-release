import { aFailedAct } from "./failedAct.testKit.js";
import { taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  ACT_WORDS,
  isTaskAct,
  REPORT_AFTER_TRIES,
  type FailedAct,
  type TaskAct,
} from "./failedAct.js";
import { ROW_RULES, type Rung } from "./row.js";
import { holdsNothing } from "./troubles.js";
import {
  workflowStepWords,
  causeCondition,
  causeOf,
  causeReported,
  failedActIn,
  isStep,
  stepRule,
  waitMarks,
  waitWords,
  type Cause,
  type NextStep,
  type Wait,
} from "./wait.js";
import { CAUSES, STEPS } from "./wait.testKit.js";

const failed = (act: TaskAct, card?: string): FailedAct =>
  aFailedAct({
    act,
    reason: { message: "HTTP 502", shown: "502" },
    tries: REPORT_AFTER_TRIES,
    ...(card === undefined ? {} : { card }),
  });
const retry = (act: TaskAct, card?: string): Wait => ({
  kind: "retry",
  failed: failed(act, card),
});

const ACTS: readonly TaskAct[] = Object.keys(ACT_WORDS).filter(isTaskAct);

describe("the marks of a wait", () => {
  it("tell every step, act and cause from another", () => {
    const all: readonly Wait[] = [
      ...STEPS.filter((one) => causeOf(one, true) === undefined),
      ...ACTS.map((act) => retry(act)),
      ...CAUSES,
    ];
    expect(new Set(all.map(waitMarks)).size).toBe(all.length);
  });

  it("give back the act that keeps failing, and none of a step that stood", () => {
    for (const act of ACTS)
      expect(failedActIn(waitMarks(retry(act)))).toBe(act);
    for (const step of STEPS)
      expect(failedActIn(waitMarks(step))).toBeUndefined();
    expect(failedActIn("failed something_else")).toBeUndefined();
  });

  it.each(CAUSES)(
    "$kind: is known again by its condition, which holds no task, and is no other report's",
    (cause) => {
      const condition = causeCondition(cause);
      expect(causeReported(condition)).toEqual(cause);
      expect(holdsNothing({ condition }, taskId(3))).toBe(true);
      expect(
        causeReported({ ...condition, kind: "unseen_words" }),
      ).toBeUndefined();
      expect(causeReported({ ...condition, marks: "another" })).toBeUndefined();
    },
  );
});

describe("the cause a wait shares", () => {
  it.each(ACTS)(
    "%s keeps failing: the cause it shares, else its own",
    (act) => {
      for (const leader of [true, false]) {
        const shared: Partial<Record<TaskAct, Cause>> = {
          words: { kind: "no_leader" },
          read: { kind: "github" },
          ...(leader ? {} : { leader_turn: { kind: "no_leader" } }),
        };
        expect(causeOf(retry(act), leader)).toEqual(shared[act]);
      }
    },
  );

  it("is the card itself where GitHub answers that it is not there", () => {
    expect(causeOf(retry("read", "example/app#7"), true)).toEqual({
      kind: "card",
      key: "example/app#7",
    });
  });

  it("of a step is the leader's or GitHub's; a telling nobody took is the task's own", () => {
    const shared: Partial<Record<NextStep["kind"], Cause["kind"]>> = {
      no_leader: "no_leader",
      github: "github",
      rate_limit: "github",
    };
    for (const step of STEPS)
      expect(causeOf(step, true)?.kind).toBe(shared[step.kind]);
  });
});

describe("a wait in words", () => {
  it("names what is told and to whom", () => {
    for (const [rung, who] of [
      ["member", "メンバー"],
      ["leader", "リーダー"],
      ["master", "マスター"],
    ] as const satisfies readonly (readonly [Rung, string])[]) {
      const on: NextStep = { kind: "tell", rung, event: "start_member" };
      const { title } = ROW_RULES.start_member;
      expect(waitWords(on)).toBe(`「${title}」を${who}に伝える`);
      expect(stepRule(on).stuck).toBe(`「${title}」を${who}に伝えられない`);
    }
  });

  it("says each step differently, and each stands within a bound", () => {
    expect(new Set(STEPS.map(waitWords)).size).toBe(STEPS.length);
    for (const step of STEPS) {
      expect(isStep(step)).toBe(true);
      expect(stepRule(step).limit).toBeGreaterThan(0);
    }
  });
});

it("says apart a step not decided because none fits, several fit or it is not read, each with what decides it", () => {
  const reading = { kind: "github" } as const;
  const said = [
    workflowStepWords({ kind: "unmatched" }, reading, "message"),
    workflowStepWords(
      {
        kind: "ambiguous",
        candidates: [
          { name: "計画", when: [] },
          { name: "実装", when: [] },
        ],
      },
      reading,
      "message",
    ),
    workflowStepWords({ kind: "notRead" }, reading, "message"),
  ];
  expect(said).toEqual([
    expect.stringMatching(/^どの工程にも当てはまらない。GitHub で/u),
    expect.stringMatching(
      /^複数の工程に当てはまる \(計画 \/ 実装\)。.*GitHub で/u,
    ),
    "GitHub から読み込み中。読めれば決まるので待つ",
  ]);
});
