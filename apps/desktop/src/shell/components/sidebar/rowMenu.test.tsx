// @vitest-environment jsdom

/**
 * A row's right-click menu is a native menu, asked of main.
 *
 * It used to be a box in this page, and this page is a view the width of the
 * Sidebar: on a collapsed rail the menu was clipped to nothing. What this page
 * still owns is what is in the menu and what each item does — so that is what
 * is pinned: the items for each state, the click's point in this view's own
 * coordinates, and that the id main answers with runs the same intent the
 * row's own controls dispatch. Nothing of the menu is drawn here any more.
 */

import { agentProfileId } from "../../../model/ids";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentWire,
  AppSnapshotWire,
  WorkspaceWire,
} from "../../../ipc/appShell";
import type { ContextMenu } from "../../../ipc/contextMenu";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import {
  agentMenuItems,
  orchestratorMenuItems,
  workspaceMenuItems,
} from "./rowMenu";
import { SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { isPhoneCommand } from "../../../model/phoneCommands";
import { fakeOf } from "../../../model/fake.testKit";

/** No Workspace of DevHub's own is asked about. */
const ORDINARY = { scratchWorkspaceId: "scratch" };

let answer: string | undefined;
const showContextMenu = vi.fn((_request: ContextMenu) =>
  Promise.resolve(answer),
);
const openModal = vi.fn(() => Promise.resolve(""));
const copyDevhubLink = vi.fn(() => Promise.resolve());
const chooseGrouping = vi.fn(() => Promise.resolve());
const raiseFailure = vi.fn();

window.devhub = {
  openModal,
  focusSurface: vi.fn(() => Promise.resolve()),
  onFocusSidebar: () => () => undefined,
  onSidebarArea: () => () => undefined,
  onPromptCaches: () => () => undefined,
  onChordKeys: () => () => undefined,
  showTooltip: () => undefined,
  hideTooltip: () => undefined,
  releaseTooltip: () => undefined,
  showContextMenu,
  copyDevhubLink,
  chooseGrouping,
  raiseFailure,
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  answer = undefined;
});

function agent(overrides: Partial<AgentWire> = {}): AgentWire {
  return {
    id: "a-1",
    workspaceId: "w-1",
    ordinal: 0,
    name: "Codex",
    profile: { id: "p", kind: "codex", chosenModel: undefined },
    presentation: "gui",
    drawn: { status: "idle", unread: undefined },
    close: { kind: "idle" },
    activity: undefined,
    ...overrides,
  } as unknown as AgentWire;
}

function workspace(overrides: Partial<WorkspaceWire> = {}): WorkspaceWire {
  return {
    id: "w-1",
    label: "widget",
    location: { kind: "local" },
    root: "/projects/widget",
    displayRoot: "/projects/widget",
    key: "/projects/widget",
    state: { kind: "available" },
    pinned: true,
    close: { kind: "idle" },
    canCreateAgent: true,
    agents: [agent()],
    ...overrides,
  } as unknown as WorkspaceWire;
}

function mount(collapsed: boolean, mayRun?: typeof isPhoneCommand) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const reopenEditorLocally = vi.fn();
  const reopenEditorInContainer = vi.fn();
  const openCliInTerminal = vi.fn();
  const closeWorkspace = vi.fn();
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch,
    openCliInTerminal,
    openLink: vi.fn(),
    closeWorkspace,
    reportFailure: vi.fn(),
    agentProfiles: { availability: "available", profiles: [] },
    usageLimits: { clis: [] },
    repositoryStatus: { workspaces: [] },
    appearance: undefined,
    board: undefined,
  });
  const snapshot = {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: {
      context: { kind: "workspace", workspaceId: "w-1" },
    },
    sidebar: { width: 248, collapsed },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [scratchWorkspace(), workspace()],
  } as unknown as AppSnapshotWire;
  render(
    <SidebarContext.Provider value={value}>
      <Sidebar
        snapshot={snapshot}
        {...(mayRun === undefined ? {} : { mayRun })}
      />
    </SidebarContext.Provider>,
  );
  return {
    dispatch,
    reopenEditorLocally,
    reopenEditorInContainer,
    openCliInTerminal,
    closeWorkspace,
  };
}

