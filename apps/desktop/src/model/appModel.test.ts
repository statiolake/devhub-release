import { taskId, type TaskId } from "./orchestrationIds.js";
import type { PageId } from "./pageId.js";
import { aPageId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import { addRunningAgent } from "./agents.testKit.js";
import { AppModel, wantsAttention } from "./appModel.js";
import {
  focus as focusPane,
  putInNewTab,
  remove as removePlace,
  single,
  split,
} from "./layoutTree.js";
import { allPanes } from "./layoutShape.js";
import {
  drawn,
  localWorkspace,
  SCRATCH_PATH,
  scratchModel,
} from "./workspaces.testKit.js";
import { AgentProfile } from "./agentProfile.js";
import type { AgentFailure } from "./agentFailure.js";
import { agentId, agentProfileId, workspaceId } from "./ids.js";
import { containerAttachment } from "./container.js";
import { DomainError, DomainErrorCode } from "./domainError.js";
import { NO_INJECTION } from "./agentReading.js";
import { Workspace } from "./workspace.js";
import { workspaceLocation } from "./location.js";
import type { AgentStatus } from "./agentStatus.js";
import type { NavigationContext } from "./navigationContext.js";
import { bothRead } from "./refusal.js";

const WS_A = workspaceId("550e8400-e29b-41d4-a716-446655440000");
const WS_B = workspaceId("550e8400-e29b-41d4-a716-446655440001");
const WS_C = workspaceId("550e8400-e29b-41d4-a716-4466554400c3");
const AG_A = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const AG_B = agentId("550e8400-e29b-41d4-a716-4466554400a1");

const codex = AgentProfile.create(
  agentProfileId("codex"),
  "Codex",
  "codex",
  "codex",
);

function codeOf(run: () => unknown): DomainErrorCode | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof DomainError ? error.code : undefined;
  }
  return undefined;
}

/** Scratch, as a context: the model's own daily-folder Workspace. */
function scratchOf(model: AppModel): NavigationContext {
  return { kind: "workspace", workspaceId: model.scratchWorkspaceId };
}

function modelWith(...roots: [ReturnType<typeof workspaceId>, string][]) {
  const model = scratchModel();
  for (const [id, path] of roots) {
    model.addWorkspace(
      new Workspace(id, workspaceLocation({ kind: "local", path })),
    );
  }
  return model;
}

describe("startup", () => {
  it("starts on Scratch, which is its only workspace and is called Scratch", () => {
    const model = scratchModel();
    const snapshot = model.snapshot();
    expect(snapshot.workspaces).toHaveLength(1);
    expect(snapshot.scratchWorkspaceId).toBe(model.scratchWorkspaceId);
    expect(snapshot.workspaces[0]).toMatchObject({
      id: model.scratchWorkspaceId,
      label: "Scratch",
      root: SCRATCH_PATH,
    });
    expect(snapshot.selection).toEqual({
      context: scratchOf(model),
    });
    expect(snapshot.revision).toBe(0);
  });
});

/** The Workspace on screen for a plainly selected context — the unmodified gesture. */
function shownFor(model: AppModel, context: NavigationContext) {
  model.selectContext(context);
  return model.showing;
}

describe("the Workspace on screen", () => {
  it("gives Scratch its own workbench, like any Workspace", () => {
    const model = scratchModel();
    expect(shownFor(model, scratchOf(model))).toBe(model.scratchWorkspaceId);
  });

  it("gives a Workspace its own workbench, alone", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    expect(shownFor(model, { kind: "workspace", workspaceId: WS_A })).toBe(
      WS_A,
    );
  });

  it("has nothing to show for a Workspace that is not available", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    model.markWorkspaceUnavailable(WS_A, "root_missing");
    expect(model.showing).toBeUndefined();
    const { location } = model.workspace(WS_A)!;
    model.relocateWorkspace(WS_A, location);
    model.beginWorkspaceClose(WS_A);
    expect(model.showing).toBeUndefined();
    // A close that failed leaves the Workspace open, and a workspace that is
    // open shows its workbench. There is no third state to draw.
    model.markWorkspaceCloseFailed(WS_A, {
      step: "terminal",
      diagnostic: "close_terminal_unknown",
    });
    expect(model.showing).toBe(WS_A);
  });

  it("shows a selected Agent as its Workspace's tree, its place given the keys", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    expect(shownFor(model, { kind: "agent", agentId: AG_A })).toBe(WS_A);
  });

  it("jumps to Scratch and comes back to the whole selection it left", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    model.togglePlace("scratch");
    expect(model.snapshot().selection).toEqual({
      context: scratchOf(model),
    });
    model.togglePlace("scratch");
    expect(model.snapshot().selection).toEqual({
      context: { kind: "workspace", workspaceId: WS_A },
    });
  });

  it("comes back to an Agent, as it was", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    model.togglePlace("scratch");
    model.togglePlace("scratch");
    expect(model.snapshot().selection).toEqual({
      context: { kind: "agent", agentId: AG_A },
    });
  });

  it("stays on Scratch when the way back has been closed, or was never there", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    model.togglePlace("scratch");
    model.closeWorkspace(WS_A, drawn(model));
    model.togglePlace("scratch");
    expect(model.snapshot().selection.context).toEqual(scratchOf(model));
    // And nothing remembered at all — a fresh model, which is also what a
    // restart is.
    const fresh = scratchModel();
    fresh.togglePlace("scratch");
    expect(fresh.snapshot().selection).toEqual({
      context: scratchOf(fresh),
    });
  });

  it("remembers where the jump out started, not the last thing selected", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    model.togglePlace("scratch");
    // Wandering by ordinary selections and ending up back on Scratch does not
    // move the way out: it is written by the jump and by nothing else, so the
    // chord still comes back to where the jump started.
    model.selectContext({ kind: "workspace", workspaceId: WS_B });
    model.selectContext(scratchOf(model));
    model.togglePlace("scratch");
    expect(model.snapshot().selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });

  it("jumps to the Orchestrator screen and back, with or without an orchestrator", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    // None assigned: the screen is still there, and offers Start.
    expect(model.orchestratorAgentId).toBeUndefined();
    model.togglePlace("orchestrator");
    expect(model.snapshot().selection).toEqual({
      context: { kind: "orchestrator" },
    });
    model.togglePlace("orchestrator");
    expect(model.snapshot().selection).toEqual({
      context: { kind: "agent", agentId: AG_A },
    });
    // On the Orchestrator with nothing remembered, it is a no-op.
    model.selectContext({ kind: "orchestrator" });
    model.togglePlace("orchestrator");
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
  });

  it("keeps a way back per place, so the two toggles nest", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    model.togglePlace("scratch");
    model.togglePlace("orchestrator");
    model.togglePlace("orchestrator");
    expect(model.selection.context).toEqual(scratchOf(model));
    model.togglePlace("scratch");
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });

  it("shows nothing for an Agent whose Workspace went away", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    model.markWorkspaceUnavailable(WS_A, "root_missing");
    expect(model.showing).toBeUndefined();
  });
});

describe("selection", () => {
  it("is the context and how it is shown, and a new Agent takes it", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    expect(model.selection).toEqual({
      context: { kind: "workspace", workspaceId: WS_A },
    });
    addRunningAgent(model, WS_A, AG_A, codex);
    expect(model.selection).toEqual({
      context: { kind: "agent", agentId: AG_A },
    });
    model.selectContext(scratchOf(model));
    expect(model.selection).toEqual({
      context: scratchOf(model),
    });
  });

  it("falls to the next agent, then the workspace, when one exits", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    model.agentExited(AG_A);
    expect(model.selection).toEqual({
      context: { kind: "agent", agentId: AG_B },
    });
    model.agentExited(AG_B);
    expect(model.selection).toEqual({
      context: { kind: "workspace", workspaceId: WS_A },
    });
  });

  it("puts the screen and the keys on the Agent it falls to, whatever tab is beside the one that went", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.setTerminalLayout(
      WS_A,
      putInNewTab(
        model.terminalLayout(WS_A),
        { id: aPageId("rterm0001"), of: "terminal" },
        false,
      ),
    );
    addRunningAgent(model, WS_A, AG_B, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    model.markAgentUnread(AG_B);
    model.agentExited(AG_A);
    const layout = model.terminalLayout(WS_A);
    const tab = layout?.tabs[layout.active];
    expect(
      allPanes(layout!).find((pane) => pane.id === tab?.focused),
    ).toMatchObject({ of: "agent", page: AG_B });
    expect(model.selection.context).toEqual({ kind: "agent", agentId: AG_B });
    // Being there is reading it, and coming back to the Workspace is to it.
    expect(model.agent(AG_B)?.unread).toBeUndefined();
    expect(model.lastAgentIn(WS_A)).toBe(AG_B);
  });

  it("refuses a drawn order that does not name the open workspaces", () => {
    // A caller reading a list that no longer exists would land the selection
    // on a row nobody sees; it fails where it is read instead, and nothing
    // is removed.
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    expect(() => {
      model.closeWorkspace(WS_B, [...drawn(model), WS_A]);
    }).toThrow(/does not name the open workspaces/);
    expect(model.workspace(WS_B)).toBeDefined();
  });
});

