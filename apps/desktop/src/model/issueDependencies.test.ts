import { aNode } from "./ids.testKit.js";
import {
  itemId,
  itemOfId,
  type GitHubItemId,
  type ItemState,
} from "./github.js";
import { taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  planDependencySync,
  type DependencySyncInput,
} from "./issueDependencies.js";

const issue = (repository: string, number: number) =>
  ({ owner: "acme", repository, kind: "issue", number }) as const;
const ISSUE_A = issue("app", 1);
const ISSUE_B = issue("app", 2);
const A = itemId(ISSUE_A);
const B = itemId(ISSUE_B);
const C = itemId(issue("lib", 3));

const blocker = (key: GitHubItemId, state: ItemState) => ({
  ...itemOfId(key)!,
  nodeId: key,
  title: key,
  state,
});
const open = (key: GitHubItemId) => blocker(key, "open");

function input(patch: Partial<DependencySyncInput>): DependencySyncInput {
  return {
    tasks: [
      { id: taskId(1), issue: ISSUE_A },
      { id: taskId(2), issue: ISSUE_B },
      { id: taskId(4) },
    ],
    edges: [],
    github: new Map(),
    synced: [],
    ...patch,
  };
}

describe("the plan's dependencies and GitHub's blocked-by, as one graph", () => {
  it("agrees: recorded as synced, nothing done", () => {
    const plan = planDependencySync(
      input({
        edges: [{ from: aNode("t2"), to: aNode("t1") }],
        github: new Map([[A, [open(B)]]]),
      }),
    );
    expect(plan).toEqual({
      addEdges: [],
      removeEdges: [],
      untrackedBlockers: [],
      writeAdd: [],
      writeRemove: [],
      synced: [{ blocked: A, blocker: B }],
    });
  });

  it("imports dependencies between linked Issues and reports untracked blockers", () => {
    const plan = planDependencySync(
      input({ github: new Map([[A, [open(B), open(C)]]]) }),
    );
    expect(plan.addEdges).toEqual([{ from: aNode("t2"), to: aNode("t1") }]);
    expect(plan.untrackedBlockers).toEqual([
      { kind: "untracked", blocker: C, before: 1 },
    ]);
    expect(plan.synced).toEqual([{ blocked: A, blocker: B }]);
  });

  it("writes DevHub's new one to GitHub", () => {
    const plan = planDependencySync(
      input({
        edges: [{ from: aNode("t2"), to: aNode("t1") }],
        github: new Map([[A, []]]),
      }),
    );
    expect(plan.writeAdd).toEqual([{ blocked: A, blocker: B }]);
    expect(plan.synced).toEqual([{ blocked: A, blocker: B }]);
  });

  it("crosses a removal only for a pair once on both sides", () => {
    const synced = [{ blocked: A, blocker: B }];
    // Taken off in DevHub: off GitHub too.
    expect(
      planDependencySync(input({ github: new Map([[A, [open(B)]]]), synced })),
    ).toMatchObject({ writeRemove: synced, addEdges: [], synced: [] });
    // Taken off on GitHub: the edge goes.
    expect(
      planDependencySync(
        input({
          edges: [{ from: aNode("t2"), to: aNode("t1") }],
          github: new Map([[A, []]]),
          synced,
        }),
      ),
    ).toMatchObject({
      removeEdges: [{ from: aNode("t2"), to: aNode("t1") }],
      writeAdd: [],
      synced: [],
    });
    // Gone on both: forgotten.
    expect(
      planDependencySync(input({ github: new Map([[A, []]]), synced })).synced,
    ).toEqual([]);
  });

  it("imports no closed blocker, judges only what was read in full, and waits on its own writes", () => {
    expect(
      planDependencySync(
        input({ github: new Map([[A, [blocker(C, "closed")]]]) }),
      ),
    ).toMatchObject({ untrackedBlockers: [], addEdges: [], synced: [] });
    // A's list not read: DevHub's edge waits, nothing written.
    expect(
      planDependencySync(
        input({ edges: [{ from: aNode("t2"), to: aNode("t1") }] }),
      ).writeAdd,
    ).toEqual([]);
    expect(
      planDependencySync(
        input({
          edges: [{ from: aNode("t2"), to: aNode("t1") }],
          github: new Map([[A, []]]),
          synced: [{ blocked: A, blocker: B }],
          settling: new Set([A]),
        }),
      ),
    ).toMatchObject({ removeEdges: [], synced: [{ blocked: A, blocker: B }] });
  });

  it("keeps GitHub's pair when the blocker's task is done: a node gone is no removal", () => {
    const plan = planDependencySync(
      input({
        tasks: [{ id: taskId(1), issue: ISSUE_A }],
        github: new Map([[A, [open(B)]]]),
        synced: [{ blocked: A, blocker: B }],
      }),
    );
    expect(plan).toMatchObject({
      writeRemove: [],
      untrackedBlockers: [],
      synced: [{ blocked: A, blocker: B, left: true }],
    });
    // Read again, the pair still on GitHub: not made again, not removed.
    const again = planDependencySync(
      input({
        tasks: [{ id: taskId(1), issue: ISSUE_A }],
        github: new Map([[A, [open(B)]]]),
        synced: plan.synced,
      }),
    );
    expect(again).toMatchObject({
      untrackedBlockers: [],
      addEdges: [],
      writeRemove: [],
      synced: plan.synced,
    });
    // GitHub drops it: forgotten.
    expect(
      planDependencySync(
        input({
          tasks: [{ id: taskId(1), issue: ISSUE_A }],
          github: new Map([[A, []]]),
          synced: plan.synced,
        }),
      ).synced,
    ).toEqual([]);
  });

  it("is still when the plan is applied: running it again does nothing", () => {
    const first = planDependencySync(
      input({
        edges: [{ from: aNode("t2"), to: aNode("t1") }],
        github: new Map([[A, []]]),
      }),
    );
    const again = planDependencySync(
      input({
        edges: [{ from: aNode("t2"), to: aNode("t1") }],
        github: new Map([[A, [open(B)]]]),
        synced: first.synced,
      }),
    );
    expect(again).toMatchObject({
      addEdges: [],
      removeEdges: [],
      writeAdd: [],
      writeRemove: [],
      untrackedBlockers: [],
    });
  });
});