const labels = (items: readonly { readonly label: string }[]) =>
  items.map((item) => item.label);

describe("what a right-click on an Agent offers", () => {
  const none = () => undefined;

  it("offers Rename, Mark as Unread, Restart, the CLI in a terminal, Manage with Orchestrator and Stop on a running GUI Agent", () => {
    expect(labels(agentMenuItems(agent(), none, none, none))).toEqual([
      "名前を変更…",
      "未読にする",
      "セッションを再起動",
      "CLI をターミナルで開く",
      "Orchestrator で管理",
      "エージェントを閉じる",
    ]);
  });

  it("hands an Agent to the Orchestrator, and offers nothing to take a managed one back", () => {
    const dispatched: unknown[] = [];
    const dispatch = (intent: unknown) => {
      dispatched.push(intent);
    };
    const items = agentMenuItems(agent(), dispatch, none, none);
    items.find((item) => item.id === "manage")?.run();
    const managed = agentMenuItems(
      agent({ managed: true }),
      dispatch,
      none,
      none,
    );
    expect(managed.some((item) => item.id === "manage")).toBe(false);
    expect(labels(managed)).not.toContain("Stop Managing");
    expect(dispatched).toEqual([
      { type: "set_agent_managed", agentId: "a-1", managed: true },
    ]);
  });

  it("never offers Manage with Orchestrator on a terminal, managed from before or not", () => {
    const terminal = agent({ presentation: "tui" });
    expect(
      agentMenuItems(terminal, none, none, none).some(
        (item) => item.id === "manage",
      ),
    ).toBe(false);
    expect(
      agentMenuItems({ ...terminal, managed: true }, none, none, none).some(
        (item) => item.id === "manage",
      ),
    ).toBe(false);
  });

  it("never offers Manage with Orchestrator on the Orchestrator itself", () => {
    const items = agentMenuItems(agent(), none, none, none, undefined, "a-1");
    expect(items.some((item) => item.id === "manage")).toBe(false);
    expect(
      agentMenuItems(agent(), none, none, none, undefined, "another").some(
        (item) => item.id === "manage",
      ),
    ).toBe(true);
  });

  it("offers the CLI in a terminal for each CLI DevHub knows how to go on with, however the Agent stands, and runs it for that Agent", () => {
    const opened: string[] = [];
    for (const overrides of [
      { profile: { id: "codex", kind: "codex", chosenModel: undefined } },
      { failure: { code: "conversation_failed" } },
      { close: { kind: "failed" } },
    ])
      agentMenuItems(agent(overrides as never), none, none, (each) =>
        opened.push(each.id),
      )
        .find((item) => item.id === "open-cli")
        ?.run();
    expect(opened).toEqual(["a-1", "a-1", "a-1"]);
    for (const profileKind of ["cursor", "acp", "custom"] as const)
      expect(
        agentMenuItems(
          agent({
            profile: {
              id: agentProfileId(profileKind),
              kind: profileKind,
              chosenModel: undefined,
            },
          }),
          none,
          none,
          none,
        ).some((item) => item.id === "open-cli"),
      ).toBe(false);
  });

  it("puts Close Agent last and apart", () => {
    const items = agentMenuItems(agent(), none, none, none);
    expect(items.at(-1)).toMatchObject({ id: "close", separatorBefore: true });
    expect(items.slice(0, -1).some((item) => item.separatorBefore)).toBe(false);
  });

  it("leaves out Mark as Unread on an Agent that is already unread", () => {
    expect(
      labels(
        agentMenuItems(
          agent({ drawn: { status: "idle", unread: "idle" } }),
          none,
          none,
          none,
        ),
      ),
    ).not.toContain("未読にする");
  });

  it("leaves out Restart Session where the coordinator would refuse it", () => {
    expect(
      labels(
        agentMenuItems(
          agent({
            failure: { code: "conversation_protocol_mismatch" },
          } as never),
          none,
          none,
          none,
        ),
      ),
    ).not.toContain("セッションを再起動");
    expect(
      labels(
        agentMenuItems(
          agent({
            presentation: "tui",
            profile: {
              id: agentProfileId("custom"),
              kind: "custom",
              chosenModel: undefined,
            },
          }),
          none,
          none,
          none,
        ),
      ),
    ).toContain("セッションを再起動");
  });

  it("offers the close again after one failed, and nothing while one runs", () => {
    const failed = agent({ close: { kind: "failed" } } as never);
    const dispatched: unknown[] = [];
    const items = agentMenuItems(
      failed,
      (intent) => dispatched.push(intent),
      none,
      none,
    );
    expect(labels(items)).toContain("もう一度閉じる");
    items.find((item) => item.id === "close")?.run();
    expect(dispatched).toEqual([
      { type: "request_close_agent", agentId: "a-1" },
    ]);
    expect(
      labels(
        agentMenuItems(
          agent({ close: { kind: "running" } } as never),
          none,
          none,
          none,
        ),
      ),
    ).not.toContain("エージェントを閉じる");
  });
});