describe("ordinals", () => {
  it("numbers agents per workspace and profile", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_B, AG_B, codex);
    expect(model.agent(AG_A)?.name).toBe("Codex");
    expect(model.agent(AG_B)?.name).toBe("Codex");
  });

  it("gives a number to the newcomer, and to no one who was there", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    const names = () =>
      model.snapshot().workspaces[1].agents.map((agent) => agent.name);
    expect(names()).toEqual(["Codex"]);

    addRunningAgent(model, WS_A, AG_B, codex);
    expect(names()).toEqual(["Codex", "Codex 2"]);

    // A name a person typed is theirs and holds no number; given back
    // DevHub's label, it gets one nobody has.
    model.renameAgent(AG_A, "Investigator");
    expect(names()).toEqual(["Investigator", "Codex 2"]);
    model.resetAgentName(AG_A);
    expect(names()).toEqual(["Codex", "Codex 2"]);
  });

  it("renames no one when the first goes, and gives one opened again its number, its row and its tab", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    const spot = model.agentSpot(AG_A);
    expect(spot).toEqual({ row: 0, tab: 0 });
    model.agentExited(AG_A);
    const rows = () =>
      model
        .snapshot()
        .workspaces[1].agents.map((agent) => [agent.id, agent.name]);
    expect(rows()).toEqual([[AG_B, "Codex 2"]]);
    model.addAgent(
      WS_A,
      AG_A,
      codex,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      spot,
    );
    expect(rows()).toEqual([
      [AG_A, "Codex"],
      [AG_B, "Codex 2"],
    ]);
    expect(model.agentSpot(AG_A)).toEqual(spot);
  });

  it("calls an Agent's pane what the Agent is called now: renamed, named back, or with another beside it", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.setTerminalLayout(
      WS_A,
      single({ id: aPageId("rterm0001"), of: "agent", page: AG_A }),
    );
    const label = () =>
      model.snapshot().workspaces[1].terminalLabels["rterm0001"];
    expect(label()).toBe("Codex");
    model.renameAgent(AG_A, "Investigator");
    expect(label()).toBe("Investigator");
    model.resetAgentName(AG_A);
    expect(label()).toBe("Codex");
    addRunningAgent(model, WS_A, AG_B, codex);
    expect(label()).toBe("Codex");
  });

  it("calls an Agent the same in what main says of it as in the snapshot, and one that has gone nothing", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    expect(model.agentLabel(AG_A)).toBe("Codex");
    expect(model.agentLabelIfOpen(AG_A)).toBe("Codex");
    addRunningAgent(model, WS_A, AG_B, codex);
    expect(model.agentLabel(AG_A)).toBe("Codex");
    expect(model.agentLabel(AG_B)).toBe("Codex 2");
    expect(model.agentLabelIfOpen(agentId(WS_B))).toBeUndefined();
  });
});

describe("labels", () => {
  it("uses the basename until two workspaces collide", () => {
    const model = modelWith([WS_A, "/dev/alpha/app"], [WS_B, "/dev/beta/app"]);
    const labels = model
      .snapshot()
      .workspaces.map((workspace) => workspace.label);
    expect(labels).toEqual(["Scratch", "app — alpha", "app — beta"]);
  });

  it("leaves a unique basename alone", () => {
    const model = modelWith([WS_A, "/dev/alpha"], [WS_B, "/dev/beta"]);
    expect(model.snapshot().workspaces.map((w) => w.label)).toEqual([
      "Scratch",
      "alpha",
      "beta",
    ]);
  });

  it("does not count Scratch's folder name as a collision", () => {
    // Scratch is `.../junk/20260923` and is called Scratch; a row that
    // happens to share the basename has nothing to be told apart from.
    const model = modelWith([WS_A, "/elsewhere/20260923"]);
    expect(model.snapshot().workspaces.map((w) => w.label)).toEqual([
      "Scratch",
      "20260923",
    ]);
  });
});

describe("Scratch, today's daily folder", () => {
  const TOMORROW = "/scratch-test/junk/20260924";

  it("moves to the new day's folder and leaves yesterday's as an ordinary row", () => {
    const model = scratchModel();
    const yesterday = model.scratchWorkspaceId;
    addRunningAgent(model, yesterday, AG_A, codex);
    const day = localWorkspace(TOMORROW);
    expect(model.adoptScratchDay(day)).toBe(true);
    const snapshot = model.snapshot();
    expect(snapshot.scratchWorkspaceId).toBe(day.id);
    const old = snapshot.workspaces.find((w) => w.id === yesterday);
    // Untouched: the same Workspace, its Agent still there and still
    // selected, and now named by its folder like any other row.
    expect(old?.label).toBe("20260923");
    expect(old?.agents.map((agent) => agent.id)).toEqual([AG_A]);
    expect(snapshot.selection.context).toEqual({
      kind: "agent",
      agentId: AG_A,
    });
    expect(snapshot.workspaces.find((w) => w.id === day.id)?.label).toBe(
      "Scratch",
    );
  });

  it("adopts an already-open Workspace for the day's folder instead of a second one", () => {
    const model = modelWith([WS_A, TOMORROW]);
    expect(model.adoptScratchDay(localWorkspace(TOMORROW))).toBe(true);
    expect(model.scratchWorkspaceId).toBe(WS_A);
    expect(model.workspaces).toHaveLength(2);
  });

  it("is a no-op when the day has not changed", () => {
    const model = scratchModel();
    const before = model.snapshot().revision;
    expect(model.adoptScratchDay(localWorkspace(SCRATCH_PATH))).toBe(false);
    expect(model.snapshot().revision).toBe(before);
    expect(model.workspaces).toHaveLength(1);
  });

  it("refuses to close today's Scratch, and closes yesterday's like any row", () => {
    const model = scratchModel();
    const yesterday = model.scratchWorkspaceId;
    expect(
      codeOf(() => {
        model.closeWorkspace(yesterday, drawn(model));
      }),
    ).toBe(DomainErrorCode.ScratchCannotClose);
    model.adoptScratchDay(localWorkspace(TOMORROW));
    model.closeWorkspace(yesterday, drawn(model));
    expect(model.workspace(yesterday)).toBeUndefined();
  });

  it("lets Agents be created in Scratch", () => {
    const model = scratchModel();
    addRunningAgent(model, model.scratchWorkspaceId, AG_A, codex);
    expect(model.snapshot().workspaces[0].agents.map((a) => a.id)).toEqual([
      AG_A,
    ]);
  });
});

describe("revisions", () => {
  it("bumps only when something actually changed", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    const before = model.snapshot().revision;
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    const after = model.snapshot().revision;
    expect(after).toBeGreaterThan(before);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    expect(model.snapshot().revision).toBe(after);
  });
});

describe("sidebar", () => {
  it("clamps the width to the supported range", () => {
    const model = scratchModel();
    expect(codeOf(() => model.setSidebarWidth(100))).toBe(
      DomainErrorCode.InvalidSidebarWidth,
    );
    expect(model.setSidebarWidth(300)).toBe(true);
    expect(model.snapshot().sidebar.width).toBe(300);
  });

  it("keeps a workspace's agents in the projection, always", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    expect(model.snapshot().workspaces[1].agents.map((a) => a.id)).toEqual([
      AG_A,
    ]);
    model.agentExited(AG_A);
    expect(model.snapshot().workspaces[1].agents).toEqual([]);
  });
});

describe("closing", () => {
  it("refuses a workspace that still has agents", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    expect(
      codeOf(() => {
        model.closeWorkspace(WS_A, drawn(model));
      }),
    ).toBe(DomainErrorCode.WorkspaceHasLiveAgents);
  });

  it("moves the selection to the next workspace, then to Scratch", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    model.closeWorkspace(WS_A, drawn(model));
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_B,
    });
    model.closeWorkspace(WS_B, drawn(model));
    expect(model.selection).toEqual({
      context: scratchOf(model),
    });
  });

  it("puts a rolled-back close back where it was", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    const layout = single({ id: aPageId("rterm0001"), of: "terminal" });
    model.setTerminalLayout(WS_A, layout);
    const before = model.snapshot().workspaces[1];
    const rollback = model.closeWorkspaceForPersistence(WS_A, drawn(model));
    expect(model.workspaces).toHaveLength(2);
    expect(model.terminalLayout(WS_A)).toBeUndefined();
    model.rollbackWorkspaceClose(rollback);
    // Its terminals too, where they were in its tabs.
    expect(model.terminalLayout(WS_A)).toBe(layout);
    expect(model.snapshot().workspaces[1]).toEqual(before);
    expect(model.workspaces.map((workspace) => workspace.id)).toEqual([
      model.scratchWorkspaceId,
      WS_A,
      WS_B,
    ]);
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });
});

describe("a Workspace opened that another row has already", () => {
  it("gives that row its Agents, with everything read of them", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    const row = new Workspace(
      WS_B,
      workspaceLocation({ kind: "local", path: "/dev/link" }),
      { stays: true },
    );
    model.addWorkspace(row);
    addRunningAgent(model, WS_B, AG_B, codex);
    const reading = {
      activity: "reading the tests",
      asleep: true,
      lastTurn: { outcome: "completed" },
      injection: NO_INJECTION,
    } as const;
    model.agent(AG_B)!.observe(reading);
    const { location } = model.workspace(WS_A)!;
    expect(model.workspaceOpened(WS_B, location)).toBe(WS_A);
    const moved = model.agent(AG_B)!;
    expect(moved.workspaceId).toBe(WS_A);
    expect(moved.ordinal).toBe(2);
    expect(moved.reading).toEqual(reading);
    expect(model.workspace(WS_B)).toBeUndefined();
  });
});

