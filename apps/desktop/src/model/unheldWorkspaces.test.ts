import { describe, expect, it } from "vitest";
import { codex, addRunningAgent } from "./agents.testKit.js";
import { sidebarWorkspaces } from "./sidebarOrder.js";
import { agentId, workspaceId } from "./ids.js";
import { aWorkspaceId } from "./ids.testKit.js";
import { localWorkspace, scratchModel } from "./workspaces.testKit.js";
import { type HeldWorkspace, unheldWorkspaces } from "./unheldWorkspaces.js";

const SCRATCH = workspaceId("0f6b1c52-7a3d-4e18-9c40-5d2e8f7a6b31");
const ORCHESTRATOR = workspaceId("6e2d9a04-1b5c-4f73-8a26-c3f0e4d7b985");
const TREE = workspaceId("550e8400-e29b-41d4-a716-4466554400b2");
const MEMBER = agentId("550e8400-e29b-41d4-a716-4466554400c1");
const MINE = agentId("550e8400-e29b-41d4-a716-4466554400c2");

/**
 * The orchestrator's worktree (opened from its side: managed, not the
 * person's), with its member and an agent the person started there.
 */
function orchestratorsWorktree() {
  const model = scratchModel();
  const tree = localWorkspace("/src/app_12", TREE);
  tree.setPinned(false);
  tree.setManaged(true);
  model.addWorkspace(tree);
  addRunningAgent(model, TREE, MEMBER, codex);
  model.setAgentManaged(MEMBER, true);
  addRunningAgent(model, TREE, MINE, codex);
  return model;
}

const unheldIds = (model: ReturnType<typeof scratchModel>) =>
  unheldWorkspaces(model.snapshot()).map((one) => one.id);

describe("what holds a Workspace open", () => {
  const ws = (overrides: Partial<HeldWorkspace>): HeldWorkspace => ({
    id: aWorkspaceId("w"),
    agents: [],
    ...overrides,
  });

  it("is Scratch, the Orchestrator's, the person's rows or an agent; nothing else", () => {
    const snapshot = {
      scratchWorkspaceId: SCRATCH,
      orchestratorWorkspaceId: ORCHESTRATOR,
      workspaces: [
        ws({ id: SCRATCH }),
        ws({ id: ORCHESTRATOR }),
        ws({ id: aWorkspaceId("pinned"), pinned: true }),
        ws({ id: aWorkspaceId("managed"), managed: true }),
        ws({ id: aWorkspaceId("agent"), agents: [{}] }),
        ws({ id: aWorkspaceId("nobody") }),
      ],
    };
    expect(unheldWorkspaces(snapshot).map((one) => one.id)).toEqual([
      "managed",
      "nobody",
    ]);
  });

  it("a Workspace the done sweep let go of with the person's agent in it is theirs while it is there, and held by nothing once it has gone", () => {
    const model = orchestratorsWorktree();
    // The member closes: only the person's agent is left, and the done
    // sweep takes it off the orchestrator's side (`release`).
    model.agentExited(MEMBER);
    model.setWorkspaceManaged(TREE, false);
    const rows = () =>
      sidebarWorkspaces(model.snapshot()).rows.map((one) => one.id);
    // Drawn among the person's rows with their agent, not nowhere.
    expect(rows()).toContain(TREE);
    expect(unheldIds(model)).toEqual([]);
    // The person closes their agent: nothing holds it any more.
    model.agentExited(MINE);
    expect(rows()).not.toContain(TREE);
    expect(unheldIds(model)).toEqual([TREE]);
  });

  it("a Workspace among the person's rows stays when its last agent goes; one only on the orchestrator's side does not", () => {
    const model = orchestratorsWorktree();
    model.agentExited(MEMBER);
    model.agentExited(MINE);
    // Managed only: not among the person's rows, so nothing holds it.
    expect(unheldIds(model)).toEqual([TREE]);
    // The person opened it: among their rows, managed or not.
    model.pinWorkspace(TREE);
    expect(unheldIds(model)).toEqual([]);
    model.setWorkspaceManaged(TREE, false);
    expect(unheldIds(model)).toEqual([]);
    // The person closes it from their rows: off their side, closed.
    model.unpinWorkspace(TREE);
    expect(unheldIds(model)).toEqual([TREE]);
  });
});
