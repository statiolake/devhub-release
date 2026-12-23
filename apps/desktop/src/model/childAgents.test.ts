/**
 * An Agent shown in another's conversation (`AppModel.parentOf`): it has that
 * one place. It opens nothing, is selected as its parent, is listed nowhere
 * else, and what it asks is its parent's to show.
 */

import { aPageId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import { listedAgents, tabOrder } from "./sidebarOrder.js";
import { type AppSnapshotWire } from "../ipc/appShell.js";
import { AgentProfile } from "./agentProfile.js";
import { agentId, agentProfileId, workspaceId, type AgentId } from "./ids.js";
import { addRunningAgent } from "./agents.testKit.js";
import { allPanes } from "./layoutShape.js";
import { pageHeld } from "./pageKinds.js";
import { split } from "./layoutTree.js";
import { ownSessionMeta, resumedMeta } from "./ownSessions.js";
import { hydrateModel } from "./stateProjection.js";
import type { AppModel } from "./appModel.js";
import {
  localWorkspace,
  scratchModel,
  scratchWorkspace,
} from "./workspaces.testKit.js";
import { snapshotWire } from "./wire.js";
import { stateFromSnapshot } from "./state.testKit.js";

const ROOT = "/src/orchestrator";
const WS = workspaceId("550e8400-e29b-41d4-a716-4466554400d0");
const APP = workspaceId("550e8400-e29b-41d4-a716-4466554400d1");
const LEADER = agentId("550e8400-e29b-41d4-a716-4466554400e0");
const FORK = agentId("550e8400-e29b-41d4-a716-4466554400e1");
const MEMBER = agentId("550e8400-e29b-41d4-a716-4466554400e2");
const NEXT = agentId("550e8400-e29b-41d4-a716-4466554400e3");

const claude = AgentProfile.create(
  agentProfileId("claude"),
  "Claude",
  "claude",
  "claude",
);

/** The Orchestrator's Workspace open with its leader, and one more. */
function withLeader(): AppModel {
  const model = scratchModel();
  model.addWorkspace(localWorkspace(ROOT, WS));
  model.addWorkspace(localWorkspace("/src/app", APP));
  model.setOrchestratorRoot(ROOT);
  addRunningAgent(model, WS, LEADER, claude, "none");
  model.setOrchestratorAgent(LEADER);
  return model;
}

function addFork(model: AppModel, parent: string | undefined = LEADER): void {
  addRunningAgent(
    model,
    WS,
    FORK,
    claude,
    "none",
    undefined,
    undefined,
    ownSessionMeta("delivery", parent),
  );
}

/** The Agents with a pane, wherever it is. */
function placed(model: AppModel): readonly string[] {
  return model
    .snapshot()
    .workspaces.flatMap((workspace) =>
      workspace.terminalLayout === undefined
        ? []
        : allPanes(workspace.terminalLayout),
    )
    .flatMap((pane) => {
      const page = pane.of === "agent" ? pageHeld(pane) : undefined;
      return page === undefined ? [] : [page];
    });
}

const parentOf = (model: AppModel, id: AgentId) =>
  model
    .snapshot()
    .workspaces.flatMap((one) => one.agents)
    .find((one) => one.id === id)?.parent;

const wire = (model: AppModel): AppSnapshotWire =>
  snapshotWire(
    model.snapshot(),
    "ready",
    () => undefined,
    () => undefined,
    () => false,
  );

describe("an Agent shown in its parent's conversation", () => {
  it("opens no tab when it starts, and the selection stays where it was", () => {
    const model = withLeader();
    const before = model.selection;
    const tabs = model.snapshot().workspaces.map((one) => one.terminalLayout);
    addFork(model);
    expect(parentOf(model, FORK)).toBe(LEADER);
    expect(placed(model)).not.toContain(FORK);
    expect(
      model.snapshot().workspaces.map((one) => one.terminalLayout),
    ).toEqual(tabs);
    expect(model.selection).toEqual(before);
  });

  it("opens none while it is being launched, as an Agent of the person's does", () => {
    const model = withLeader();
    model.addAgent(
      WS,
      FORK,
      claude,
      "none",
      undefined,
      undefined,
      ownSessionMeta("delivery", LEADER),
    );
    expect(model.agent(FORK)?.launch?.kind).toBe("under_way");
    expect(parentOf(model, FORK)).toBe(LEADER);
    expect(placed(model)).not.toContain(FORK);
  });

  it("opens none as it works, asks or ends either, and owes no look of its own", () => {
    const model = withLeader();
    addFork(model);
    for (const status of ["working", "waiting", "working", "idle"] as const)
      model.setAgentStatus(FORK, status);
    expect(placed(model)).not.toContain(FORK);
    expect(model.agent(FORK)?.unread).toBeUndefined();
    model.agentExited(FORK);
    expect(model.agent(FORK)).toBeUndefined();
  });

  it("is selected as its parent, however it is asked for", () => {
    const model = withLeader();
    addFork(model);
    model.selectContext({ kind: "agent", agentId: FORK });
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
    expect(placed(model)).not.toContain(FORK);
    // Shown in an Agent that is not the orchestrator: that Agent's own pane.
    model.setOrchestratorAgent(undefined);
    model.selectContext({ kind: "agent", agentId: FORK });
    expect(model.selection.context).toEqual({ kind: "agent", agentId: LEADER });
    expect(placed(model)).not.toContain(FORK);
  });

  it("is listed nowhere of its own: not among the rows a chord or a close walks", () => {
    const model = withLeader();
    addFork(model);
    const workspace = wire(model).workspaces.find((one) => one.id === WS)!;
    expect(listedAgents(workspace.agents).map((one) => one.id)).toEqual([
      LEADER,
    ]);
    expect(tabOrder([workspace])).toEqual([
      { kind: "workspace", workspaceId: WS },
      { kind: "agent", agentId: LEADER },
    ]);
  });

  it("has no row to arrange: an order names the others, and it goes last", () => {
    const model = withLeader();
    addFork(model);
    addRunningAgent(model, WS, MEMBER, claude, "none");
    model.setAgentOrder(WS, [MEMBER, LEADER]);
    expect(model.workspace(WS)?.agents.map((one) => one.id)).toEqual([
      MEMBER,
      LEADER,
      FORK,
    ]);
  });

  it("is drawn on its parent's mark: work in the background, and a question as the parent's own", () => {
    const model = withLeader();
    addFork(model);
    const leader = () =>
      wire(model)
        .workspaces.flatMap((one) => one.agents)
        .find((one) => one.id === LEADER)?.drawn.status;
    model.setAgentStatus(LEADER, "idle");
    model.setAgentStatus(FORK, "working");
    expect(leader()).toBe("background");
    model.setAgentStatus(FORK, "waiting");
    expect(leader()).toBe("waiting");
    // What the model holds of the parent is the parent's alone.
    expect(model.agent(LEADER)?.status).toBe("idle");
    model.setAgentStatus(FORK, "idle");
    expect(leader()).toBe("idle");
  });

  it("goes to the leader there is now when the one it was started for is gone", () => {
    const model = withLeader();
    addFork(model);
    addRunningAgent(model, WS, NEXT, claude, "none");
    model.setOrchestratorAgent(NEXT);
    // The one it was started for is still there.
    expect(parentOf(model, FORK)).toBe(LEADER);
    model.agentExited(LEADER);
    expect(parentOf(model, FORK)).toBe(NEXT);
    expect(placed(model)).not.toContain(FORK);
  });

  it("with no leader anywhere, is an Agent of its own that opens nothing until it is chosen, and goes in the next leader's", () => {
    const model = withLeader();
    model.agentExited(LEADER);
    addFork(model, undefined);
    expect(parentOf(model, FORK)).toBeUndefined();
    expect(placed(model)).not.toContain(FORK);
    model.selectContext({ kind: "agent", agentId: FORK });
    expect(placed(model)).toContain(FORK);
    addRunningAgent(model, WS, NEXT, claude, "none");
    model.setOrchestratorAgent(NEXT);
    expect(parentOf(model, FORK)).toBe(NEXT);
    expect(placed(model)).not.toContain(FORK);
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
  });
});

describe("Back and Forward over an Agent now shown in its parent's conversation", () => {
  /** FORK in a tab of its own beside a terminal, gone to; then a leader takes it in. */
  function takenIn(before: (model: AppModel) => void = () => undefined) {
    const model = withLeader();
    model.agentExited(LEADER);
    addFork(model);
    model.selectContext({ kind: "agent", agentId: FORK }, "explicit");
    const layout = model.terminalLayout(WS)!;
    const pane = allPanes(layout).find((one) => pageHeld(one) === FORK)!.id;
    model.setTerminalLayout(
      WS,
      split(
        layout,
        pane,
        "right",
        { id: aPageId("rterm0001"), of: "terminal" },
        { focus: false },
      ),
    );
    before(model);
    addRunningAgent(model, WS, NEXT, claude, "none");
    model.setOrchestratorAgent(NEXT);
    expect(parentOf(model, FORK)).toBe(NEXT);
    // The tab it was in is still there, with the terminal.
    expect(allPanes(model.terminalLayout(WS)!).map((one) => one.id)).toContain(
      "rterm0001",
    );
    model.selectContext({ kind: "workspace", workspaceId: APP }, "explicit");
    return model;
  }

  it("passes over it, both ways", () => {
    const model = takenIn();
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: model.scratchWorkspaceId,
    });
    expect(model.canNavigate("back")).toBe(false);
    expect(model.navigateHistory("forward")).toBe(true);
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: APP,
    });
  });

  it("has nowhere to go when it is all there is that way", () => {
    const model = takenIn((one) => one.resetHistory());
    expect(model.snapshot().history).toEqual({
      canGoBack: false,
      canGoForward: false,
    });
    expect(model.navigateHistory("back")).toBe(false);
  });
});