describe("relocation", () => {
  it("only relocates an unavailable workspace, and keeps its identity", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    expect(
      codeOf(() => {
        model.relocateWorkspace(
          WS_A,
          workspaceLocation({ kind: "local", path: "/dev/moved" }),
        );
      }),
    ).toBe(DomainErrorCode.WorkspaceNotUnavailable);
    model.markWorkspaceUnavailable(WS_A, "root_missing");
    model.relocateWorkspace(
      WS_A,
      workspaceLocation({ kind: "local", path: "/dev/moved" }),
    );
    expect(model.workspace(WS_A)?.root).toBe("/dev/moved");
    expect(model.workspace(WS_A)?.state.kind).toBe("available");
  });
});

describe("duplicates", () => {
  it("refuses a second workspace on the same canonical root", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    expect(
      codeOf(() => {
        model.addWorkspace(
          new Workspace(
            WS_B,
            workspaceLocation({ kind: "local", path: "/dev/a" }),
          ),
        );
      }),
    ).toBe(DomainErrorCode.DuplicateWorkspaceRoot);
  });
});

describe("wantsAttention", () => {
  /**
   * The whole rule, in a table: an Agent that was moving on its own coming to
   * a stop where nothing moves until the person acts is the only thing that
   * owes a look. Every other pair is something nobody was waiting for.
   */
  const statuses: AgentStatus[] = [
    "working",
    "background",
    "waiting",
    "idle",
    "error",
    "unknown",
  ];

  it("is exactly 'it was moving, and now it is your turn'", () => {
    const moving = ["working", "background"];
    const yourTurn = ["idle", "waiting", "error"];
    for (const previous of statuses) {
      for (const next of statuses) {
        expect(wantsAttention(previous, next)).toBe(
          moving.includes(previous) && yourTurn.includes(next),
        );
      }
    }
  });

  it("is the finish however the Agent was moving, and not a turn that leaves work in the background", () => {
    expect(wantsAttention("working", "idle")).toBe(true);
    expect(wantsAttention("background", "idle")).toBe(true);
    expect(wantsAttention("working", "waiting")).toBe(true);
    expect(wantsAttention("background", "waiting")).toBe(true);
    expect(wantsAttention("working", "background")).toBe(false);
    expect(wantsAttention("background", "working")).toBe(false);
    // A screen that stopped being readable says nothing about whose turn it is.
    expect(wantsAttention("working", "unknown")).toBe(false);
  });

  it("says nothing about a screen nobody had read, or a status standing still", () => {
    for (const next of statuses) {
      expect(wantsAttention("unknown", next)).toBe(false);
    }
    for (const status of statuses) {
      expect(wantsAttention(status, status)).toBe(false);
    }
    // The finish is the case this rule exists for.
    expect(wantsAttention("working", "idle")).toBe(true);
  });
});

describe("unread agents", () => {
  /**
   * A launched Agent, with the person looking somewhere else.
   *
   * Launching one selects it — you asked for it, you are looking at it — so
   * every case below has to navigate away first to be about an Agent nobody is
   * watching, which is the only case unread is about.
   */
  function withAgent() {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    // Away: another Workspace on screen, the Agent's place with it off screen.
    model.selectContext(scratchOf(model));
    return model;
  }

  /** Take it through `working` first: that is what makes leaving it mean something. */
  function ranAndThen(model: AppModel, status: AgentStatus) {
    model.setAgentStatus(AG_A, "working");
    model.setAgentStatus(AG_A, status);
  }

  it("becomes unread whenever it stops working for you to act, and says which way", () => {
    for (const status of ["idle", "waiting", "error"] as const) {
      const model = withAgent();
      ranAndThen(model, status);
      expect(model.agent(AG_A)?.unread).toBe(status);
    }
  });

  it("stays as it was after a working spell that was not work: a restore, a resume, a /compact", () => {
    const observe = (
      model: AppModel,
      status: AgentStatus,
      maintenance: boolean,
    ) => {
      model.reconcileAgents({
        observations: [
          {
            agentId: AG_A,
            status,
            activity: undefined,
            ...(maintenance
              ? {
                  standing: { at: "turn" as const, turnFor: "upkeep" as const },
                }
              : {}),
            injection: {
              queued: 0,
            },
            failure: undefined,
          },
        ],
        exited: [],
      });
    };
    // Read before (the mark kept in state.json), then restored at a restart:
    // the journal replayed shows its last turn running, then idle.
    const read = withAgent();
    observe(read, "idle", false);
    observe(read, "working", true);
    observe(read, "idle", false);
    expect(read.agent(AG_A)?.unread).toBeUndefined();
    // Unread before: it stays unread, for what it was.
    const unread = withAgent();
    ranAndThen(unread, "waiting");
    observe(unread, "working", true);
    observe(unread, "idle", false);
    expect(unread.agent(AG_A)?.unread).toBe("waiting");
    // A real turn after it still counts.
    observe(unread, "working", false);
    observe(unread, "idle", false);
    expect(unread.agent(AG_A)?.unread).toBe("idle");
  });

  it("stays read while its background tasks work, and becomes unread when the last one ends", () => {
    const model = withAgent();
    ranAndThen(model, "background");
    expect(model.agent(AG_A)?.unread).toBeUndefined();
    model.setAgentStatus(AG_A, "idle");
    expect(model.agent(AG_A)?.unread).toBe("idle");
  });

  it("stays read when its screen stops being readable", () => {
    const model = withAgent();
    ranAndThen(model, "unknown");
    expect(model.agent(AG_A)?.unread).toBeUndefined();
  });

  it("stays read when it stops working in front of you", () => {
    const model = withAgent();
    model.selectContext({ kind: "agent", agentId: AG_A });
    ranAndThen(model, "idle");
    expect(model.agent(AG_A)?.unread).toBeUndefined();
  });

  it("does not raise a mark for anything that did not stop working", () => {
    const model = withAgent();
    // The first reading of a screen nobody had read.
    model.setAgentStatus(AG_A, "waiting");
    expect(model.agent(AG_A)?.unread).toBeUndefined();
    // An Agent that never went away asking again.
    model.setAgentStatus(AG_A, "idle");
    model.setAgentStatus(AG_A, "waiting");
    expect(model.agent(AG_A)?.unread).toBeUndefined();
  });

  it("keeps the mark while the Agent moves on, and clears it only by opening it", () => {
    const model = withAgent();
    ranAndThen(model, "waiting");
    // It asked, nobody came, it timed out and went idle. The row still owes an
    // answer, and still owes it for the reason it was first owed.
    model.setAgentStatus(AG_A, "idle");
    expect(model.agent(AG_A)?.unread).toBe("waiting");
    model.selectContext({ kind: "agent", agentId: AG_A });
    expect(model.agent(AG_A)?.unread).toBeUndefined();
  });

  it("can be put back by hand, and re-read by clicking the same row", () => {
    const model = withAgent();
    model.selectContext({ kind: "agent", agentId: AG_A });
    model.setAgentStatus(AG_A, "working");
    model.markAgentUnread(AG_A);
    // By hand, the reason is whatever it is doing now: that is what you are
    // asking to be reminded of.
    expect(model.agent(AG_A)?.unread).toBe("working");
    const before = model.snapshot().revision;
    // Already selected: re-selecting still reads it, and still counts as a
    // change, or the sidebar would keep drawing the dot.
    model.selectContext({ kind: "agent", agentId: AG_A });
    expect(model.agent(AG_A)?.unread).toBeUndefined();
    expect(model.snapshot().revision).toBeGreaterThan(before);
  });
});

describe("looking at an Agent, and the window that is not in front", () => {
  function selectedAgent() {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    return model;
  }

  it("is nobody looking at anything while DevHub is behind another window", () => {
    const model = selectedAgent();
    model.setWindowFocused(false);
    expect(model.isAgentVisible(AG_A)).toBe(false);
    // The case the whole rule is for: it finished while you were elsewhere.
    model.setAgentStatus(AG_A, "working");
    model.setAgentStatus(AG_A, "idle");
    expect(model.agent(AG_A)?.unread).toBe("idle");
  });

  it("reads what is on screen when the window comes back", () => {
    const model = selectedAgent();
    model.setWindowFocused(false);
    model.setAgentStatus(AG_A, "working");
    model.setAgentStatus(AG_A, "idle");
    const before = model.snapshot().revision;
    model.setWindowFocused(true);
    expect(model.agent(AG_A)?.unread).toBeUndefined();
    expect(model.snapshot().revision).toBeGreaterThan(before);
  });

  it("reads nothing when the window comes back to something that is not an Agent", () => {
    const model = selectedAgent();
    model.setWindowFocused(false);
    model.setAgentStatus(AG_A, "working");
    model.setAgentStatus(AG_A, "error");
    model.selectContext(scratchOf(model));
    model.setWindowFocused(true);
    expect(model.agent(AG_A)?.unread).toBe("error");
  });

  it("does not read an Agent selected while the window is away", () => {
    const model = selectedAgent();
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    model.setWindowFocused(false);
    model.setAgentStatus(AG_A, "working");
    model.setAgentStatus(AG_A, "idle");
    model.selectContext({ kind: "agent", agentId: AG_A });
    expect(model.agent(AG_A)?.unread).toBe("idle");
    model.setWindowFocused(true);
    expect(model.agent(AG_A)?.unread).toBeUndefined();
  });
});

