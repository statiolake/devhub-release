import { describe, expect, it } from "vitest";
import {
  cardClassOf,
  cardRef,
  cardsStateOf,
  cardTreeOf,
  openPrsUnderClosedIssues,
  type CardFacts,
} from "./cardTree.js";
import { cardsHold, taskStateOf, taskStateWords } from "./taskState.js";
import { createTask, linkPull, syncPulls } from "./tasks.js";

const I = (n: number) => `https://github.com/acme/app/issues/${String(n)}`;
const P = (n: number) => `https://github.com/acme/app/pull/${String(n)}`;

describe("a task's card tree", () => {
  it("is its Issue and that Issue's pull requests, nothing else", () => {
    const tree = cardTreeOf(I(1), [P(10), P(20), P(10)]);
    expect(tree.issue).toBe(I(1));
    expect(tree.prs).toEqual([P(10), P(20)]);
    expect(tree.cards).toEqual([I(1), P(10), P(20)]);
    // Only the Issue is judged.
    expect(tree.roots).toEqual([I(1)]);
  });

  it("is empty for a task with no Issue", () => {
    expect(cardTreeOf(undefined, [])).toEqual({
      prs: [],
      cards: [],
      roots: [],
    });
    // A pull request is never a task's Issue.
    expect(cardTreeOf(P(10), []).cards).toEqual([]);
  });

  it("gets its pull requests from syncPulls and task link, and never an Issue later", () => {
    const task = createTask(1, { title: "x", issue: I(1) }, 0);
    const synced = syncPulls(task, [P(10), P(10)], 1);
    expect(synced.pulls).toEqual([P(10)]);
    expect(synced.premiseRev).toBe(task.premiseRev + 1);
    expect(syncPulls(synced, [P(10)], 2)).toBe(synced);
    expect(linkPull(synced, P(11), 3).pulls).toEqual([P(10), P(11)]);
    expect(() => linkPull(synced, I(2), 3)).toThrow(
      /GitHub の pull request の URL ではありません/u,
    );
    const bare = createTask(2, { title: "y" }, 0);
    expect(() => linkPull(bare, P(10), 1)).toThrow(/には Issue がない/u);
    expect(() => syncPulls(bare, [P(10)], 1)).toThrow(
      /には Issue がありません/u,
    );
  });
});

describe("card classes, and the task's state from them", () => {
  const card = (over: Partial<CardFacts> & { lane?: string }): CardFacts => ({
    state: "open",
    projects: [{ project: "acme/7", lane: over.lane ?? "Todo" }],
    ...over,
  });

  it("gives each card exactly one class, closed or workable, by its state alone: no lane and no assignee holds anything", () => {
    expect(cardClassOf(card({ state: "merged", lane: "Blocked" }))).toBe(
      "closed",
    );
    expect(cardClassOf(card({ lane: "Blocked" }))).toBe("workable");
    // A card's facts carry no assignment: someone else's open Issue is
    // workable until a workflow state says otherwise (statiolake/devhub#248).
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
    const base = { done: false, member: false, leader: false, answer: false };
    // The loop's `is_waiting()`: the cards' hold, when they hold it.
    const of = (cards: Parameters<typeof cardsHold>[0]) =>
      taskStateOf({
        ...base,
        ...(cardsHold(cards) ? { waitReason: { kind: "cards", cards } } : {}),
      });
    expect(of(undefined)).toEqual({ kind: "neglected" });
    expect(of({ kind: "none" })).toEqual({ kind: "neglected" });
    expect(of({ kind: "workable" })).toEqual({ kind: "neglected" });
    expect(of({ kind: "closed" })).toEqual({ kind: "neglected" });
    // A hold is a paused workflow state's, said by the state's own name.
    expect(taskStateWords(of({ kind: "held", state: "レビュー中" }))).toBe(
      "待機 (レビュー中)",
    );
    expect(taskStateWords(of({ kind: "held", state: "担当が他の人" }))).toBe(
      "待機 (担当が他の人)",
    );
    expect(taskStateWords(of({ kind: "blocked" }))).toBe("待機 (ブロック中)");
    // Being worked on still wins.
    expect(
      taskStateOf({
        ...base,
        member: true,
        waitReason: { kind: "cards", cards: { kind: "blocked" } },
      }),
    ).toEqual({ kind: "processing" });
  });
});

describe("openPrsUnderClosedIssues", () => {
  const I = "https://github.com/acme/app/issues/1";
  const P = "https://github.com/acme/app/pull/2";
  const Q = "https://github.com/acme/app/pull/3";
  const tree = { issue: I, prs: [P, Q] };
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
