import { describe, expect, it } from "vitest";
import {
  linkCheckLine,
  linkCheckOutcome,
  withOneIssuePerTask,
  type CheckedCard,
} from "./oneIssuePerTask.js";
import { TASKS_FILE_VERSION, tasksFromJson } from "./tasks.js";

const I1 = "https://github.com/acme/app/issues/1";
const I2 = "https://github.com/acme/app/issues/2";
const I3 = "https://github.com/acme/tracker/issues/3";
const P1 = "https://github.com/acme/app/pull/10";
const P2 = "https://github.com/acme/app/pull/20";

/** A task as a file from before one controlling Issue kept it. */
function task(id: number, patch: Record<string, unknown> = {}) {
  return {
    id,
    title: `T${String(id)}`,
    rev: 1,
    premiseRev: 1,
    agents: [],
    createdAt: 1,
    updatedAt: 1,
    priority: 10 - id,
    ...patch,
  };
}

/** The file as read (`parsed`) and as `tasksFromJson` reads it. */
function stored(
  tasks: Record<string, unknown>[],
  edges: { from: string; to: string }[] = [],
) {
  const parsed = {
    version: TASKS_FILE_VERSION,
    nextTask: Math.max(...tasks.map((one) => one["id"] as number)) + 1,
    nextEscalation: 1,
    tasks,
    escalations: [],
    gates: [],
    nextGate: 1,
    edges,
  };
  return { parsed, file: tasksFromJson(parsed) };
}