/**
 * A failure about one Agent, and how long it is shown for.
 *
 * The rule is the App Shell's one lifetime rule applied to a failure that has
 * a subject: it is retired by the event that makes it untrue, and by nothing
 * else. For an Agent that event is the next reconcile that actually read it.
 * There is no dismiss and no timer, because a failure a person could put away
 * while the condition held would be a failure they could hide from themselves.
 */
describe("a refusal about one Agent", () => {
  function withFailingAgent() {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    return model;
  }

  function failureOf(model: AppModel) {
    return model
      .snapshot()
      .workspaces.flatMap((workspace) => workspace.agents)
      .find((agent) => agent.id === AG_A)?.failure;
  }

  it("is carried by the Agent it is about", () => {
    const model = withFailingAgent();
    model.markAgentFailed(AG_A, {
      code: "tmux_session_conflict",
      reason: bothRead("A session of that name is already there."),
    });
    expect(failureOf(model)).toEqual({
      code: "tmux_session_conflict",
      reason: bothRead("A session of that name is already there."),
    });
  });

  it("goes when the next reconcile reads the Agent, with nothing to dismiss", () => {
    const model = withFailingAgent();
    model.markAgentFailed(AG_A, { code: "agent_runtime_unavailable" });
    expect(failureOf(model)).toBeDefined();
    model.setAgentStatus(AG_A, "working");
    expect(failureOf(model)).toBeUndefined();
  });

  it("stays until then, however many times it is raised again", () => {
    // The hard case the App Shell's own lifetime test pins: a condition that
    // keeps failing must not flicker, and must not stop being shown.
    const model = withFailingAgent();
    model.markAgentFailed(AG_A, { code: "agent_runtime_unavailable" });
    const before = model.snapshot().revision;
    model.markAgentFailed(AG_A, { code: "agent_runtime_unavailable" });
    // The same refusal raised again is not news, so nothing is republished —
    // which is what stops a condition failing every few seconds from
    // redrawing the pane over and over.
    expect(model.snapshot().revision).toBe(before);
    expect(failureOf(model)).toEqual({ code: "agent_runtime_unavailable" });
  });

  it("is replaced by a different refusal about the same Agent", () => {
    const model = withFailingAgent();
    model.markAgentFailed(AG_A, { code: "agent_runtime_unavailable" });
    model.markAgentFailed(AG_A, { code: "tmux_command_timed_out" });
    expect(failureOf(model)).toEqual({ code: "tmux_command_timed_out" });
  });
});

/**
 * A failure that is itself a reading: a GUI Agent's conversation that cannot
 * be followed, or that broke. It holds for as many rounds as the round keeps
 * finding it, so it is carried on the reading — and retired by the same rule
 * as a refusal, the next reading, because that is the reading that no longer
 * says it.
 */
describe("a failure a reading carries", () => {
  const lost = {
    code: "conversation_host_lost",
    reason: { message: "the journal stopped", shown: "読めません。" },
  } as const;

  function reading(failure: AgentFailure | undefined) {
    return {
      observations: [
        {
          agentId: AG_A,
          status: "unknown" as const,
          activity: undefined,
          injection: {
            queued: 0,
          },
          failure,
        },
      ],
      exited: [],
    };
  }

  function model() {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    return model;
  }

  function failureOf(model: AppModel) {
    return model
      .snapshot()
      .workspaces.flatMap((workspace) => workspace.agents)
      .find((agent) => agent.id === AG_A)?.failure;
  }

  it("is shown on the Agent while the rounds keep reading it, without being republished", () => {
    const shown = model();
    shown.reconcileAgents(reading(lost));
    expect(failureOf(shown)).toEqual(lost);
    const before = shown.snapshot().revision;
    shown.reconcileAgents(reading(lost));
    expect(shown.snapshot().revision).toBe(before);
    expect(failureOf(shown)).toEqual(lost);
  });

  it("goes with the first reading that does not carry it", () => {
    const shown = model();
    shown.reconcileAgents(reading(lost));
    shown.reconcileAgents(reading(undefined));
    expect(failureOf(shown)).toBeUndefined();
  });

  it("carries whether following again can get past it to the pane, which offers Retry by it", () => {
    const stopped: AgentFailure = {
      code: "conversation_failed",
      reason: {
        message: "terminal runtime timed out",
        shown: "マシンが時間内に応答しませんでした。",
      },
      retryable: true,
    };
    const shown = model();
    // The same words, first without it: what Retry is offered by is news.
    shown.reconcileAgents(
      reading({ code: stopped.code, reason: { ...stopped.reason! } }),
    );
    shown.reconcileAgents(reading(stopped));
    expect(failureOf(shown)).toEqual(stopped);
  });
});

describe("arranging the rows", () => {
  function withTwoAgents(): AppModel {
    const model = scratchModel();
    model.addWorkspace(
      new Workspace(
        WS_A,
        workspaceLocation({ kind: "local", path: "/srv/api" }),
      ),
    );
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    return model;
  }

  it("takes any order for the rows, because none of them can be wrong", () => {
    // The order is read as a permutation request over the grouping
    // (`orderWorkspaces`), so there is no list here that produces a sidebar
    // that is wrong — and therefore nothing to refuse.
    const model = scratchModel();
    expect(model.workspaceOrder).toEqual([]);
    expect(model.setWorkspaceOrder([WS_B, WS_A])).toBe(true);
    expect(model.workspaceOrder).toEqual([WS_B, WS_A]);
  });

  it("publishes nothing when the order is the one it already had", () => {
    const model = scratchModel();
    model.setWorkspaceOrder([WS_B, WS_A]);
    const before = model.snapshot().revision;
    expect(model.setWorkspaceOrder([WS_B, WS_A])).toBe(false);
    expect(model.snapshot().revision).toBe(before);
  });

  it("moves an Agent within its workspace, which is where the order lives", () => {
    const model = withTwoAgents();
    expect(model.setAgentOrder(WS_A, [AG_B, AG_A])).toBe(true);
    expect(
      model.snapshot().workspaces[1].agents.map((agent) => agent.id),
    ).toEqual([AG_B, AG_A]);
    expect(model.setAgentOrder(WS_A, [AG_B, AG_A])).toBe(false);
  });

  it("refuses an Agent order that is not the Agents it has", () => {
    // A caller working from a list that no longer exists. Rearranging the half
    // that still overlaps would put Agents somewhere nobody asked for.
    const model = withTwoAgents();
    expect(codeOf(() => model.setAgentOrder(WS_A, [AG_B]))).toBe(
      DomainErrorCode.UnknownAgent,
    );
    expect(codeOf(() => model.setAgentOrder(WS_A, [AG_A, AG_A]))).toBe(
      DomainErrorCode.UnknownAgent,
    );
    expect(codeOf(() => model.setAgentOrder(WS_B, [AG_A, AG_B]))).toBe(
      DomainErrorCode.UnknownWorkspace,
    );
    expect(
      model.snapshot().workspaces[1].agents.map((agent) => agent.id),
    ).toEqual([AG_A, AG_B]);
  });
});

