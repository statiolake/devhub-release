import { itemAt, knownItem } from "./github.testKit.js";
import { linkName, type KnownItem, linkId } from "./github.js";
import { taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  cardClassOf,
  cardsStateOf,
  cardTreeOf,
  openPrsUnderClosedIssues,
  type CardsState,
} from "./cardTree.js";
import { taskMoment } from "./taskMoment.testKit.js";
import { taskStateOf, taskStateWords } from "./taskState.js";
import { checkPullUrl, createTask, linkPull, syncPulls } from "./tasks.js";

const I = (n: number) => `https://github.com/acme/app/issues/${String(n)}`;
const P = (n: number) => `https://github.com/acme/app/pull/${String(n)}`;

const made = (issue: string | undefined) =>
  createTask(
    taskId(1),
    { title: "x", ...(issue === undefined ? {} : { issue: itemAt(issue) }) },
    0,
  );

describe("a task's card tree", () => {
  it("is its Issue and that Issue's pull requests, nothing else", () => {
    const tree = cardTreeOf({
      ...made(I(1)),
      pulls: [itemAt(P(10)), itemAt(P(20))],
    });
    expect(tree.issue).toBe(I(1));
    expect(tree.prs).toEqual([P(10), P(20)].map(linkId));
    expect(tree.cards).toEqual([I(1), P(10), P(20)].map(linkId));
    // Only the Issue is judged.
    expect(tree.roots).toEqual([I(1)]);
  });

  it("is empty for a task with no Issue", () => {
    expect(cardTreeOf(made(undefined))).toEqual({
      prs: [],
      cards: [],
      roots: [],
    });
  });

  it("gets its pull requests from syncPulls and task link, and never an Issue later", () => {
    const task = createTask(taskId(1), { title: "x", issue: itemAt(I(1)) }, 0);
    const synced = syncPulls(task, [itemAt(P(10)), itemAt(P(10))], 1);
    expect(synced.pulls).toEqual([itemAt(P(10))]);
    expect(synced.premiseRev).toBe(task.premiseRev + 1);
    expect(syncPulls(synced, [itemAt(P(10))], 2)).toBe(synced);
    expect(linkPull(synced, itemAt(P(11)), 3).pulls).toEqual(
      [P(10), P(11)].map(itemAt),
    );
    expect(() => checkPullUrl(I(2))).toThrow(
      /GitHub の pull request の URL ではありません/u,
    );
    const bare = createTask(taskId(2), { title: "y" }, 0);
    expect(() => linkPull(bare, itemAt(P(10)), 1)).toThrow(
      /には Issue がない/u,
    );
    expect(() => syncPulls(bare, [itemAt(P(10))], 1)).toThrow(
      /には Issue がありません/u,
    );
  });
});

describe("card classes, and the task's state from them", () => {
  const card = (over: Partial<KnownItem> & { lane?: string }): KnownItem => {
    const { lane = "Todo", ...rest } = over;
    return knownItem(I(1), { boards: [{ ref: "acme/7", lane }], ...rest });
  };

  it("gives each card exactly one class, closed or workable, by its state alone: no lane and no assignee holds anything", () => {
    expect(cardClassOf(card({ state: "merged", lane: "Blocked" }))).toBe(
      "closed",
    );
    expect(cardClassOf(card({ lane: "Blocked" }))).toBe("workable");
    // A card's facts carry no assignment: someone else's open Issue is
    // workable until a workflow state says otherwise.
    expect(
      cardClassOf({
        ...card({}),
        ...{ assignedToMe: false, assignees: ["bob"] },
      }),
    ).toBe("workable");
    expect(cardClassOf(card({ lane: "ほぼ完了" }))).toBe("workable");
    expect(cardClassOf(card({}))).toBe("workable");
    expect(cardClassOf(undefined)).toBeUndefined();
  });

  it("reads every row: workable, unknown, no cards, closed — never a hold", () => {
    expect(cardsStateOf(["closed", "workable"])).toEqual({
      kind: "workable",
    });
    expect(cardsStateOf(["closed", undefined])).toEqual({ kind: "unknown" });
    expect(cardsStateOf(["workable", undefined])).toEqual({ kind: "workable" });
    expect(cardsStateOf([])).toEqual({ kind: "none" });
    // Every card closed is no hold: the task is driven toward Done.
    expect(cardsStateOf(["closed", "closed"])).toEqual({ kind: "closed" });
  });

  it("makes a held or blocked task 待機 with its reason, and leaves a task with no cards as it was", () => {
    // The loop's `is_waiting()`: the cards' hold, when they hold it.
    const of = (cards: CardsState) =>
      taskStateWords(taskStateOf(taskMoment({ cards })));
    const alone = taskStateWords(taskStateOf(taskMoment()));
    for (const kind of ["none", "workable", "closed"] as const)
      expect(of({ kind })).toBe(alone);
    // A hold is a paused workflow state's, said by the state's own name.
    expect(of({ kind: "held", state: "レビュー中" })).toBe("待機 (レビュー中)");
    expect(of({ kind: "blocked" })).toBe("待機 (ブロック中)");
  });
});

describe("openPrsUnderClosedIssues", () => {
  const I = linkId("https://github.com/acme/app/issues/1");
  const P = linkId("https://github.com/acme/app/pull/2");
  const Q = linkId("https://github.com/acme/app/pull/3");
  const tree = { issue: I, prs: [P, Q] };
  it("gives the open pull requests under a closed Issue only", () => {
    const states: Record<string, "open" | "closed" | "merged"> = {
      [I]: "closed",
      [P]: "open",
      [Q]: "merged",
    };
    expect(openPrsUnderClosedIssues(tree, (key) => states[key])).toEqual([
      { card: P, issue: I },
    ]);
    expect(openPrsUnderClosedIssues(tree, () => "open")).toEqual([]);
    expect(openPrsUnderClosedIssues(tree, () => undefined)).toEqual([]);
    expect(linkName(P)).toBe("acme/app#2");
  });
});