describe("a restart", () => {
  it("closes the tab an earlier run left of it, without ending it, and opens on something else", () => {
    const model = withLeader();
    // As an earlier run left it: a tab of its own, selected.
    addRunningAgent(model, WS, FORK, claude);
    const saved = stateFromSnapshot(model.snapshot());
    const record = saved.workspaces
      .flatMap((one) => one.agents)
      .find((one) => one.agent_id === FORK)!;
    record.meta = { ...ownSessionMeta("delivery", LEADER) };
    expect(saved.navigation.context).toEqual({
      kind: "agent",
      agent_id: FORK,
    });

    const restored = hydrateModel(saved, scratchWorkspace());
    expect(restored.agent(FORK)).toBeDefined();
    expect(placed(restored)).not.toContain(FORK);
    expect(restored.selection.context).not.toEqual({
      kind: "agent",
      agentId: FORK,
    });
    restored.setOrchestratorAgent(LEADER);
    expect(placed(restored)).not.toContain(FORK);
    // It landed on the leader's row, which is the Orchestrator's once said.
    expect(restored.selection.context).toEqual({ kind: "orchestrator" });
  });
});

describe("an Agent of its own", () => {
  it("keeps its tab, whatever its parent pair says: one an Agent started for the person", () => {
    const model = withLeader();
    addRunningAgent(model, APP, MEMBER, claude, "none");
    model.setAgentMeta(MEMBER, "parent", LEADER);
    model.setAgentMeta(MEMBER, "purpose", "review");
    expect(parentOf(model, MEMBER)).toBeUndefined();
    expect(placed(model)).toContain(MEMBER);
    model.selectContext({ kind: "agent", agentId: MEMBER });
    expect(model.selection.context).toEqual({ kind: "agent", agentId: MEMBER });
  });

  it("is what one started on such a session is: the mark is the call's, not the session's", () => {
    expect(resumedMeta(ownSessionMeta("delivery", LEADER))).toEqual({
      parent: LEADER,
    });
    const other = { role: "reviewer", purpose: "review" };
    expect(resumedMeta(other)).toBe(other);
  });
});