describe("Back and Forward over the Orchestrator pane", () => {
  const A = { kind: "workspace", workspaceId: WS_A } as const;
  const ORCH = { kind: "orchestrator" } as const;
  const GRAPH = { kind: "graph" } as const;
  const esc = (id: TaskId) => ({ kind: "task", id }) as const;

  function on(model: AppModel) {
    return {
      context: model.selection.context,
      view:
        model.selection.context.kind === "orchestrator"
          ? model.orchestratorView
          : undefined,
    };
  }

  function orchestratorModel() {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext(A, "explicit");
    return model;
  }

  it("records an escalation opened from the board as an entry of its own", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    expect(model.navigateHistory("back")).toBe(true);
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    expect(model.navigateHistory("back")).toBe(true);
    expect(on(model)).toEqual({ context: A, view: undefined });
    expect(model.navigateHistory("forward")).toBe(true);
    expect(model.navigateHistory("forward")).toBe(true);
    expect(on(model)).toEqual({ context: ORCH, view: esc(taskId(1)) });
  });

  it("makes a link to an escalation one move: selected and open, one entry", () => {
    const model = orchestratorModel();
    model.showOrchestratorView(esc(taskId(4)), "explicit");
    expect(on(model)).toEqual({ context: ORCH, view: esc(taskId(4)) });
    expect(model.snapshot().orchestratorView).toEqual({
      view: esc(taskId(4)),
      arrived: "open",
    });
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
  });

  it("says which way it came on Back and Forward", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.navigateHistory("back");
    expect(model.snapshot().orchestratorView).toEqual({
      view: GRAPH,
      arrived: "back",
    });
    model.navigateHistory("forward");
    expect(model.snapshot().orchestratorView).toEqual({
      view: esc(taskId(1)),
      arrived: "forward",
    });
  });

  it("cuts Forward off when another escalation is opened after Back", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.navigateHistory("back");
    model.showOrchestratorView(esc(taskId(2)), "explicit");
    expect(model.snapshot().history.canGoForward).toBe(false);
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
  });

  it("does not record the escalation on screen twice", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.noteInteraction();
    model.selectContext(ORCH, "explicit");
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
  });

  it("closes as Back when Back leads to the board it was opened from", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.leaveOrchestratorView();
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    // It was Back: Forward opens it again, and Back goes on to A.
    expect(model.snapshot().history.canGoForward).toBe(true);
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
  });

  it("closes as a navigation to the board when the escalation came from elsewhere", () => {
    const model = orchestratorModel();
    // A link in A's conversation.
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.leaveOrchestratorView();
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    expect(model.snapshot().history.canGoForward).toBe(false);
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: esc(taskId(1)) });
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
  });

  /**
   * A node's popover is the state of its entry, not a place of its own
   * (`placeView`). It was a place: a popover
   * opened after Back was a new navigation that cut Forward off, and
   * closing one was a Back. Then it was nothing in the history at all, so
   * Back to the diagram from where a link in the popover led showed it
   * without the popover. Now the entry keeps
   * it as a browser keeps an entry's scroll: Back and Forward bring the
   * entry back with the popover it was left with, and opening, moving or
   * closing one writes the entry on screen — never a visit, so Forward
   * stays.
   */
  const pop = (ref: string) => ({ kind: "graph", popover: ref }) as const;

  it("brings the popover back with its entry after a link out of it, and keeps Forward", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(pop("t2"), "explicit");
    // A link in the popover: an agent's pill, a Workspace, a file.
    model.selectContext(scratchOf(model), "explicit");
    expect(model.navigateHistory("back")).toBe(true);
    expect(on(model)).toEqual({ context: ORCH, view: pop("t2") });
    // The pane is told, and draws it.
    expect(model.snapshot().orchestratorView).toMatchObject({
      view: pop("t2"),
      arrived: "back",
    });
    expect(model.snapshot().history.canGoForward).toBe(true);
    // The pane drawing it, a press in it: written, never a visit.
    model.showOrchestratorView(pop("t2"), "explicit");
    model.noteInteraction();
    expect(model.snapshot().history.canGoForward).toBe(true);
    model.navigateHistory("forward");
    expect(on(model)).toEqual({ context: scratchOf(model), view: undefined });
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: pop("t2") });
    expect(model.snapshot().history.canGoForward).toBe(true);
    // Back with it open closes it; Back again leaves the Orchestrator.
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
  });

  it("brings back the popover a task's page was opened from, a gate's as a task's", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(pop("t2"), "explicit");
    // A gate's 前 / 後 link moved it.
    model.showOrchestratorView(pop("g1"), "explicit");
    // A `devhub:task` link in it: the model moves the pane.
    model.showOrchestratorView({ kind: "task", id: taskId(3) }, "explicit");
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: pop("g1") });
    expect(model.snapshot().history.canGoForward).toBe(true);
    model.navigateHistory("forward");
    expect(on(model)).toEqual({ context: ORCH, view: { kind: "task", id: 3 } });
    // The page's own ‹ is Back to it, popover and all.
    model.leaveOrchestratorView();
    expect(on(model)).toEqual({ context: ORCH, view: pop("g1") });
    expect(model.snapshot().history.canGoForward).toBe(true);
  });

  it("files the popover under the entry: the same entry, with the same id", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    const board = model.snapshot().historyEntry;
    model.showOrchestratorView(pop("t2"), "explicit");
    expect(model.snapshot().historyEntry).toBe(board);
    model.selectContext(scratchOf(model), "explicit");
    model.navigateHistory("back");
    expect(model.snapshot().historyEntry).toBe(board);
  });

  it("keeps Forward when a popover is opened, moved and closed after Back", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.selectContext(scratchOf(model), "explicit");
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    // A node clicked, a link inside the popover followed, a press in it.
    model.showOrchestratorView(pop("t2"), "explicit");
    model.showOrchestratorView(pop("g1"), "explicit");
    model.noteInteraction();
    expect(model.snapshot().history.canGoForward).toBe(true);
    // Closed (Esc, a click outside, the node again): written over, never a
    // step of the history.
    model.leaveOrchestratorView();
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    expect(model.snapshot().history.canGoForward).toBe(true);
    model.navigateHistory("forward");
    expect(on(model)).toEqual({ context: scratchOf(model), view: undefined });
    model.navigateHistory("back");
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
  });

  it("closes the popover on screen by Back, and moves nothing else", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.selectContext(scratchOf(model), "explicit");
    model.navigateHistory("back");
    model.showOrchestratorView(pop("t2"), "explicit");
    expect(model.snapshot().history.canGoBack).toBe(true);
    expect(model.navigateHistory("back")).toBe(true);
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    expect(model.snapshot().orchestratorView).toEqual({
      view: GRAPH,
      arrived: "back",
    });
    // Forward is still the Scratch it was; Back now leaves the Orchestrator.
    expect(model.snapshot().history.canGoForward).toBe(true);
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
    model.navigateHistory("forward");
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
  });

  it("closes a popover it came to from elsewhere by writing the bare diagram over it", () => {
    const model = orchestratorModel();
    model.showOrchestratorView({ kind: "graph", popover: "t2" }, "explicit");
    model.leaveOrchestratorView();
    expect(on(model)).toEqual({ context: ORCH, view: { kind: "graph" } });
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
  });

  it("skips a task that is no longer on the board, as it does a closed Agent", () => {
    const model = orchestratorModel();
    const gone = new Set<number>();
    model.setOrchestratorViewExists(
      (view) => view.kind !== "task" || !gone.has(view.id),
    );
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.selectContext(A, "explicit");
    gone.add(1);
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: ORCH, view: GRAPH });
    gone.clear();
    gone.add(7);
    expect(model.snapshot().history.canGoForward).toBe(true);
  });

  it("files per-entry state under an id that stays for the entry and is new for a new one", () => {
    const model = orchestratorModel();
    const first = model.snapshot().historyEntry;
    model.selectContext(ORCH, "explicit");
    const board = model.snapshot().historyEntry;
    expect(board).not.toBe(first);
    model.showOrchestratorView(esc(taskId(1)), "explicit");
    model.navigateHistory("back");
    expect(model.snapshot().historyEntry).toBe(board);
    // A place only passed through has no entry.
    model.selectContext({
      kind: "workspace",
      workspaceId: model.scratchWorkspaceId,
    });
    expect(model.snapshot().historyEntry).toBeUndefined();
  });

  it("keeps the view while the row is not selected, and comes back to it", () => {
    const model = orchestratorModel();
    model.selectContext(ORCH, "explicit");
    model.showOrchestratorView(esc(taskId(3)), "explicit");
    model.selectContext(A, "explicit");
    model.selectContext(ORCH, "explicit");
    expect(on(model)).toEqual({ context: ORCH, view: esc(taskId(3)) });
    model.navigateHistory("back");
    expect(on(model)).toEqual({ context: A, view: undefined });
  });
});

