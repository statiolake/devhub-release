import { agentLane } from "./sidebarOrder.js";
import { aWorkspaceId, anAgentId } from "./ids.testKit.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import { describe, expect, it } from "vitest";
import {
  moveAgent,
  gapBefore,
  moveWorkspace,
  orderWorkspaces,
  placeAgent,
  placeWorkspace,
  placeWorkspaceBelow,
  type EntryOrder,
  type MoveDirection,
} from "./workspaceOrder.js";

interface Row {
  readonly id: WorkspaceId;
  readonly label: string;
  readonly key: string;
  readonly main?: string;
}

const order = (rows: readonly Row[]) =>
  orderWorkspaces(rows, (row) => row.main).map((row) => row.label);

describe("the order workspaces appear in", () => {
  it("keeps a repository's worktrees with it, the repository first", () => {
    expect(
      order([
        { id: aWorkspaceId("1"), label: "zebra", key: "/z", main: "/z" },
        {
          id: aWorkspaceId("2"),
          label: "widget_b",
          key: "/w_b",
          main: "/w",
        },
        { id: aWorkspaceId("3"), label: "widget", key: "/w", main: "/w" },
        { id: aWorkspaceId("4"), label: "alpha", key: "/a", main: "/a" },
        {
          id: aWorkspaceId("5"),
          label: "widget_a",
          key: "/w_a",
          main: "/w",
        },
      ]),
    ).toEqual(["alpha", "widget", "widget_a", "widget_b", "zebra"]);
  });

  it("groups worktrees whose repository is not open, under the first of them", () => {
    expect(
      order([
        { id: aWorkspaceId("1"), label: "zebra", key: "/z", main: "/z" },
        { id: aWorkspaceId("2"), label: "widget_b", key: "/w_b", main: "/w" },
        { id: aWorkspaceId("3"), label: "widget_a", key: "/w_a", main: "/w" },
      ]),
    ).toEqual(["widget_a", "widget_b", "zebra"]);
  });

  it("leaves a workspace whose git could not be read standing alone", () => {
    expect(
      order([
        { id: aWorkspaceId("1"), label: "beta", key: "/b" },
        { id: aWorkspaceId("2"), label: "alpha", key: "/a" },
      ]),
    ).toEqual(["alpha", "beta"]);
  });

  it("sorts names the way a reader reads them, digits and all", () => {
    expect(
      order([
        { id: aWorkspaceId("1"), label: "app-10", key: "/10" },
        { id: aWorkspaceId("2"), label: "app-2", key: "/2" },
      ]),
    ).toEqual(["app-2", "app-10"]);
  });

  it("keeps two independent clones of one repository apart", () => {
    // Same name, different main worktree.
    expect(
      order([
        {
          id: aWorkspaceId("1"),
          label: "widget — b",
          key: "/b/widget",
          main: "/b/widget",
        },
        {
          id: aWorkspaceId("2"),
          label: "widget — a",
          key: "/a/widget",
          main: "/a/widget",
        },
      ]),
    ).toEqual(["widget — a", "widget — b"]);
  });
});

describe("workspaces on other machines", () => {
  it("does not fold two machines' identical paths into one group", () => {
    expect(
      order([
        {
          id: aWorkspaceId("1"),
          label: "api — staging",
          key: "ssh://staging/srv/api",
        },
        {
          id: aWorkspaceId("2"),
          label: "api — build",
          key: "ssh://build/srv/api",
        },
      ]),
    ).toEqual(["api — build", "api — staging"]);
  });

  it("leaves a local folder's grouping exactly where it was", () => {
    expect(
      order([
        { id: aWorkspaceId("1"), label: "widget_a", key: "/w_a", main: "/w" },
        { id: aWorkspaceId("2"), label: "widget", key: "/w", main: "/w" },
        { id: aWorkspaceId("3"), label: "api", key: "ssh://build/srv/api" },
      ]),
    ).toEqual(["api", "widget", "widget_a"]);
  });
});

/**
 * A repository, two of its worktrees, and two unrelated folders: in the
 * automatic order, one group of three between two groups of one.
 */
const TREE: readonly Row[] = [
  { id: aWorkspaceId("z"), label: "zebra", key: "/z", main: "/z" },
  { id: aWorkspaceId("wb"), label: "widget_b", key: "/w_b", main: "/w" },
  { id: aWorkspaceId("w"), label: "widget", key: "/w", main: "/w" },
  { id: aWorkspaceId("a"), label: "alpha", key: "/a", main: "/a" },
  { id: aWorkspaceId("wa"), label: "widget_a", key: "/w_a", main: "/w" },
];

const arranged = (
  explicit: readonly WorkspaceId[],
  rows: readonly Row[] = TREE,
) => orderWorkspaces(rows, (row) => row.main, explicit).map((row) => row.label);

