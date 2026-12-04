/**
 * The right area beside a full Agent, as the model keeps it: one switch for
 * the window, hidden by default; a tab per Workspace (its terminal, its
 * browser), shown beside whichever of the Workspace's Agents is selected;
 * never with the workbench, a split or the Orchestrator row; its width
 * remembered, and carried across a restart.
 */

import { describe, expect, it } from "vitest";
import { AppModel } from "./appModel.js";
import { scratchModel } from "./testWorkspaces.js";
import {
  AgentProfile,
  CLEAN_CLOSE_INSPECTION,
  agentId,
  agentProfileId,
  displayPath,
  Workspace,
  workspaceId,
  workspaceLocation,
  type WorkspaceId,
} from "./domain.js";
import { SIDE_DEFAULT_SHARE, clampSideShare, placeSide } from "./sideArea.js";
import {
  hydrateModel,
  stateFromSnapshot,
  validateState,
} from "./persistence.js";

const WS_A = workspaceId("550e8400-e29b-41d4-a716-446655440000");
const WS_B = workspaceId("550e8400-e29b-41d4-a716-446655440001");
const AG_A = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const AG_B = agentId("550e8400-e29b-41d4-a716-4466554400b0");
const AG_C = agentId("550e8400-e29b-41d4-a716-4466554400c0");

const codex = AgentProfile.create(
  agentProfileId("codex"),
  "Codex",
  "codex",
  "codex",
);

function workspace(id: WorkspaceId, path: string): Workspace {
  return new Workspace(
    id,
    workspaceLocation({ kind: "local", path }),
    displayPath(path),
  );
}

/** WS_A with two Agents, WS_B with one and WS_A's first Agent selected. */
function model(): AppModel {
  const made = scratchModel();
  made.addWorkspace(workspace(WS_A, "/dev/a"));
  made.addWorkspace(workspace(WS_B, "/dev/b"));
  made.addAgent(WS_A, AG_A, codex, "tui");
  made.addAgent(WS_A, AG_B, codex, "tui");
  made.addAgent(WS_B, AG_C, codex, "tui");
  made.selectContext({ kind: "agent", agentId: AG_A });
  return made;
}

describe("the right area: one switch, a tab per Workspace", () => {
  it("is hidden until shown, and then beside the selected full Agent", () => {
    const m = model();
    expect(m.sideShown).toBe(false);
    expect(m.visibleSide()).toBeUndefined();
    expect(m.showSideArea(true)).toBe(true);
    expect(m.visibleSide()).toEqual({ workspaceId: WS_A, tab: "terminal" });
    expect(m.snapshot().sideShown).toBe(true);
  });

  it("is the Workspace's: every Agent of it shows the same tab, another Workspace its own", () => {
    const m = model();
    m.showSideArea(true, { workspaceId: WS_A, tab: "browser" });
    m.selectContext({ kind: "agent", agentId: AG_B });
    expect(m.visibleSide()).toEqual({ workspaceId: WS_A, tab: "browser" });
    m.selectContext({ kind: "agent", agentId: AG_C });
    expect(m.visibleSide()).toEqual({ workspaceId: WS_B, tab: "terminal" });
    expect(m.visibleBrowser()).toBeUndefined();
  });

  it("fills the Workspace and is hidden in a split or on the Orchestrator row", () => {
    const m = model();
    m.showSideArea(true);
    m.selectContext({ kind: "workspace", workspaceId: WS_A });
    expect(m.visibleSide()).toEqual({ workspaceId: WS_A, tab: "terminal" });
    m.showSideArea(false, { workspaceId: WS_A, tab: "review" });
    expect(m.visibleSide()).toEqual({ workspaceId: WS_A, tab: "review" });
    m.selectContext({ kind: "agent", agentId: AG_A }, "beside");
    expect(m.visibleSide()).toBeUndefined();
    // The Workspace's half of the same split draws no pages either.
    m.selectContext({ kind: "workspace", workspaceId: WS_A }, "beside");
    expect(m.sideWorkspaceId()).toBeUndefined();
    expect(m.visibleSide()).toBeUndefined();
    m.selectContext({ kind: "orchestrator" });
    expect(m.visibleSide()).toBeUndefined();
    // Shown is the window's switch: back on a full Agent, it is there.
    m.showSideArea(true);
    m.selectContext({ kind: "agent", agentId: AG_A });
    expect(m.visibleSide()).toBeDefined();
  });

  it("takes the keyboard when asked, gives it back when hidden, and any selection takes it", () => {
    const m = model();
    m.showSideArea(true, { focus: true });
    expect(m.sideFocus).toBe(true);
    m.showSideArea(false);
    expect(m.sideFocus).toBe(false);
    m.showSideArea(true, { focus: true });
    m.selectContext({ kind: "agent", agentId: AG_B });
    expect(m.sideFocus).toBe(false);
  });

  it("forgets a closed Workspace's tab", () => {
    const m = model();
    m.showSideArea(true, { workspaceId: WS_B, tab: "browser" });
    expect(m.sideTab(WS_B)).toBe("browser");
    m.agentExited(AG_C);
    m.closeWorkspace(
      WS_B,
      CLEAN_CLOSE_INSPECTION,
      m.snapshot().workspaces.map((one) => one.id),
    );
    expect(m.sideTab(WS_B)).toBe("terminal");
  });
});