describe("Back and Forward", () => {
  const A = { kind: "workspace", workspaceId: WS_A } as const;
  const B = { kind: "workspace", workspaceId: WS_B } as const;
  const C = { kind: "workspace", workspaceId: WS_C } as const;

  function history(model: AppModel) {
    return model.snapshot().history;
  }

  /** Go there and do something there: a key, a click, a scroll. */
  function visit(
    model: AppModel,
    context: Parameters<AppModel["selectContext"]>[0],
    presentation?: Parameters<AppModel["selectContext"]>[1],
  ) {
    model.selectContext(context, presentation);
    model.noteInteraction();
  }

  it("has nowhere to go on a fresh model", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    expect(history(model)).toEqual({ canGoBack: false, canGoForward: false });
  });

  it("walks back and forward over places interacted with, without recording its own moves", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    visit(model, A);
    visit(model, B);
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(A);
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(scratchOf(model));
    expect(history(model)).toEqual({ canGoBack: false, canGoForward: true });
    expect(model.navigateHistory("forward")).toBe(true);
    expect(model.navigateHistory("forward")).toBe(true);
    expect(model.selection.context).toEqual(B);
    expect(model.navigateHistory("forward")).toBe(false);
  });

  it("records nothing for a place only passed through (Cmd+Q N/P, a Sidebar row)", () => {
    const model = modelWith(
      [WS_A, "/dev/a"],
      [WS_B, "/dev/b"],
      [WS_C, "/dev/c"],
    );
    visit(model, A);
    // Flicked past B and C, then something done in C.
    model.selectContext(B);
    model.selectContext(C);
    model.noteInteraction();
    model.navigateHistory("back");
    expect(model.selection.context).toEqual(A);
    model.navigateHistory("forward");
    expect(model.selection.context).toEqual(C);
  });

  it("goes Back from a place only passed through to the last place interacted with, Forward kept", () => {
    const model = modelWith(
      [WS_A, "/dev/a"],
      [WS_B, "/dev/b"],
      [WS_C, "/dev/c"],
    );
    visit(model, A);
    visit(model, B);
    model.navigateHistory("back");
    // At A, Forward is B. Passing on to C does not cut it off.
    model.selectContext(C);
    expect(history(model)).toEqual({ canGoBack: true, canGoForward: true });
    model.navigateHistory("back");
    expect(model.selection.context).toEqual(A);
    model.navigateHistory("forward");
    expect(model.selection.context).toEqual(B);
  });

  it("records a place once, however much is done there", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    visit(model, A);
    const revision = model.snapshot().revision;
    expect(model.interactionIsNew()).toBe(false);
    expect(model.noteInteraction()).toBe(false);
    expect(model.snapshot().revision).toBe(revision);
    model.navigateHistory("back");
    expect(model.selection.context).toEqual(scratchOf(model));
    expect(model.navigateHistory("back")).toBe(false);
  });

  it("cuts off Forward when somewhere new is interacted with after going back", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    visit(model, A);
    visit(model, B);
    model.navigateHistory("back");
    model.navigateHistory("back");
    visit(model, B);
    expect(history(model).canGoForward).toBe(false);
    model.navigateHistory("back");
    expect(model.selection.context).toEqual(scratchOf(model));
  });

  it("skips a Workspace that has been closed", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    visit(model, A);
    visit(model, B);
    model.closeWorkspace(WS_A, drawn(model));
    model.navigateHistory("back");
    expect(model.selection.context).toEqual(scratchOf(model));
  });

  it("records a new Agent, somewhere gone on purpose, and skips it once it has exited", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    visit(model, A);
    addRunningAgent(model, WS_A, AG_A, codex);
    visit(model, scratchOf(model));
    model.navigateHistory("back");
    expect(model.selection.context).toEqual({ kind: "agent", agentId: AG_A });
    model.navigateHistory("forward");
    model.agentExited(AG_A);
    model.navigateHistory("back");
    expect(model.selection.context).toEqual(A);
  });

  it("records a place gone to on purpose at once, and skips what was passed through", () => {
    const model = modelWith(
      [WS_A, "/dev/a"],
      [WS_B, "/dev/b"],
      [WS_C, "/dev/c"],
    );
    // A click on A's row; B only passed through (`Cmd+Q N`); C chosen (`Cmd+Q F`).
    model.selectContext(A, "explicit");
    model.selectContext(B);
    model.selectContext(C, "explicit");
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(A);
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(scratchOf(model));
    expect(model.navigateHistory("back")).toBe(false);
    model.navigateHistory("forward");
    model.navigateHistory("forward");
    expect(model.selection.context).toEqual(C);
    expect(history(model).canGoForward).toBe(false);
  });

  it("records nothing for cycling alone", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    model.selectContext(A);
    model.selectContext(B);
    // Back from a place with no entry is the cursor's own: Scratch, and no further.
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(scratchOf(model));
    expect(history(model)).toEqual({ canGoBack: false, canGoForward: false });
  });

  it("adds no entry for choosing the place already recorded", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext(A, "explicit");
    const revision = model.snapshot().revision;
    model.selectContext(A, "explicit");
    expect(model.snapshot().revision).toBe(revision);
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(scratchOf(model));
    expect(model.navigateHistory("back")).toBe(false);
  });

  it("records an explicit choice of the place on screen that had no entry", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    visit(model, A);
    model.selectContext(B);
    // Clicking the row of B, already selected but never recorded.
    model.selectContext(B, "explicit");
    model.navigateHistory("back");
    expect(model.selection.context).toEqual(A);
    model.navigateHistory("forward");
    expect(model.selection.context).toEqual(B);
  });

  it("comes back to the Orchestrator screen from an agent its board jumped to", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    // The Orchestrator row clicked, then an escalation's agent chip.
    model.selectContext({ kind: "orchestrator" }, "explicit");
    model.selectContext({ kind: "agent", agentId: AG_A }, "explicit");
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
    model.navigateHistory("forward");
    expect(model.selection.context).toEqual({ kind: "agent", agentId: AG_A });
  });

  it("records the Orchestrator toggle at once, both ways, as a click on its row is", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    visit(model, A);
    model.togglePlace("orchestrator");
    // Nothing done there yet, and already an entry: an explicit arrival.
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(A);
    expect(model.navigateHistory("forward")).toBe(true);
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
    // And the way back is recorded too, without an interaction in A.
    model.togglePlace("orchestrator");
    expect(model.selection.context).toEqual(A);
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
  });

  it("starts again from a reset", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext(A);
    model.resetHistory();
    expect(history(model)).toEqual({ canGoBack: false, canGoForward: false });
  });
});

describe("managed: one flag, for Agents and Workspaces", () => {
  it("puts an Agent's Workspace under management with it, and keeps it there when the Agent leaves", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    expect(model.workspace(WS_A)?.managed).toBe(false);
    model.setAgentManaged(AG_A, true);
    expect(model.workspace(WS_A)?.managed).toBe(true);
    // Taking the Agent out, or its going, leaves the Workspace as it is.
    model.setAgentManaged(AG_A, false);
    expect(model.workspace(WS_A)?.managed).toBe(true);
  });

  it("never marks Scratch for a managed Agent in it", () => {
    const model = modelWith();
    addRunningAgent(model, model.scratchWorkspaceId, AG_A, codex);
    model.setAgentManaged(AG_A, true);
    expect(model.workspace(model.scratchWorkspaceId)?.managed).toBe(false);
    expect(model.snapshot().workspaces[0]?.agents[0]?.managed).toBe(true);
  });

  it("takes a Workspace's Agents out with it, and leaves them as they are when it is put under management", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    const revision = model.snapshot().revision;
    model.setWorkspaceManaged(WS_A, true);
    expect(model.snapshot().revision).toBeGreaterThan(revision);
    expect(model.workspace(WS_A)?.agents.map((agent) => agent.managed)).toEqual(
      [false, false],
    );
    model.setAgentManaged(AG_B, true);
    model.setWorkspaceManaged(WS_A, false);
    expect(model.workspace(WS_A)?.managed).toBe(false);
    expect(model.workspace(WS_A)?.agents.map((agent) => agent.managed)).toEqual(
      [false, false],
    );
    const after = model.snapshot().revision;
    model.setWorkspaceManaged(WS_A, false);
    expect(model.snapshot().revision).toBe(after);
  });

  it("never puts a terminal Agent under management, and keeps one kept so from before until it is taken out", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(
      model,
      WS_A,
      AG_A,
      AgentProfile.create(agentProfileId("mine"), "Mine", "custom", "my-agent"),
    );
    expect(() => model.setAgentManaged(AG_A, true)).toThrow(
      "TERMINAL_AGENT_UNMANAGEABLE",
    );
    expect(model.workspace(WS_A)?.managed).toBe(false);
    expect(model.workspace(WS_A)?.agents[0]?.managed).toBe(false);
    // Taking one out is always allowed.
    model.setAgentManaged(AG_A, false);
  });
});

describe("a Workspace's container", () => {
  it("is attached and detached by the model, revising only on a change, and shows in the snapshot", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    const container = containerAttachment({ ref: { by: "name", name: "app" } });
    const revision = model.snapshot().revision;
    model.setWorkspaceContainer(WS_A, container);
    expect(model.snapshot().revision).toBeGreaterThan(revision);
    expect(
      model.snapshot().workspaces.find((each) => each.id === WS_A)?.container,
    ).toEqual(container);
    const after = model.snapshot().revision;
    model.setWorkspaceContainer(WS_A, container);
    expect(model.snapshot().revision).toBe(after);
    model.setWorkspaceContainer(WS_A, undefined);
    expect(
      model.snapshot().workspaces.find((each) => each.id === WS_A)?.container,
    ).toBeUndefined();
    expect(model.snapshot().revision).toBeGreaterThan(after);
  });
});