const drawn = (
  explicit: readonly WorkspaceId[] = [],
  rows: readonly Row[] = TREE,
) => orderWorkspaces(rows, (row) => row.main, explicit);

const moved = (
  id: WorkspaceId,
  direction: MoveDirection,
  explicit: readonly WorkspaceId[] = [],
  rows: readonly Row[] = TREE,
) => moveWorkspace(drawn(explicit, rows), (row) => row.main, id, direction);

const labelsOf = (order: EntryOrder | undefined, rows: readonly Row[] = TREE) =>
  order?.map((id) => rows.find((row) => row.id === id)?.label);

describe("the order a person put the rows in", () => {
  it("is the automatic order when nobody has arranged anything", () => {
    expect(arranged([])).toEqual([
      "alpha",
      "widget",
      "widget_a",
      "widget_b",
      "zebra",
    ]);
  });

  it("comes back exactly as it was written down", () => {
    // Every row named, as a state file written after any drag has it.
    expect(
      arranged([
        aWorkspaceId("z"),
        aWorkspaceId("w"),
        aWorkspaceId("wa"),
        aWorkspaceId("wb"),
        aWorkspaceId("a"),
      ]),
    ).toEqual(["zebra", "widget", "widget_a", "widget_b", "alpha"]);
  });

  it("keeps a repository's worktrees with it when the repository moves", () => {
    // Only the two group heads are named, in the other order.
    expect(arranged([aWorkspaceId("w"), aWorkspaceId("a")])).toEqual([
      "widget",
      "widget_a",
      "widget_b",
      "zebra",
      "alpha",
    ]);
  });

  it("cannot be made to take a worktree out of its group", () => {
    // `alpha` between a repository and its worktree, which no gesture can
    // produce and an edited file can.
    expect(
      arranged([
        aWorkspaceId("w"),
        aWorkspaceId("a"),
        aWorkspaceId("wa"),
        aWorkspaceId("wb"),
        aWorkspaceId("z"),
      ]),
    ).toEqual(["widget", "widget_a", "widget_b", "alpha", "zebra"]);
  });

  it("puts the repository at the head of its group whatever the file says", () => {
    expect(
      arranged([
        aWorkspaceId("wb"),
        aWorkspaceId("wa"),
        aWorkspaceId("w"),
        aWorkspaceId("a"),
        aWorkspaceId("z"),
      ]),
    ).toEqual(["widget", "widget_b", "widget_a", "alpha", "zebra"]);
  });

  it("lands a newly opened worktree under its repository, not at the end", () => {
    // `widget` was dragged to the top and `widget_a` opened afterwards.
    expect(
      arranged([
        aWorkspaceId("w"),
        aWorkspaceId("wb"),
        aWorkspaceId("z"),
        aWorkspaceId("a"),
      ]),
    ).toEqual(["widget", "widget_a", "widget_b", "zebra", "alpha"]);
  });

  it("lands a newly opened folder where its name would have put it", () => {
    // `beta` is new.
    const rows = [
      ...TREE,
      { id: aWorkspaceId("b"), label: "beta", key: "/b", main: "/b" },
    ];
    expect(
      arranged(
        [
          aWorkspaceId("z"),
          aWorkspaceId("a"),
          aWorkspaceId("w"),
          aWorkspaceId("wa"),
          aWorkspaceId("wb"),
        ],
        rows,
      ),
    ).toEqual(["zebra", "alpha", "beta", "widget", "widget_a", "widget_b"]);
  });

  it("ignores an id whose workspace is not open", () => {
    // The row was closed.
    expect(
      arranged([
        aWorkspaceId("z"),
        aWorkspaceId("gone"),
        aWorkspaceId("a"),
        aWorkspaceId("w"),
        aWorkspaceId("wa"),
        aWorkspaceId("wb"),
      ]),
    ).toEqual(["zebra", "alpha", "widget", "widget_a", "widget_b"]);
  });
});