describe("Copy Link", () => {
  const none = () => undefined;
  it("copies an Agent's link, canonical or as Markdown, before Stop", () => {
    const copied: [string, boolean][] = [];
    const items = agentMenuItems(agent(), none, none, none, (link, markdown) =>
      copied.push([link, markdown]),
    );
    expect(labels(items).slice(-3)).toEqual([
      "リンクをコピー",
      "Markdown リンクをコピー",
      "エージェントを閉じる",
    ]);
    items.find((item) => item.id === "copy_link")?.run();
    items.find((item) => item.id === "copy_markdown_link")?.run();
    expect(copied).toEqual([
      ["devhub:agent/a-1", false],
      ["devhub:agent/a-1", true],
    ]);
  });

  it("copies a Workspace's link, and offers none on Scratch", () => {
    const copied: [string, boolean][] = [];
    const copyLink = (link: string, markdown: boolean) => {
      copied.push([link, markdown]);
    };
    const local = workspace();
    const items = workspaceMenuItems(local, {
      close: vi.fn(),
      dispatch: vi.fn(),
      deletesWorktree: false,
      places: ORDINARY,
      copyLink,
      attachContainer: vi.fn(),
      openGroup: vi.fn(),
    });
    expect(labels(items)).toEqual([
      "グループを開く",
      "Orchestrator で管理",
      "コンテナをアタッチ…",
      "リンクをコピー",
      "Markdown リンクをコピー",
      "ワークスペースを閉じる…",
    ]);
    items.find((item) => item.id === "copy_markdown_link")?.run();
    expect(copied).toEqual([[`devhub:workspace/${local.id}`, true]]);
    expect(
      workspaceMenuItems(local, {
        close: vi.fn(),
        dispatch: vi.fn(),
        deletesWorktree: false,
        places: { scratchWorkspaceId: local.id },
        copyLink,
        attachContainer: vi.fn(),
        openGroup: vi.fn(),
      }),
    ).toEqual([]);
  });
});