describe("an Agent and its Workspace", () => {
  it("are named as the snapshot names them, without building one", () => {
    const model = modelWith([WS_A, "/tmp/a"], [WS_B, "/tmp/b"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    addRunningAgent(
      model,
      model.scratchWorkspaceId,
      agentId("550e8400-e29b-41d4-a716-4466554400a2"),
      codex,
    );
    for (const workspace of model.snapshot().workspaces) {
      expect(model.workspaceLabel(workspace.id)).toBe(workspace.label);
      for (const { id, name } of workspace.agents)
        expect(model.agent(id)?.name).toBe(name);
    }
    // The only one of its Workspace is shown without its number.
    const alone = model.agents.find(
      (agent) => agent.workspaceId === model.scratchWorkspaceId,
    );
    expect(alone?.name).toBe("Codex");
  });
});

describe("Back and Forward through the tabs of a Workspace's tree", () => {
  const TWO = split(
    single({ id: aPageId("rterm0001"), of: "terminal" }),
    aPageId("rterm0001"),
    "right",
    { id: aPageId("rterm0002"), of: "terminal" },
    { focus: false },
  );
  // A second tab of one pane, on screen with the keys.
  const TABS = putInNewTab(
    TWO,
    { id: aPageId("rterm0003"), of: "terminal" },
    true,
  );
  const shown = (model: AppModel, workspaceId = WS_A) => {
    const layout = model.terminalLayout(workspaceId)!;
    return [layout.active, layout.tabs[layout.active]!.focused];
  };
  const inA = () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A }, "explicit");
    model.setTerminalLayout(WS_A, TWO);
    return model;
  };

  it("tells where the person was before, a tab an Agent had the keyboard in as the Agent", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    const agent = { kind: "agent", agentId: AG_A } as const;
    const a = { kind: "workspace", workspaceId: WS_A } as const;
    const b = { kind: "workspace", workspaceId: WS_B } as const;
    model.setTerminalLayout(
      WS_A,
      single({ id: aPageId("rterm0001"), of: "agent", page: AG_A }),
    );
    model.selectContext(agent, "explicit");
    // The same tab, come to by its Workspace: its entry is written over.
    model.selectContext(a, "explicit");
    expect(model.snapshot().visited).not.toContainEqual(agent);
    model.selectContext(b, "explicit");
    expect(model.snapshot().visited[0]).toEqual(agent);
    expect(model.snapshot().visited).not.toContainEqual(a);
  });

  it("the keys moving between the panes of one tab make no entry", () => {
    const model = inA();
    model.setTerminalLayout(WS_A, focusPane(TWO, aPageId("rterm0002")));
    model.setTerminalLayout(WS_A, focusPane(TWO, aPageId("rterm0001")));
    model.setTerminalLayout(WS_A, focusPane(TWO, aPageId("rterm0002")));
    // Back does not step to the pane that had the keys before, nor to
    // the Workspace as it was recorded before its tree had a pane (that
    // is this tab): one press leaves the Workspace.
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).not.toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
    expect(model.canNavigate("back")).toBe(false);
  });

  it("Back is enabled exactly when a press changes the place, and every press does", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    const place = () => {
      const context = model.selection.context;
      const id = context.kind === "workspace" ? context.workspaceId : undefined;
      const layout = id === undefined ? undefined : model.terminalLayout(id);
      return JSON.stringify([context, layout?.active]);
    };
    const A = { kind: "workspace", workspaceId: WS_A } as const;
    const B = { kind: "workspace", workspaceId: WS_B } as const;
    // A chosen before its terminal is laid out, a file opened beside it,
    // a second tab; B chosen and left before anything is laid out in it,
    // then given a pane while A is on screen; A's second tab closed.
    model.selectContext(A, "explicit");
    model.setTerminalLayout(
      WS_A,
      single({ id: aPageId("rterm0001"), of: "terminal" }),
    );
    model.setTerminalLayout(WS_A, TWO);
    model.setTerminalLayout(WS_A, focusPane(TWO, aPageId("rterm0002")));
    model.setTerminalLayout(WS_A, TABS);
    model.selectContext(B, "explicit");
    model.selectContext(A, "explicit");
    model.setTerminalLayout(
      WS_B,
      single({ id: aPageId("rterm0009"), of: "terminal" }),
    );
    model.setTerminalLayout(WS_A, TWO);
    const seen: string[] = [place()];
    for (const direction of ["back", "forward"] as const) {
      let presses = 0;
      while (model.canNavigate(direction)) {
        const before = place();
        expect(model.navigateHistory(direction)).toBe(true);
        expect(place()).not.toBe(before);
        seen.push(place());
        expect((presses += 1)).toBeLessThan(10);
      }
      expect(model.navigateHistory(direction)).toBe(false);
    }
    // Back: B (its one tab), A's first tab (the second is closed and
    // passed over), Scratch. Forward: the same places the other way.
    expect(seen.map((one) => JSON.parse(one)[0])).toEqual([
      A,
      B,
      A,
      scratchOf(model),
      A,
      B,
      A,
    ]);
  });

  it("another tab shown is one entry; Back and Forward bring each tab back with the pane that had the keys in it", () => {
    const model = inA();
    model.setTerminalLayout(WS_A, focusPane(TWO, aPageId("rterm0002")));
    model.setTerminalLayout(
      WS_A,
      putInNewTab(
        focusPane(TWO, aPageId("rterm0002")),
        { id: aPageId("rterm0003"), of: "terminal" },
        true,
      ),
    );
    expect(shown(model)).toEqual([1, "rterm0003"]);
    expect(model.navigateHistory("back")).toBe(true);
    expect(shown(model)).toEqual([0, "rterm0002"]);
    expect(model.navigateHistory("forward")).toBe(true);
    expect(shown(model)).toEqual([1, "rterm0003"]);
  });

  it("another Workspace shown is one entry, and Back returns to the tab that was on screen in the one before", () => {
    const model = inA();
    model.setTerminalLayout(WS_A, TABS);
    model.selectContext({ kind: "workspace", workspaceId: WS_B }, "explicit");
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
    expect(shown(model)).toEqual([1, "rterm0003"]);
    // And before that, the first tab.
    expect(model.navigateHistory("back")).toBe(true);
    expect(shown(model)).toEqual([0, "rterm0001"]);
    // Forward again: the second tab, then the other Workspace.
    expect(model.navigateHistory("forward")).toBe(true);
    expect(shown(model)).toEqual([1, "rterm0003"]);
    expect(model.navigateHistory("forward")).toBe(true);
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_B,
    });
  });

  it("a tab that has closed since is passed over, as a closed Agent is; one that lost the pane that had the keys is still there", () => {
    const model = inA();
    model.setTerminalLayout(WS_A, focusPane(TWO, aPageId("rterm0002")));
    const tabs = putInNewTab(
      focusPane(TWO, aPageId("rterm0002")),
      { id: aPageId("rterm0003"), of: "terminal" },
      true,
    );
    model.setTerminalLayout(WS_A, tabs);
    // The pane that had the keys in the first tab closes: the tab stays.
    const less = removePlace(tabs, aPageId("rterm0002"))!;
    model.setTerminalLayout(WS_A, less);
    expect(model.navigateHistory("back")).toBe(true);
    expect(shown(model)).toEqual([0, "rterm0001"]);
    // The whole first tab closes: Back from the second passes over it.
    model.navigateHistory("forward");
    model.setTerminalLayout(WS_A, removePlace(less, aPageId("rterm0001")));
    expect(shown(model)).toEqual([0, "rterm0003"]);
    model.navigateHistory("back");
    expect(model.terminalLayout(WS_A)!.tabs).toHaveLength(1);
    expect(shown(model)).toEqual([0, "rterm0003"]);
  });

  it("an Agent whose pane is in another tab now is that tab: its entry is the place on screen, never a step to it", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    const agentA = { kind: "agent", agentId: AG_A } as const;
    const paneOfA = () =>
      allPanes(model.terminalLayout(WS_A)!).find((one) => one.page === AG_A)!
        .id;
    const first = paneOfA();
    model.setOrchestratorRoot("/dev/elsewhere");
    model.setTerminalLayout(
      WS_A,
      split(
        model.terminalLayout(WS_A)!,
        first,
        "right",
        { id: aPageId("rterm0001"), of: "terminal" },
        { focus: false },
      ),
    );
    // The leader for a while, on the Orchestrator row; then an Agent of its
    // Workspace again, in a tab of its own. The tab it was in is still there.
    model.setOrchestratorAgent(AG_A);
    model.setOrchestratorAgent(undefined);
    expect(paneOfA()).toBe(first);
    model.selectContext(agentA, "explicit");
    expect(model.navigateHistory("back")).toBe(true);
    expect(model.selection.context).toEqual(scratchOf(model));
    expect(model.canNavigate("back")).toBe(false);
    expect(model.navigateHistory("forward")).toBe(true);
    expect(model.selection.context).toEqual(agentA);
    expect(shown(model)[1]).toBe(paneOfA());
    expect(model.canNavigate("forward")).toBe(false);
  });
});