describe("the keyboard among the panes", () => {
  it("cycles the content and the right area, wrapping", () => {
    const m = model();
    expect(m.cyclePaneFocus()).toBe(false);
    m.showSideArea(true);
    expect(m.cyclePaneFocus()).toBe(true);
    expect(m.sideFocus).toBe(true);
    expect(m.cyclePaneFocus()).toBe(true);
    expect(m.sideFocus).toBe(false);
  });

  it("only focuses the right area on screen, of its own Workspace", () => {
    const m = model();
    expect(m.focusPane({ kind: "side", workspaceId: WS_A })).toBe(false);
    m.showSideArea(true);
    expect(m.focusPane({ kind: "side", workspaceId: WS_B })).toBe(false);
    expect(m.focusPane({ kind: "side", workspaceId: WS_A })).toBe(true);
    expect(m.focusPane({ kind: "content" })).toBe(true);
    expect(m.sideFocus).toBe(false);
  });
});

describe("across a restart", () => {
  function restore(state: ReturnType<typeof stateFromSnapshot>): AppModel {
    return hydrateModel(
      JSON.parse(JSON.stringify(state)) as typeof state,
      [codex],
      workspace(workspaceId("550e8400-e29b-41d4-a716-4466554400ff"), "/x"),
    );
  }

  it("writes the switch, the width and each Workspace's tab, and reads them back", () => {
    const m = model();
    m.showSideArea(true, { workspaceId: WS_B, tab: "browser" });
    m.resizeSideArea(0.3);
    const state = stateFromSnapshot(m.snapshot());
    expect(() => validateState(state)).not.toThrow();
    expect(state.split).toMatchObject({ side_shown: true, side_share: 0.3 });
    expect(
      state.workspaces.find((one) => one.workspace_id === WS_B)?.side_tab,
    ).toBe("browser");
    expect(
      state.workspaces.find((one) => one.workspace_id === WS_A)?.side_tab,
    ).toBeUndefined();
    const restored = restore(state);
    expect(restored.sideShown).toBe(true);
    expect(restored.sideShare).toBe(0.3);
    expect(restored.sideTab(WS_B)).toBe("browser");
    expect(restored.sideTab(WS_A)).toBe("terminal");
  });

  it("keeps a Workspace's エディタ tab", () => {
    const m = model();
    m.showSideArea(true, { workspaceId: WS_A, tab: "editor" });
    const state = stateFromSnapshot(m.snapshot());
    expect(() => validateState(state)).not.toThrow();
    expect(
      state.workspaces.find((one) => one.workspace_id === WS_A)?.side_tab,
    ).toBe("editor");
    expect(restore(state).sideTab(WS_A)).toBe("editor");
  });

  it("comes back hidden, at its default width, from a file that never said", () => {
    const state = stateFromSnapshot(model().snapshot());
    expect(state.split.side_shown).toBeUndefined();
    expect(state.split.side_share).toBeUndefined();
    const restored = restore(state);
    expect(restored.sideShown).toBe(false);
    expect(restored.sideShare).toBe(SIDE_DEFAULT_SHARE);
  });

  it("refuses a width it could not be", () => {
    const state = stateFromSnapshot(model().snapshot());
    expect(() =>
      validateState({ ...state, split: { ...state.split, side_share: 2 } }),
    ).toThrow();
  });
});

describe("where the right area goes", () => {
  it("takes its share of the width on the right, past a seam", () => {
    const placed = placeSide(
      { x: 10, y: 20, width: 1006, height: 500 },
      0.4,
      6,
    );
    expect(placed.terminal).toEqual({ x: 616, y: 20, width: 400, height: 500 });
    expect(placed.seam).toEqual({ x: 610, y: 20, width: 6, height: 500 });
    expect(placed.content).toEqual({ x: 10, y: 20, width: 600, height: 500 });
  });

  it("clamps a share it is asked for", () => {
    expect(clampSideShare(0)).toBe(0.15);
    expect(clampSideShare(1)).toBe(0.85);
    expect(clampSideShare(Number.NaN)).toBe(SIDE_DEFAULT_SHARE);
  });
});

describe("the Workspace a link opens in", () => {
  it("is the selected one, else the one last selected while it is open", () => {
    const m = model();
    expect(m.linkWorkspaceId()).toBe(WS_A);
    m.selectContext({ kind: "agent", agentId: AG_C });
    expect(m.linkWorkspaceId()).toBe(WS_B);
    m.selectContext({ kind: "orchestrator" });
    expect(m.linkWorkspaceId()).toBe(WS_B);
    m.selectContext({ kind: "workspace", workspaceId: WS_A });
    m.selectContext({ kind: "orchestrator" });
    expect(m.linkWorkspaceId()).toBe(WS_A);
  });
});