describe("what a right-click on a Workspace offers", () => {
  const actions = (over: Record<string, unknown> = {}) => ({
    close: vi.fn(),
    dispatch: vi.fn(),
    deletesWorktree: false,
    places: ORDINARY,
    attachContainer: vi.fn(),
    openGroup: vi.fn(),
    ...over,
  });

  it("offers Manage with Orchestrator and the close on an ordinary Workspace, and says Worktree where closing deletes the folder", () => {
    const local = workspace();
    expect(labels(workspaceMenuItems(local, actions()))).toEqual([
      "グループを開く",
      "Orchestrator で管理",
      "コンテナをアタッチ…",
      "ワークスペースを閉じる…",
    ]);
    expect(
      labels(workspaceMenuItems(local, actions({ deletesWorktree: true }))),
    ).toEqual([
      "グループを開く",
      "Orchestrator で管理",
      "コンテナをアタッチ…",
      "ワークツリーを閉じる…",
    ]);
  });

  it("opens the row's own group chat", () => {
    const given = actions();
    const local = workspace();
    workspaceMenuItems(local, given)
      .find((item) => item.id === "show_group")
      ?.run();
    expect(given.openGroup).toHaveBeenCalledWith(local);
  });

  it("asks main which container on Attach Container…, and detaches one that is attached", () => {
    const given = actions();
    const local = workspace();
    workspaceMenuItems(local, given)
      .find((item) => item.id === "attach_container")
      ?.run();
    expect(given.attachContainer).toHaveBeenCalledWith(local);
    expect(
      workspaceMenuItems(local, given).some(
        (item) => item.id === "detach_container",
      ),
    ).toBe(false);
    const attached = {
      ...local,
      container: { ref: { by: "name" as const, name: "app" } },
    };
    workspaceMenuItems(attached, given)
      .find((item) => item.id === "detach_container")
      ?.run();
    expect(given.dispatch).toHaveBeenCalledWith({
      type: "set_workspace_container",
      workspaceId: local.id,
    });
  });

  it("sets the managed flag from the menu, and offers nothing to clear it on a managed Workspace", () => {
    const given = actions();
    const local = workspace();
    workspaceMenuItems(local, given)
      .find((item) => item.id === "manage")
      ?.run();
    const managed = { ...local, managed: true as const };
    const items = workspaceMenuItems(managed, given);
    expect(items.some((item) => item.id === "manage")).toBe(false);
    expect(labels(items)).not.toContain("Stop Managing");
    expect(given.dispatch.mock.calls).toEqual([
      [
        {
          type: "set_workspace_managed",
          workspaceId: local.id,
          managed: true,
        },
      ],
    ]);
  });

  it("offers Scratch no close", () => {
    const local = workspace();
    expect(
      workspaceMenuItems(
        local,
        actions({ places: { scratchWorkspaceId: local.id } }),
      ),
    ).toEqual([]);
  });
});