describe("an Agent's pane in its Workspace's tree", () => {
  const panes = (model: AppModel) => {
    const layout = model.terminalLayout(WS_A);
    return layout === undefined
      ? []
      : layout.tabs.map((tab) => ({
          focused: tab.focused,
          root: tab.root,
        }));
  };
  const agentPlace = (model: AppModel, agent: typeof AG_A) => {
    const layout = model.terminalLayout(WS_A)!;
    const index = layout.tabs.findIndex(
      (tab) =>
        tab.root.kind === "pane" &&
        tab.root.of === "agent" &&
        tab.root.page === agent,
    );
    return {
      index,
      id:
        layout.tabs[index]?.root.kind === "pane"
          ? layout.tabs[index].root.id
          : undefined,
    };
  };

  it("takes a new Agent in as a tab of its own, given the keys", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    const layout = model.terminalLayout(WS_A)!;
    expect(panes(model)).toHaveLength(1);
    expect(layout.tabs[0]!.root).toMatchObject({
      kind: "pane",
      of: "agent",
      page: AG_A,
    });
    expect(model.selection.context).toEqual({ kind: "agent", agentId: AG_A });
  });

  it("puts one where whoever asked said, and refuses it where that is gone", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    const beside = (pane: PageId) =>
      ({
        kind: "beside",
        pane,
        direction: "right",
        area: { cols: 100, rows: 40 },
        focus: true,
      }) as const;
    const pane = agentPlace(model, AG_A).id!;
    addRunningAgent(model, WS_A, AG_B, codex, "none", undefined, beside(pane));
    const layout = model.terminalLayout(WS_A)!;
    expect(layout.tabs).toHaveLength(1);
    expect(allPanes(layout).map((one) => one.page)).toEqual([AG_A, AG_B]);
    // Its pane has the keys, on the Workspace on screen.
    expect(model.selection.context).toEqual({ kind: "agent", agentId: AG_B });
    model.agentExited(AG_B);
    expect(() => {
      addRunningAgent(
        model,
        WS_A,
        AG_B,
        codex,
        "none",
        undefined,
        beside(aPageId("rgone0000")),
      );
    }).toThrow("ペーン rgone0000 はありません");
    expect(model.agent(AG_B)).toBeUndefined();
  });

  it("has its pane whatever arranges the layout, always the same one", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    const { id } = agentPlace(model, AG_A);
    const layout = model.terminalLayout(WS_A)!;
    expect(model.terminalLayout(WS_A)).toBe(layout);
    model.setTerminalLayout(WS_A, undefined);
    expect(agentPlace(model, AG_A)).toEqual({ index: 0, id });
    expect(model.terminalEnded(WS_A)).toBeUndefined();
  });

  it("panes one started from the command line without moving the keys", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex, "none");
    const layout = model.terminalLayout(WS_A)!;
    expect(layout.tabs).toHaveLength(2);
    expect(layout.active).toBe(agentPlace(model, AG_A).index);
    expect(model.selection.context).toEqual({ kind: "agent", agentId: AG_A });
  });

  it("gives an Agent's pane the keys and its tab the screen when it is selected", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    const layout = model.terminalLayout(WS_A)!;
    const { index, id } = agentPlace(model, AG_A);
    expect(layout.active).toBe(index);
    expect(layout.tabs[index]!.focused).toBe(id);
  });

  it("selects what the pane given the keys shows", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    const layout = model.terminalLayout(WS_A)!;
    model.setTerminalLayout(WS_A, {
      ...layout,
      active: agentPlace(model, AG_A).index,
    });
    expect(model.selection.context).toEqual({ kind: "agent", agentId: AG_A });
    // A pane of another kind: the Workspace itself.
    model.setTerminalLayout(WS_A, {
      tabs: [
        ...model.terminalLayout(WS_A)!.tabs,
        {
          root: { kind: "pane", id: aPageId("t1"), of: "terminal" },
          focused: aPageId("t1"),
        },
      ],
      active: 2,
    });
    expect(model.selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });

  it("takes the pane away with the Agent; the orchestrator agent's is the second pane of its Workspace's locked tab", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    model.agentExited(AG_B);
    expect(agentPlace(model, AG_B).index).toBe(-1);
    model.setOrchestratorAgent(AG_A);
    // One tab, locked and first: the board, and the leader's pane.
    const led = model.terminalLayout(WS_A)!;
    expect(led.tabs).toHaveLength(1);
    expect(led.tabs[0]).toMatchObject({ locked: true, name: "Orchestrator" });
    expect(allPanes(led).map((one) => [one.of, one.page])).toEqual([
      ["board", undefined],
      ["agent", AG_A],
    ]);
    // No other Workspace has one.
    expect(model.terminalLayout(WS_B)).toBeUndefined();
    // Selecting the row is that Workspace's tree on screen, that tab shown.
    model.selectContext({ kind: "orchestrator" }, "explicit");
    expect(model.snapshot().showing).toBe(WS_A);
    expect(model.selectedWorkspaceId()).toBe(WS_A);
    // The last helper closed lands on the row, that tab on screen again,
    // whatever stands beside the helper's.
    addRunningAgent(model, WS_A, AG_B, codex);
    model.setTerminalLayout(
      WS_A,
      putInNewTab(
        model.terminalLayout(WS_A),
        { id: aPageId("rterm0001"), of: "terminal" },
        false,
      ),
    );
    model.selectContext({ kind: "agent", agentId: AG_B });
    model.agentExited(AG_B);
    expect(model.selection.context).toEqual({ kind: "orchestrator" });
    expect(model.terminalLayout(WS_A)?.active).toBe(0);
    model.setTerminalLayout(
      WS_A,
      removePlace(model.terminalLayout(WS_A)!, aPageId("rterm0001")),
    );
    // No longer the orchestrator's: taken back in by its Workspace's tree,
    // which has no locked tab any more.
    model.setOrchestratorRoot("/dev/elsewhere");
    model.setOrchestratorAgent(undefined);
    const after = model.terminalLayout(WS_A)!;
    expect(after.tabs.some((tab) => tab.locked === true)).toBe(false);
    expect(agentPlace(model, AG_A).index).toBe(0);
  });

  it("keeps the widths of the saved locked tab at a start, before and after it is told where the Orchestrator is", () => {
    const saved = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(saved, WS_A, AG_A, codex);
    saved.setOrchestratorRoot("/dev/a");
    saved.setOrchestratorAgent(AG_A);
    const layout = saved.terminalLayout(WS_A)!;
    const root = layout.tabs[0]!.root;
    if (root.kind !== "split") throw new Error("the locked tab is two panes");
    const dragged = {
      ...layout,
      tabs: [
        {
          ...layout.tabs[0]!,
          root: {
            ...root,
            children: root.children.map((child, at) => ({
              ...child,
              weight: at === 0 ? 1.5 : 3.5,
            })),
          },
        },
      ],
    };
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.setTerminalLayout(WS_A, dragged);
    const widths = () => {
      const [tab] = model.terminalLayout(WS_A)!.tabs;
      return tab!.root.kind === "split"
        ? tab!.root.children.map((child) => child.weight)
        : [];
    };
    expect(widths()).toEqual([1.5, 3.5]);
    model.setOrchestratorRoot("/dev/a");
    expect(widths()).toEqual([1.5, 3.5]);
    model.setOrchestratorAgent(AG_A);
    expect(widths()).toEqual([1.5, 3.5]);
  });

  it("keeps the locked tab on the Workspace at the orchestrator's folder with no leader: the leader's pane holds no Agent", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    model.setOrchestratorRoot("/dev/a");
    const layout = model.terminalLayout(WS_A)!;
    expect(layout.tabs[0]!.locked).toBe(true);
    // The Agent that was there keeps its own tab, after it.
    expect(allPanes(layout).map((one) => [one.of, one.page])).toEqual([
      ["board", undefined],
      ["agent", undefined],
      ["agent", AG_A],
    ]);
    expect(layout.active).toBe(1);
    // A leader assigned: a new pane in the leader's place shows it (a
    // pane's page is never replaced), and its own tab goes.
    const pane = allPanes(layout)[1]!.id;
    model.setOrchestratorAgent(AG_A);
    const led = allPanes(model.terminalLayout(WS_A)!);
    expect(led).toMatchObject([{ of: "board" }, { of: "agent", page: AG_A }]);
    expect(led[1]!.id).not.toBe(pane);
    // The folder moved away: an ordinary Workspace again once no leader is its.
    model.setOrchestratorAgent(undefined);
    model.setOrchestratorRoot("/dev/elsewhere");
    expect(
      model.terminalLayout(WS_A)!.tabs.some((tab) => tab.locked === true),
    ).toBe(false);
  });

  it("is looked at while its pane is on the tab on screen", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.setWindowFocused(true);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    expect(model.isAgentVisible(AG_B)).toBe(true);
    expect(model.isAgentVisible(AG_A)).toBe(false);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    // The Workspace's tree on screen shows the tab it was left on.
    expect(model.isAgentVisible(AG_B)).toBe(true);
    model.selectContext(scratchOf(model));
    expect(model.isAgentVisible(AG_B)).toBe(false);
  });
});

describe("the Agent beside a Workspace's pages (`agents.beside`)", () => {
  it("is the Agent with the keys when it is that Workspace's", () => {
    const model = modelWith([WS_A, "/dev/a"], [WS_B, "/dev/b"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    model.selectContext({ kind: "agent", agentId: AG_B });
    expect(model.agentBeside(WS_A)).toBe(AG_B);
    expect(model.agentBeside(WS_B)).toBeUndefined();
  });

  it("stays the one last with the keys while the Workspace's page has them", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    model.selectContext({ kind: "agent", agentId: AG_A });
    // The review page takes the keys: the selection is the Workspace's.
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    expect(model.agentBeside(WS_A)).toBe(AG_A);
  });

  it("is the Workspace's only Agent when none was ever selected, and none of several", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    expect(model.agentBeside(WS_A)).toBeUndefined();
    // Started from the command line: nowhere selected.
    addRunningAgent(model, WS_A, AG_A, codex, "none");
    expect(model.agentBeside(WS_A)).toBe(AG_A);
    addRunningAgent(model, WS_A, AG_B, codex, "none");
    expect(model.agentBeside(WS_A)).toBeUndefined();
  });

  it("is never one that takes no words, whatever was selected last", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(
      model,
      WS_A,
      AG_B,
      AgentProfile.create(agentProfileId("mine"), "Mine", "custom", "my-agent"),
    );
    model.selectContext({ kind: "agent", agentId: AG_B });
    expect(model.agentBeside(WS_A)).toBe(AG_A);
    // It is still the one the person is with: what is about that Agent
    // itself (its task's entries on the command line) follows it.
    expect(model.agentInView(WS_A)).toBe(AG_B);
  });

  it("is a new Agent started where the person is, once its Workspace's page has the keys", () => {
    const model = modelWith([WS_A, "/dev/a"]);
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    model.selectContext({ kind: "workspace", workspaceId: WS_A });
    expect(model.agentBeside(WS_A)).toBe(AG_B);
  });
});
