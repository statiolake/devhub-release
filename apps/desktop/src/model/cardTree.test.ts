import { describe, expect, it } from "vitest";
import {
  cardClassOf,
  cardRef,
  cardsStateOf,
  cardTreeOf,
  NO_RELATIONS,
  openPrsUnderClosedIssues,
  type CardFacts,
} from "./cardTree.js";
import { taskStateOf, taskStateWords } from "./taskState.js";
import { createTask, linkTask, unlinkTask } from "./tasks.js";

const I = (n: number) => `https://github.com/acme/app/issues/${String(n)}`;
const P = (n: number) => `https://github.com/acme/app/pull/${String(n)}`;

/** Detected relations, either side's word. */
function detected(
  ...pairs: [string, string][]
): ReadonlyMap<string, readonly string[]> {
  const map = new Map<string, string[]>();
  for (const [a, b] of pairs) map.set(a, [...(map.get(a) ?? []), b]);
  return map;
}

describe("a task's card tree", () => {
  it("puts each Issue's pull requests under it, transitively, and a pull request under no Issue at the top", () => {
    // #1 ← PR 10 (closing), PR 10 also closes #2, #2 ← PR 11 (Development).
    const tree = cardTreeOf(
      [I(1), P(20)],
      NO_RELATIONS,
      detected([P(10), I(1)], [P(10), I(2)], [I(2), P(11)]),
    );
    expect(tree.issues).toEqual([
      { key: I(1), prs: [P(10)] },
      { key: I(2), prs: [P(11)] },
    ]);
    expect(tree.prs).toEqual([P(20)]);
    expect(new Set(tree.laneSet)).toEqual(
      new Set([I(1), I(2), P(10), P(11), P(20)]),
    );
    // Only the roots are judged: the Issues and the top-level pull request.
    expect(tree.roots).toEqual([I(1), I(2), P(20)]);
  });

  it("drops a relation GitHub no longer gives (a disconnect): the pull request leaves the lane set", () => {
    const before = cardTreeOf([I(1)], NO_RELATIONS, detected([I(1), P(10)]));
    expect(before.laneSet).toEqual([I(1), P(10)]);
    const after = cardTreeOf([I(1)], NO_RELATIONS, detected());
    expect(after.laneSet).toEqual([I(1)]);
  });

  it("lets a manual relation win: --under places a pull request under that Issue only, --not-under takes a detected one off", () => {
    const seen = detected([P(10), I(1)], [P(10), I(2)]);
    const under = cardTreeOf(
      [I(1), I(3)],
      { under: [{ pr: P(10), issue: I(3) }], notUnder: [] },
      seen,
    );
    expect(under.issues).toEqual([
      { key: I(1), prs: [] },
      { key: I(3), prs: [P(10)] },
    ]);
    // Its detected relations no longer count: #2 is not reached.
    expect(under.laneSet).not.toContain(I(2));
    const off = cardTreeOf(
      [I(1)],
      { under: [], notUnder: [{ pr: P(10), issue: I(1) }] },
      seen,
    );
    expect(off.laneSet).toEqual([I(1)]);
  });

  it("is set by task link (--under, --not-under, a top-level pull request) and task unlink", () => {
    const task = createTask(1, { title: "x" }, 0);
    const under = linkTask(task, [P(10)], undefined, 1, { under: I(3) });
    expect(under.links).toEqual([P(10), I(3)]);
    expect(under.relations).toEqual({
      under: [{ pr: P(10), issue: I(3) }],
      notUnder: [],
    });
    // A plain link of the pull request takes it back to the top.
    const top = linkTask(under, [P(10)], undefined, 2);
    expect(top.relations).toBeUndefined();
    const detached = linkTask(top, [P(10)], undefined, 3, { notUnder: I(1) });
    expect(detached.relations).toEqual({
      under: [],
      notUnder: [{ pr: P(10), issue: I(1) }],
    });
    const again = linkTask(detached, [P(11)], undefined, 4, { under: I(3) });
    const gone = unlinkTask(again, [P(11)], 5);
    expect(gone.links).not.toContain(P(11));
    expect(gone.relations?.under ?? []).toEqual([]);
    expect(() => linkTask(task, [I(1)], undefined, 1, { under: I(3) })).toThrow(
      /not a pull request/u,
    );
  });
});