describe("one controlling Issue per task, on load", () => {
  it("splits a task linking several Issues: the first stays, each other gets a task with its pull requests, place and priority", () => {
    const { parsed, file } = stored(
      [
        task(1, {
          title: "まとめ",
          links: [I1, P1, I2, P2, I3],
          linkLabels: { [P2]: "fix" },
          relations: { under: [{ pr: P2, issue: I2 }], notUnder: [] },
          agents: [{ agentId: "a", name: "a", sessions: [], boundAt: 1 }],
          scope: ["src"],
          deadline: { at: 100, setAt: 1, weight0: 1 },
        }),
        task(2),
        task(3),
      ],
      [
        { from: "t2", to: "t1" },
        { from: "t1", to: "t3" },
      ],
    );
    const { file: after, notices } = withOneIssuePerTask(parsed, file, 50);
    const byId = new Map(after.tasks.map((one) => [one.id, one]));
    expect(byId.get(1)).toMatchObject({ issue: I1, pulls: [P1], rev: 2 });
    expect(byId.get(1)!.agents).toHaveLength(1);
    expect(byId.get(1)).not.toHaveProperty("relations");
    expect(byId.get(4)).toMatchObject({
      title: "まとめ (acme/app#2)",
      issue: I2,
      pulls: [P2],
      agents: [],
      deadline: { at: 100 },
    });
    expect(byId.get(4)).not.toHaveProperty("scope");
    expect(byId.get(4)).not.toHaveProperty("linkLabels");
    expect(byId.get(5)).toMatchObject({
      title: "まとめ (acme/tracker#3)",
      issue: I3,
      pulls: [],
    });
    // Just below %1, in order, above %2.
    const p = (id: number) => byId.get(id)!.priority!;
    expect(p(1)).toBeGreaterThan(p(4));
    expect(p(4)).toBeGreaterThan(p(5));
    expect(p(5)).toBeGreaterThan(p(2));
    // Its place in the plan copied: after what %1 is after, before what is after %1.
    expect(after.edges).toEqual(
      expect.arrayContaining([
        { from: "t2", to: "t4" },
        { from: "t4", to: "t3" },
        { from: "t2", to: "t5" },
        { from: "t5", to: "t3" },
      ]),
    );
    expect(after.nextTask).toBe(6);
    // Every pull request waits for GitHub to say it is its Issue's.
    expect(after.linkChecks).toEqual([
      { task: 1, pulls: [P1] },
      { task: 4, pulls: [P2] },
    ]);
    expect(notices).toEqual([
      "- %1「まとめ」: リンクのラベルを外した (1 件)",
      "- %1「まとめ」: acme/app#1 のまま。%4 に acme/app#2、%5 に acme/tracker#3 (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下)",
    ]);
    expect(
      (after.standings ?? [])
        .filter((one) => one.kind === "links_changed")
        .map((one) => one.text),
    ).toEqual(notices);
    // Idempotent: a file converted keeps no links the old way.
    const again = JSON.parse(JSON.stringify(after)) as unknown;
    expect(withOneIssuePerTask(again, after, 60)).toEqual({
      file: after,
      notices: [],
    });
  });

  it("drops what is not a GitHub Issue or pull request, and gives a PR-only task no pull request until GitHub says its Issue", () => {
    const { parsed, file } = stored([
      task(1, { links: ["https://example.com/doc", P1] }),
      task(2, { links: [I1], done: { at: 5 } }),
    ]);
    const { file: after, notices } = withOneIssuePerTask(parsed, file, 50);
    expect(after.tasks[0]).toMatchObject({ pulls: [] });
    expect(after.tasks[0]).not.toHaveProperty("issue");
    expect(after.linkChecks).toEqual([{ task: 1, pulls: [P1] }]);
    expect(notices[0]).toBe(
      "- %1「T1」: GitHub の Issue・PR でないリンクを外した: https://example.com/doc",
    );
    expect(notices[1]).toMatch(/Issue がなく PR だけ \(acme\/app#10\)/u);
    // A done task keeps its Issue, and nothing is checked for it.
    expect(after.tasks.find((one) => one.id === 2)).toMatchObject({
      issue: I1,
      pulls: [],
    });
  });

  it("leaves a file from after it as it is", () => {
    const { parsed, file } = stored([task(1, { issue: I1, pulls: [P1] })]);
    expect(withOneIssuePerTask(parsed, file, 5)).toEqual({ file, notices: [] });
  });
});

describe("a link check, once GitHub is read", () => {
  const read =
    (facts: Record<string, CheckedCard>) =>
    (key: string): CheckedCard | undefined =>
      facts[key];
  const free = () => false;

  it("waits while a card is unread or its relations are not known in full", () => {
    const check = { task: 1, pulls: [P1] };
    expect(linkCheckOutcome(check, undefined, read({}), free)).toEqual({
      kind: "wait",
    });
    expect(
      linkCheckOutcome(
        check,
        undefined,
        read({ [P1]: { related: undefined } }),
        free,
      ),
    ).toEqual({ kind: "wait" });
    expect(
      linkCheckOutcome(check, I1, read({ [P1]: { related: [] } }), free),
    ).toEqual({ kind: "wait" });
  });

  it("gives a PR-only task the pull request's single closing Issue", () => {
    const outcome = linkCheckOutcome(
      { task: 1, pulls: [P1, P2] },
      undefined,
      read({ [P1]: { related: [I1] }, [P2]: { related: [] } }),
      free,
    );
    expect(outcome).toEqual({
      kind: "issue",
      issue: I1,
      kept: [P1],
      dropped: [P2],
    });
    expect(linkCheckLine({ id: 1, title: "A" }, outcome as never)).toBe(
      "- %1「A」: PR が閉じる Issue acme/app#1 をこのタスクの Issue にした (PR acme/app#10)。acme/app#20 を外した (この Issue と GitHub 上の関係がない)",
    );
  });

  it("drops a PR-only task's pull requests with no single closing Issue, or one another task has", () => {
    expect(
      linkCheckOutcome(
        { task: 1, pulls: [P1] },
        undefined,
        read({ [P1]: { related: [] } }),
        free,
      ),
    ).toEqual({ kind: "none", dropped: [P1], issues: [] });
    expect(
      linkCheckOutcome(
        { task: 1, pulls: [P1, P2] },
        undefined,
        read({ [P1]: { related: [I1] }, [P2]: { related: [I2] } }),
        free,
      ),
    ).toEqual({ kind: "none", dropped: [P1, P2], issues: [I1, I2] });
    const taken = linkCheckOutcome(
      { task: 1, pulls: [P1] },
      undefined,
      read({ [P1]: { related: [I1] } }),
      (issue) => issue === I1,
    );
    expect(taken).toEqual({ kind: "none", dropped: [P1], issues: [I1] });
    expect(linkCheckLine({ id: 1, title: "A" }, taken as never)).toMatch(
      /PR acme\/app#10 を外した: 閉じる Issue が 1 つに決まらない、または別のタスクのもの/u,
    );
  });

  it("keeps a task's pull requests either side relates to its Issue, and drops the rest", () => {
    const outcome = linkCheckOutcome(
      { task: 1, pulls: [P1, P2] },
      I1,
      read({
        [I1]: { related: [] },
        [P1]: { related: [I1] },
        [P2]: { related: [I2] },
      }),
      free,
    );
    expect(outcome).toEqual({ kind: "pulls", kept: [P1], dropped: [P2] });
    expect(
      linkCheckOutcome(
        { task: 1, pulls: [P2] },
        I1,
        read({ [I1]: { related: [P2] }, [P2]: { related: [] } }),
        free,
      ),
    ).toEqual({ kind: "pulls", kept: [P2], dropped: [] });
    // Nothing dropped: nothing to tell.
    expect(
      linkCheckLine(
        { id: 1, title: "A" },
        { kind: "pulls", kept: [P1], dropped: [] },
      ),
    ).toBeUndefined();
  });
});
