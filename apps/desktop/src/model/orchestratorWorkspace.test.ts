import { anAgentId, aWorkspaceId } from "./ids.testKit.js";
import { codeOf } from "./domainError.testKit.js";
import { describe, expect, it } from "vitest";
import { claude, addRunningAgent } from "./agents.testKit.js";
import { sidebarWorkspaces } from "./sidebarOrder.js";
import { DomainErrorCode } from "./domainError.js";
import {
  drawn,
  localWorkspace,
  scratchModel,
  SCRATCH_PATH,
} from "./workspaces.testKit.js";

const ROOT = "/Users/me/orchestrator";
const WS_ROOT = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400d0");
const WS_APP = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400d1");
const ORCH = anAgentId("550e8400-e29b-41d4-a716-4466554400e0");
const HELPER = anAgentId("550e8400-e29b-41d4-a716-4466554400e1");
const OTHER = anAgentId("550e8400-e29b-41d4-a716-4466554400e2");

/** The root open as an ordinary Workspace, and one more. */
function withRootOpen() {
  const model = scratchModel();
  model.addWorkspace(localWorkspace(ROOT, WS_ROOT));
  model.addWorkspace(localWorkspace("/src/app", WS_APP));
  return model;
}

describe("the Orchestrator row's Workspace", () => {
  it("adopts a Workspace already open at the root, as soon as main names the root", () => {
    const model = withRootOpen();
    expect(model.orchestratorWorkspaceId).toBeUndefined();
    expect(
      sidebarWorkspaces(model.snapshot()).rows.map((one) => one.id),
    ).toContain(WS_ROOT);

    model.setOrchestrator({ root: ROOT });
    const snapshot = model.snapshot();
    expect(snapshot.orchestratorWorkspaceId).toBe(WS_ROOT);
    const { orchestrator, scratch, rows } = sidebarWorkspaces(snapshot);
    expect(orchestrator?.id).toBe(WS_ROOT);
    expect(scratch.id).toBe(model.scratchWorkspaceId);
    expect(rows.map((one) => one.id)).toEqual([WS_APP]);
    expect(orchestrator?.label).toBe("Orchestrator");
    expect(drawn(model)).toEqual([WS_ROOT, model.scratchWorkspaceId, WS_APP]);
  });

  it("is the orchestrator agent's Workspace while one is assigned, whatever the root", () => {
    const model = withRootOpen();
    model.setOrchestrator({ root: "/somewhere/else" });
    expect(model.orchestratorWorkspaceId).toBeUndefined();
    addRunningAgent(model, WS_ROOT, ORCH, claude);
    model.setOrchestrator({ root: "/somewhere/else", agentId: ORCH });
    expect(model.orchestratorWorkspaceId).toBe(WS_ROOT);
    // It stopped.
    model.agentExited(ORCH);
    expect(model.orchestratorWorkspaceId).toBeUndefined();
    expect(
      model.snapshot().workspaces.find((one) => one.id === WS_ROOT)?.label,
    ).toBe("orchestrator");
  });

  it("is never Scratch", () => {
    const model = scratchModel();
    model.setOrchestrator({ root: SCRATCH_PATH });
    expect(model.orchestratorWorkspaceId).toBeUndefined();
  });

  it("cannot be closed, as Scratch cannot", () => {
    const model = withRootOpen();
    model.setOrchestrator({ root: ROOT });
    expect(codeOf(() => model.closeWorkspace(WS_ROOT, drawn(model)))).toBe(
      DomainErrorCode.OrchestratorCannotClose,
    );
    expect(model.workspace(WS_ROOT)).toBeDefined();
  });

  it("selects its agents and its editor like any Workspace's, the orchestrator itself being the row", () => {
    const model = withRootOpen();
    model.setOrchestrator({ root: ROOT });
    addRunningAgent(model, WS_ROOT, ORCH, claude);
    addRunningAgent(model, WS_ROOT, HELPER, claude);
    model.setOrchestrator({ root: ROOT, agentId: ORCH });

    // A helper is a place in the Workspace's tree.
    model.selectContext({ kind: "agent", agentId: HELPER });
    expect(model.snapshot().showing).toBe(WS_ROOT);
    model.setWindowFocused(true);
    expect(model.isAgentVisible(HELPER)).toBe(true);
    model.selectContext({ kind: "workspace", workspaceId: WS_ROOT });
    expect(model.snapshot().showing).toBe(WS_ROOT);
    model.selectContext({ kind: "agent", agentId: ORCH });
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
  });

  it("lands a close of its last helper on the Orchestrator row, not on its agent's pane", () => {
    const model = withRootOpen();
    model.setOrchestrator({ root: ROOT });
    addRunningAgent(model, WS_ROOT, ORCH, claude);
    addRunningAgent(model, WS_ROOT, HELPER, claude);
    addRunningAgent(model, WS_APP, OTHER, claude);
    model.setOrchestrator({ root: ROOT, agentId: ORCH });
    model.selectContext({ kind: "agent", agentId: HELPER });
    model.agentExited(HELPER);
    expect(model.selection).toEqual({
      context: { kind: "orchestrator" },
    });
  });
});

describe("a Workspace the person opened", () => {
  it("stays among the person's rows when it is managed, and under the Orchestrator row too", () => {
    const model = withRootOpen();
    model.setOrchestrator({ root: ROOT });
    // Opened by the orchestrator: not the person's.
    model.workspace(WS_APP)?.setPinned(false);
    model.setWorkspaceManaged(WS_APP, true);
    let sides = sidebarWorkspaces(model.snapshot());
    expect(sides.managed.map((one) => one.id)).toEqual([WS_APP]);
    expect(sides.rows.map((one) => one.id)).not.toContain(WS_APP);

    model.pinWorkspace(WS_APP);
    sides = sidebarWorkspaces(model.snapshot());
    expect(sides.managed.map((one) => one.id)).toEqual([WS_APP]);
    expect(sides.rows.map((one) => one.id)).toEqual([WS_APP]);
  });
});