describe("card classes, and the task's state from them", () => {
  const lanes = {
    blocked: [{ project: "acme/7", status: "Blocked" }],
    quiet: [{ project: "acme/7", status: "ほぼ完了" }],
  };
  const card = (over: Partial<CardFacts> & { lane?: string }): CardFacts => ({
    state: "open",
    assignedToMe: true,
    projects: [{ project: "acme/7", lane: over.lane ?? "Todo" }],
    ...over,
  });

  it("gives each card exactly one class: closed, blocked, parked, not mine, workable", () => {
    expect(cardClassOf(card({ state: "merged", lane: "Blocked" }), lanes)).toBe(
      "closed",
    );
    expect(
      cardClassOf(card({ lane: "Blocked", assignedToMe: false }), lanes),
    ).toBe("blocked");
    expect(cardClassOf(card({ lane: "ほぼ完了" }), lanes)).toBe("parked");
    expect(cardClassOf(card({ assignedToMe: false }), lanes)).toBe("not_mine");
    expect(cardClassOf(card({}), lanes)).toBe("workable");
    expect(cardClassOf(undefined, lanes)).toBeUndefined();
  });

  it("reads every row: blocked, workable, no cards, held", () => {
    expect(cardsStateOf(["blocked", "closed"])).toEqual({ kind: "blocked" });
    expect(cardsStateOf(["blocked", "workable"])).toEqual({ kind: "workable" });
    expect(cardsStateOf(["parked", undefined])).toEqual({ kind: "unknown" });
    expect(cardsStateOf(["workable", undefined])).toEqual({ kind: "workable" });
    expect(cardsStateOf(["blocked", undefined])).toEqual({ kind: "unknown" });
    expect(cardsStateOf([])).toEqual({ kind: "none" });
    expect(cardsStateOf(["parked", "not_mine", "closed"])).toEqual({
      kind: "held",
      why: ["parked", "not_mine"],
    });
    // Every card closed is no hold: the task is driven toward Done.
    expect(cardsStateOf(["closed", "closed"])).toEqual({ kind: "closed" });
    expect(cardsStateOf(["blocked", "parked"])).toEqual({
      kind: "held",
      why: ["parked"],
    });
  });

  it("makes a held or blocked task 待機 with its reason, and leaves a task with no cards as it was", () => {
    const base = {
      done: false,
      atWork: false,
      handling: false,
      answer: false,
      waiting: false,
    };
    expect(taskStateOf(base)).toEqual({ kind: "neglected" });
    expect(taskStateOf({ ...base, cards: { kind: "none" } })).toEqual({
      kind: "neglected",
    });
    expect(taskStateOf({ ...base, cards: { kind: "workable" } })).toEqual({
      kind: "neglected",
    });
    expect(taskStateOf({ ...base, cards: { kind: "closed" } })).toEqual({
      kind: "neglected",
    });
    const parked = taskStateOf({
      ...base,
      cards: { kind: "held", why: ["parked"] },
    });
    expect(taskStateWords(parked)).toBe("待機 (寝かせ中)");
    expect(
      taskStateWords(
        taskStateOf({ ...base, cards: { kind: "held", why: ["not_mine"] } }),
      ),
    ).toBe("待機 (担当が他の人)");
    expect(
      taskStateWords(taskStateOf({ ...base, cards: { kind: "blocked" } })),
    ).toBe("待機 (ブロック中)");
    // Being worked on still wins.
    expect(
      taskStateOf({ ...base, atWork: true, cards: { kind: "blocked" } }),
    ).toEqual({ kind: "processing" });
  });
});

describe("openPrsUnderClosedIssues", () => {
  const I = "https://github.com/acme/app/issues/1";
  const P = "https://github.com/acme/app/pull/2";
  const Q = "https://github.com/acme/app/pull/3";
  const tree = { issues: [{ key: I, prs: [P, Q] }] };
  it("gives the open pull requests under a closed Issue only", () => {
    const states: Record<string, "open" | "closed" | "merged"> = {
      [I]: "closed",
      [P]: "open",
      [Q]: "merged",
    };
    expect(openPrsUnderClosedIssues(tree, (key) => states[key])).toEqual([
      { pr: P, issue: I },
    ]);
    expect(openPrsUnderClosedIssues(tree, () => "open")).toEqual([]);
    expect(openPrsUnderClosedIssues(tree, () => undefined)).toEqual([]);
    expect(cardRef(P)).toBe("acme/app#2");
  });
});
