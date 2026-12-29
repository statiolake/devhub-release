// @vitest-environment jsdom
import { aWorkspaceId, anAgentId } from "../model/ids.testKit";
import { afterEach, describe, expect, it } from "vitest";
import type { AppSnapshotWire } from "../ipc/appShell";
import { taskId } from "../model/orchestrationIds";
import {
  contextOf,
  type LayoutPreview,
  type Model,
} from "../shell/model/documentModel";
import { followAddress } from "./here";
import { createRouter } from "./router";
import { bareSnapshot } from "../shell/snapshot.fixture.js";
import { workspaceRow, agentRow } from "../ipc/appShell.testKit.js";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

const WINDOW: Pick<AppSnapshotWire, "selection"> = {
  selection: { context: { kind: "workspace", workspaceId: aWorkspaceId("W") } },
};

function phone() {
  window.history.replaceState(null, "", "/agents");
  const router = createRouter(window);
  let preview: LayoutPreview = {};
  let snapshot: AppSnapshotWire | undefined;
  let heard = () => undefined as void;
  followAddress(router, {
    preview: (change) => {
      preview = { ...preview, ...change } as LayoutPreview;
    },
    get: () => ({ snapshot }) as Model,
    subscribe: (_parts, listener) => {
      heard = listener;
      return () => undefined;
    },
  });
  return {
    router,
    /** DevHub's snapshot, its one Workspace holding `agents`. */
    arrives: (...agents: readonly string[]) => {
      snapshot = bareSnapshot({
        ...WINDOW,
        workspaces: [
          workspaceRow("V", "v", {
            agents: agents.map((id) => agentRow(id, aWorkspaceId("V"))),
          }),
        ],
      });
      heard();
    },
    selected: () => contextOf(WINDOW, preview),
    view: () => preview.here?.view,
  };
}

describe("where the phone is", () => {
  it("is its address, whatever the window has selected, and the list keeps the Agent last opened", () => {
    const { router, selected } = phone();
    expect(selected()).toEqual(WINDOW.selection.context);
    router.navigate({ kind: "agent", agentId: anAgentId("A2") });
    expect(selected()).toEqual({ kind: "agent", agentId: "A2" });
    router.navigate({ kind: "orchestrator" });
    expect(selected()).toEqual({ kind: "orchestrator" });
    router.navigate({ kind: "agents" });
    expect(selected()).toEqual({ kind: "agent", agentId: "A2" });
  });

  it("lands the list's row where closing its Agent would, once it has gone", () => {
    const { router, selected, arrives } = phone();
    router.navigate({ kind: "agent", agentId: anAgentId("A1") });
    // Not there yet, so not gone.
    arrives("A2");
    arrives("A1", "A2");
    // Its page stays its page; the list is what lands.
    arrives("A2");
    expect(selected()).toEqual({ kind: "agent", agentId: "A1" });
    router.navigate({ kind: "agents" });
    expect(selected()).toEqual({ kind: "agent", agentId: "A2" });
    arrives();
    expect(selected()).toEqual({ kind: "workspace", workspaceId: "V" });
  });

  it("moves the Orchestrator's pane each time the address does", () => {
    const { router, view } = phone();
    router.navigate({ kind: "task", id: taskId(4) });
    expect(view()).toMatchObject({ view: { kind: "task", id: 4 } });
  });
});