describe("moving one row a step", () => {
  it("moves a repository past the next group, worktrees and all", () => {
    expect(labelsOf(moved(aWorkspaceId("w"), 1))).toEqual([
      "alpha",
      "zebra",
      "widget",
      "widget_a",
      "widget_b",
    ]);
  });

  it("moves a repository back past the group above it", () => {
    expect(labelsOf(moved(aWorkspaceId("w"), -1))).toEqual([
      "widget",
      "widget_a",
      "widget_b",
      "alpha",
      "zebra",
    ]);
  });

  it("moves a worktree within its own group", () => {
    expect(labelsOf(moved(aWorkspaceId("wa"), 1))).toEqual([
      "alpha",
      "widget",
      "widget_b",
      "widget_a",
      "zebra",
    ]);
    expect(labelsOf(moved(aWorkspaceId("wb"), -1))).toEqual([
      "alpha",
      "widget",
      "widget_b",
      "widget_a",
      "zebra",
    ]);
  });

  it("will not lift a worktree over its own repository", () => {
    expect(moved(aWorkspaceId("wa"), -1)).toBeUndefined();
  });

  it("will not push a worktree out of the bottom of its group", () => {
    expect(moved(aWorkspaceId("wb"), 1)).toBeUndefined();
  });

  it("is a no-op at either end of the list", () => {
    expect(moved(aWorkspaceId("a"), -1)).toBeUndefined();
    expect(moved(aWorkspaceId("z"), 1)).toBeUndefined();
  });

  it("is a no-op for a row that is not there", () => {
    expect(moved(aWorkspaceId("nobody"), 1)).toBeUndefined();
  });

  it("lets a worktree take the head slot when the repository is not open", () => {
    // Two worktrees and no repository; moved, and moved back.
    const rows: readonly Row[] = [
      { id: aWorkspaceId("wa"), label: "widget_a", key: "/w_a", main: "/w" },
      { id: aWorkspaceId("wb"), label: "widget_b", key: "/w_b", main: "/w" },
      { id: aWorkspaceId("z"), label: "zebra", key: "/z", main: "/z" },
    ];
    const once = moved(aWorkspaceId("wb"), -1, [], rows);
    expect(labelsOf(once, rows)).toEqual(["widget_b", "widget_a", "zebra"]);
    expect(
      labelsOf(
        moveWorkspace(
          drawn(once ?? [], rows),
          (row) => row.main,
          aWorkspaceId("wa"),
          -1,
        ),
        rows,
      ),
    ).toEqual(["widget_a", "widget_b", "zebra"]);
  });

  it("writes down the whole list, so the rest of it stops moving on its own", () => {
    // Renamed afterwards.
    const order = moved(aWorkspaceId("z"), -1);
    expect(order).toEqual(["a", "z", "w", "wa", "wb"]);
    const renamed = TREE.map((row) =>
      row.id === "z" ? { ...row, label: "aardvark" } : row,
    );
    expect(arranged(order ?? [], renamed)).toEqual([
      "alpha",
      "aardvark",
      "widget",
      "widget_a",
      "widget_b",
    ]);
  });
});

describe("dropping a row somewhere", () => {
  const dropped = (id: WorkspaceId, before: WorkspaceId | undefined) =>
    labelsOf(placeWorkspace(drawn(), (row) => row.main, id, gapBefore(before)));

  it("puts a group in front of the group it was dropped on", () => {
    expect(dropped(aWorkspaceId("z"), aWorkspaceId("w"))).toEqual([
      "alpha",
      "zebra",
      "widget",
      "widget_a",
      "widget_b",
    ]);
  });

  it("puts a group last when it was dropped past the end", () => {
    expect(dropped(aWorkspaceId("a"), undefined)).toEqual([
      "widget",
      "widget_a",
      "widget_b",
      "zebra",
      "alpha",
    ]);
  });

  it("refuses a group dropped on something that is not a group head", () => {
    // `widget_a` is a worktree.
    expect(
      placeWorkspace(
        drawn(),
        (row) => row.main,
        aWorkspaceId("z"),
        gapBefore(aWorkspaceId("wa")),
      ),
    ).toBeUndefined();
  });

  it("refuses a worktree dropped outside its own group", () => {
    expect(
      placeWorkspace(
        drawn(),
        (row) => row.main,
        aWorkspaceId("wa"),
        gapBefore(aWorkspaceId("z")),
      ),
    ).toBeUndefined();
    expect(
      placeWorkspace(
        drawn(),
        (row) => row.main,
        aWorkspaceId("wa"),
        gapBefore(aWorkspaceId("w")),
      ),
    ).toBeUndefined();
  });

  it("refuses a drop that would change nothing", () => {
    expect(
      placeWorkspace(drawn(), (row) => row.main, aWorkspaceId("z"), {
        kind: "end",
      }),
    ).toBeUndefined();
    expect(
      placeWorkspace(
        drawn(),
        (row) => row.main,
        aWorkspaceId("z"),
        gapBefore(aWorkspaceId("z")),
      ),
    ).toBeUndefined();
  });
});