describe("the menu is main's to draw", () => {
  it.each([false, true])(
    "asks main for the Agent's menu at the click, collapsed: %s",
    async (collapsed) => {
      const { dispatch } = mount(collapsed);
      answer = "unread";
      const row = document.querySelector(".agent-row");
      expect(row).not.toBeNull();
      await act(async () => {
        fireEvent.contextMenu(row as Element, { clientX: 12, clientY: 34 });
        await Promise.resolve();
      });
      expect(showContextMenu).toHaveBeenCalledWith({
        items: [
          { id: "rename", label: "名前を変更…" },
          { id: "unread", label: "未読にする" },
          { id: "restart", label: "セッションを再起動" },
          { id: "open-cli", label: "CLI をターミナルで開く" },
          { id: "group", label: "グループにする…" },
          { id: "manage", label: "Orchestrator で管理" },
          { id: "copy_link", label: "リンクをコピー" },
          { id: "copy_markdown_link", label: "Markdown リンクをコピー" },
          { id: "close", label: "エージェントを閉じる", separatorBefore: true },
        ],
        at: { x: 12, y: 34 },
      });
      expect(dispatch).toHaveBeenCalledWith({
        type: "mark_agent_unread",
        agentId: "a-1",
      });
      // Nothing of the menu is drawn in this view.
      expect(document.querySelector('[role="menu"]')).toBeNull();
    },
  );

  it("runs Rename through the same sheet the row's own key opens", async () => {
    mount(false);
    answer = "rename";
    await act(async () => {
      fireEvent.contextMenu(document.querySelector(".agent-row") as Element);
      await Promise.resolve();
    });
    expect(openModal).toHaveBeenCalledWith({
      kind: "agent-rename",
      agentId: "a-1",
    });
  });

  it("runs nothing when the menu is dismissed", async () => {
    const { dispatch } = mount(false);
    answer = undefined;
    await act(async () => {
      fireEvent.contextMenu(document.querySelector(".agent-row") as Element);
      await Promise.resolve();
    });
    expect(showContextMenu).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(openModal).not.toHaveBeenCalled();
  });

  it("says so when the menu could not be put up", async () => {
    mount(false);
    showContextMenu.mockRejectedValueOnce(new Error("no window"));
    await act(async () => {
      fireEvent.contextMenu(document.querySelector(".agent-row") as Element);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(raiseFailure).toHaveBeenCalledTimes(1);
  });

  it("opens the Agent's CLI in a terminal through main", async () => {
    const { openCliInTerminal } = mount(false);
    answer = "open-cli";
    await act(async () => {
      fireEvent.contextMenu(document.querySelector(".agent-row") as Element);
      await Promise.resolve();
    });
    expect(openCliInTerminal).toHaveBeenCalledWith("a-1");
  });

  it("copies the Agent's link through main, which writes it and says so", async () => {
    mount(false);
    answer = "copy_markdown_link";
    await act(async () => {
      fireEvent.contextMenu(document.querySelector(".agent-row") as Element);
      await Promise.resolve();
    });
    expect(copyDevhubLink).toHaveBeenCalledWith("devhub:agent/a-1", true);
  });

  it("closes a Workspace through the row's own close, the one path", async () => {
    const { closeWorkspace } = mount(false);
    answer = "close-workspace";
    const row = document.querySelector(".workspace-row:not(.is-scratch)");
    await act(async () => {
      fireEvent.contextMenu(row as Element);
      await Promise.resolve();
    });
    expect(closeWorkspace).toHaveBeenCalledWith("w-1");
  });

  it("asks main whom the Agent is put together with as a group", async () => {
    mount(false);
    answer = "group";
    await act(async () => {
      fireEvent.contextMenu(document.querySelector(".agent-row") as Element);
      await Promise.resolve();
    });
    expect(chooseGrouping).toHaveBeenCalledWith("a-1");
  });

  it("leaves putting an Agent in a group out on the phone, which draws none", async () => {
    mount(false, isPhoneCommand);
    await act(async () => {
      fireEvent.contextMenu(document.querySelector(".agent-row") as Element);
      await Promise.resolve();
    });
    expect(
      showContextMenu.mock.lastCall?.[0].items.map((item) => item.id),
    ).not.toContain("group");
  });

  it("leaves the group chat out on the phone, which does not run its command", async () => {
    const offered = async (mayRun?: typeof isPhoneCommand) => {
      mount(false, mayRun);
      await act(async () => {
        fireEvent.contextMenu(
          document.querySelector(".workspace-row:not(.is-scratch)") as Element,
        );
        await Promise.resolve();
      });
      cleanup();
      return showContextMenu.mock.lastCall?.[0].items.map((item) => item.id);
    };
    const window = await offered();
    expect(window).toContain("show_group");
    expect(await offered(isPhoneCommand)).toEqual(
      window?.filter((id) => id !== "show_group"),
    );
  });

  it("puts up no menu on Scratch, which cannot be closed", async () => {
    mount(false);
    await act(async () => {
      fireEvent.contextMenu(
        document.querySelector(".workspace-row.is-scratch") as Element,
      );
      await Promise.resolve();
    });
    expect(showContextMenu).not.toHaveBeenCalled();
  });
});

describe("the Orchestrator row's menu", () => {
  it("offers 再起動 and クリーン再起動… while one runs, each dispatching its restart", () => {
    const restarts: boolean[] = [];
    const items = orchestratorMenuItems({
      orchestratorAgentId: "orch",
      restart: (clean) => restarts.push(clean),
    });
    expect(items.map((item) => item.label)).toEqual([
      "Orchestrator を再起動",
      "Orchestrator をクリーン再起動…",
    ]);
    expect(items[1]?.separatorBefore).toBe(true);
    items.find((item) => item.id === "orchestrator_restart")?.run();
    items.find((item) => item.id === "orchestrator_clean_restart")?.run();
    expect(restarts).toEqual([false, true]);
  });

  it("has nothing to restart with no orchestrator running", () => {
    const items = orchestratorMenuItems({
      orchestratorAgentId: undefined,
      restart: () => undefined,
    });
    expect(items).toEqual([]);
  });
});