describe("whose an Agent is to end", () => {
  const start = (
    model: AppModel,
    id: AgentId,
    managed: boolean,
    meta: Readonly<Record<string, string>> = {},
  ) => {
    addRunningAgent(model, APP, id, claude, "none", undefined, undefined, meta);
    if (managed) model.setAgentManaged(id, true);
  };

  it("is the Agent's that started it, however many starts away, and no other's", () => {
    const model = withLeader();
    start(model, MEMBER, false);
    start(model, NEXT, false, { parent: MEMBER });
    start(model, FORK, false, { parent: NEXT });
    expect(model.agentIsOf(NEXT, MEMBER)).toBe(true);
    expect(model.agentIsOf(FORK, MEMBER)).toBe(true);
    expect(model.agentIsOf(MEMBER, NEXT)).toBe(false);
    // The person's own: nobody's but theirs, the leader included.
    expect(model.agentIsOf(MEMBER, LEADER)).toBe(false);
  });

  it("is the orchestrator's and its forks' while under its management", () => {
    const model = withLeader();
    addFork(model);
    start(model, MEMBER, true);
    start(model, NEXT, true);
    expect(model.agentIsOf(MEMBER, LEADER)).toBe(true);
    expect(model.agentIsOf(MEMBER, FORK)).toBe(true);
    expect(model.agentIsOf(MEMBER, NEXT)).toBe(false);
  });
});