describe("a row just opened, below the row the person was in", () => {
  const BETA: Row = {
    id: aWorkspaceId("b"),
    label: "beta",
    key: "/b",
    main: "/b",
  };
  const WIDGET_C: Row = {
    id: aWorkspaceId("wc"),
    label: "widget_c",
    key: "/w_c",
    main: "/w",
  };
  const below = (opened: Row, anchor: WorkspaceId) => {
    const rows = [...TREE, opened];
    return labelsOf(
      placeWorkspaceBelow(
        drawn([], rows),
        (row) => row.main,
        opened.id,
        anchor,
      ),
      rows,
    );
  };

  it("lands directly under a row that is a group of its own", () => {
    expect(below(BETA, aWorkspaceId("z"))).toEqual([
      "alpha",
      "widget",
      "widget_a",
      "widget_b",
      "zebra",
      "beta",
    ]);
  });

  it("lands under the whole group when the row it was opened from is in one", () => {
    // Opened from a worktree.
    expect(below(BETA, aWorkspaceId("wa"))).toEqual([
      "alpha",
      "widget",
      "widget_a",
      "widget_b",
      "beta",
      "zebra",
    ]);
  });

  it("keeps a new worktree with its repository, under the anchor when that is a sibling", () => {
    expect(below(WIDGET_C, aWorkspaceId("wa"))).toEqual([
      "alpha",
      "widget",
      "widget_a",
      "widget_c",
      "widget_b",
      "zebra",
    ]);
    // Opened from somewhere else.
    expect(below(WIDGET_C, aWorkspaceId("z"))).toBeUndefined();
  });

  it("is a no-op where the automatic rule already put it there", () => {
    expect(below(BETA, aWorkspaceId("a"))).toBeUndefined();
  });

  it("is a no-op for an anchor that is not a row", () => {
    expect(below(BETA, aWorkspaceId("nobody"))).toBeUndefined();
    expect(below(BETA, aWorkspaceId("b"))).toBeUndefined();
  });

  it("writes down the whole list, like a drop", () => {
    const rows = [...TREE, BETA];
    const order = placeWorkspaceBelow(
      drawn([], rows),
      (row) => row.main,
      aWorkspaceId("b"),
      aWorkspaceId("z"),
    );
    expect(order).toEqual(["a", "w", "wa", "wb", "z", "b"]);
    expect(arranged(order ?? [], rows)).toEqual(labelsOf(order, rows));
  });
});

describe("the Agents of one workspace", () => {
  const agentIds = [anAgentId("one"), anAgentId("two"), anAgentId("three")];

  it("step one place, and stop at the ends", () => {
    expect(moveAgent(agentIds, agentIds, anAgentId("one"), 1)).toEqual([
      "two",
      "one",
      "three",
    ]);
    expect(moveAgent(agentIds, agentIds, anAgentId("three"), -1)).toEqual([
      "one",
      "three",
      "two",
    ]);
    expect(moveAgent(agentIds, agentIds, anAgentId("one"), -1)).toBeUndefined();
    expect(
      moveAgent(agentIds, agentIds, anAgentId("three"), 1),
    ).toBeUndefined();
    expect(
      moveAgent(agentIds, agentIds, anAgentId("nobody"), 1),
    ).toBeUndefined();
  });

  it("step over the ones drawn with them, not one that stands elsewhere", () => {
    const [mine, orchestrators, other] = agentIds as [
      AgentId,
      AgentId,
      AgentId,
    ];
    const workspace = {
      id: aWorkspaceId("w"),
      agents: [
        { id: mine },
        { id: orchestrators, managed: true },
        { id: other, managed: true, direct: true },
      ],
    };
    const lane = agentLane(workspace, mine, {});
    expect(lane).toEqual([mine, other]);
    expect(moveAgent(agentIds, lane, mine, 1)).toEqual([
      orchestrators,
      other,
      mine,
    ]);
    expect(moveAgent(agentIds, lane, other, 1)).toBeUndefined();
    const alone = agentLane(workspace, orchestrators, {});
    expect(moveAgent(agentIds, alone, orchestrators, 1)).toBeUndefined();
    // The Orchestrator's own Workspace.
    expect(
      agentLane(workspace, mine, {
        orchestratorWorkspaceId: workspace.id,
        orchestratorAgentId: other,
      }),
    ).toEqual([mine, orchestrators]);
  });

  it("drop in front of another, or at the end", () => {
    expect(
      placeAgent(
        agentIds,
        agentIds,
        anAgentId("three"),
        gapBefore(anAgentId("one")),
      ),
    ).toEqual(["three", "one", "two"]);
    expect(
      placeAgent(agentIds, agentIds, anAgentId("one"), { kind: "end" }),
    ).toEqual(["two", "three", "one"]);
    expect(
      placeAgent(
        agentIds,
        agentIds,
        anAgentId("one"),
        gapBefore(anAgentId("two")),
      ),
    ).toBeUndefined();
    expect(
      placeAgent(
        agentIds,
        agentIds,
        anAgentId("one"),
        gapBefore(anAgentId("one")),
      ),
    ).toBeUndefined();
    expect(
      placeAgent(
        agentIds,
        agentIds,
        anAgentId("one"),
        gapBefore(anAgentId("nobody")),
      ),
    ).toBeUndefined();
  });
});
