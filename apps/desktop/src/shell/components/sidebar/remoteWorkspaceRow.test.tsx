// @vitest-environment jsdom

/**
 * What a Workspace row says when its folder is on another machine.
 *
 * The rule this is holding is that nothing goes quiet, and what falls under it
 * has shrunk. git, the HEAD watcher and the Issue lookup run through the
 * folder's own machine now, so a remote row draws a branch, an Issue and a
 * pull request exactly like a local one — and it still names the machine,
 * because that is the fact that tells three checkouts of one repository apart.
 *
 * What is still not there is a process with a terminal on it: tmux, and the
 * PTY an Agent pane attaches to. That refusal is on the New Agent button,
 * disabled with the reason in its tooltip, in the sentence the wire sends —
 * one sentence, so the button and the terminal pane cannot drift apart. It is
 * not on the row's own lines any more, because it is not a fact about the
 * branch.
 */

import { knownItem, pullState } from "../../../model/github.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { RepositoryStatusWire } from "../../../ipc/repositoryStatus";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";

window.devhub = {
  openModal: vi.fn(() => Promise.resolve("")),
  onFocusSidebar: () => () => undefined,
  // The Sidebar asks main for its tooltips now rather than drawing them
  // (`RowTooltip.tsx`), so every render of it reaches these three.
  onSidebarArea: () => () => undefined,
  onPromptCaches: () => () => undefined,
  onChordKeys: () => () => undefined,
  showTooltip: () => undefined,
  hideTooltip: () => undefined,
  releaseTooltip: () => undefined,
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mount(
  workspace: Record<string, unknown>,
  repository?: Record<string, unknown>,
  agentProfiles: Record<string, unknown> = {
    availability: "available",
    profiles: [{ id: "codex", displayName: "Codex" }],
  },
) {
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch: vi.fn().mockResolvedValue(undefined),
    openLink: vi.fn(),
    closeWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    agentProfiles,
    usageLimits: { clis: [] },
    repositoryStatus: {
      workspaces: repository ? [repository] : [],
    } as unknown as RepositoryStatusWire,
    appearance: undefined,
    board: undefined,
  });
  const snapshot = {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: { context: ON_SCRATCH },
    sidebar: { width: 248 },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [scratchWorkspace(), workspace],
  } as unknown as AppSnapshotWire;
  render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshot} />
    </SidebarContext.Provider>,
  );
}

const REMOTE = {
  id: "w-1",
  label: "api",
  location: { kind: "ssh", host: "build.example.com" },
  root: "/srv/api",
  displayRoot: "/srv/api",
  key: "ssh://build.example.com/srv/api",
  state: { kind: "available" },
  pinned: true,
  close: { kind: "idle" },
  canCreateAgent: true,
  agents: [],
};

const LOCAL = {
  ...REMOTE,
  label: "widget",
  location: { kind: "local" },
  root: "/projects/widget",
  displayRoot: "/projects/widget",
  key: "/projects/widget",
  canCreateAgent: true,
};

describe("a Workspace row that is not open", () => {
  const row = () =>
    document.querySelector(".workspace-row:not(.is-scratch)") as HTMLElement;

  it("says that it is being opened, once that has taken a moment", () => {
    mount({ ...REMOTE, state: { kind: "under_way" } });
    expect(row()).toHaveTextContent("api");
    // The stylesheet holds a wait back (`wait.css`) unless it is said at once.
    const wait = row().querySelector(".row-note .mac-wait");
    expect(wait).toHaveTextContent("開いています…");
    expect(wait).not.toHaveAttribute("data-at-once");
  });

  it("says that its machine does not answer, and not both", () => {
    mount({
      ...REMOTE,
      state: { kind: "under_way" },
      silence: { since: undefined, doing: "person" },
    });
    expect(row()).not.toHaveTextContent("開いています…");
  });

  it("says that it could not be opened, and still closes", () => {
    mount({
      ...REMOTE,
      state: { kind: "failed", detail: "no such folder" },
    });
    expect(row()).toHaveTextContent("開けませんでした");
  });
});

describe("a Workspace row whose folder is on another machine", () => {
  it("says it is on another machine with the row's own leading mark", () => {
    // The fact that decides whether what you are about to do happens here or
    // over there, and it is the first thing on the row rather than words on the
    // line: this column is scanned, and a fact you have to read for is a fact
    // you do not have while scanning. Which machine is the tooltip's business —
    // there is one silhouette for "not here", and the host is a name.
    mount(REMOTE);
    expect(
      document.querySelector(".workspace-row:not(.is-scratch) .row-glyph svg"),
    ).toHaveAttribute("data-glyph", "remote");
    // And not a second copy of the same drawing in the trailing group.
    expect(document.querySelectorAll('[data-glyph="remote"]')).toHaveLength(1);
  });

  it("draws the branch its own machine's git reported, beside the name", () => {
    // The whole of what changed. git runs where the folder is, so there is a
    // branch to draw for a remote checkout — and the machine mark stays,
    // because a row with a branch and no machine cannot be told from a local
    // one.
    mount(REMOTE, {
      workspaceId: "w-1",
      branch: "feature/128-tidy",
    });
    expect(
      document.querySelector(".workspace-row:not(.is-scratch) .row-glyph svg"),
    ).toHaveAttribute("data-glyph", "remote");
    expect(screen.getByText("feature/128-tidy")).toBeInTheDocument();
  });

  it("draws the Issue and the pull request the branch is about", () => {
    mount(REMOTE, {
      workspaceId: "w-1",
      branch: "feature/128-tidy",
      issue: knownItem("https://github.com/example/widget/issues/128", {
        title: "Tidy the widget",
      }),
      pullRequest: knownItem("https://github.com/example/widget/pull/131", {
        title: "Tidy the widget",
        pull: pullState(),
      }),
    });
    // The Issue is on the row, in the branch's place, with its title as a
    // quiet note; the number is only in the hover.
    expect(screen.queryByText("#128")).toBeNull();
    expect(
      document.querySelector(".row-issue-title.is-issue-open"),
    ).toHaveAttribute("aria-label", "Issue #128、オープン: Tidy the widget");
    expect(
      document.querySelector(".row-link-button.is-pr-open"),
    ).toHaveAttribute(
      "aria-label",
      "プルリクエスト #131、オープン: Tidy the widget",
    );
  });

  it("offers New Agent on the row, exactly as a local one does", () => {
    // An Agent runs on the Workspace's machine now, so the row offers it. A
    // host DevHub cannot reach says so as a failure naming the host, which is
    // a sentence a person can act on — unlike a button that was never there.
    mount(REMOTE);
    const button = screen.getByRole("button", {
      name: /api にエージェントを作成/u,
    });
    expect(button).not.toBeDisabled();
    // Nothing to explain when it works: the + is its own label.
    expect(button).not.toHaveAttribute("data-tooltip");
  });

  /**
   * The + looks the same whether it can be pressed or why it cannot, so the
   * hover is where the reason is: the one thing about it a person cannot see.
   */
  it("says why New Agent is off, or that its profiles need attention, in its name and not on hover", () => {
    mount(REMOTE, undefined, {
      availability: "available",
      profiles: [],
    });
    const off = screen.getByRole("button", {
      name: "api にエージェントを作成、使用不可: 有効なエージェントプロファイルなし",
    });
    expect(off).toBeDisabled();
    expect(off).not.toHaveAttribute("data-tooltip");
    cleanup();
    mount(REMOTE, undefined, {
      availability: "degraded",
      profiles: [{ id: "codex", displayName: "Codex" }],
    });
    const degraded = screen.getByRole("button", {
      name: "api にエージェントを作成、エージェントプロファイルに要対応の問題あり",
    });
    expect(degraded).toBeEnabled();
    expect(degraded).not.toHaveAttribute("data-tooltip");
  });

  it("says the path and the machine in the row's own facts", () => {
    mount(REMOTE);
    const lines = JSON.parse(
      document
        .querySelector("[data-tree-item-id='workspace:w-1']")
        ?.closest("[data-tooltip-lines]")
        ?.getAttribute("data-tooltip-lines") ?? "[]",
    ) as { icon?: string; text: string }[];
    // The machine is a subdued qualifier on the heading, not a line.
    expect(lines[0]).toEqual({
      text: "api",
      style: "name",
      qualifier: "· SSH: build.example.com",
    });
    expect(lines).toContainEqual({
      text: "/srv/api",
      style: "muted",
      copy: "/srv/api",
    });
    expect(JSON.stringify(lines)).not.toContain("ssh:build.example.com");
  });

  it("says that its machine does not answer in the branch's place, and of when the row is", () => {
    const repository = {
      workspaceId: "w-1",
      branch: "topic",
      unborn: false,
    };
    mount(
      {
        ...REMOTE,
        silence: { since: Date.now(), doing: "connecting" },
        agents: [
          {
            id: "a-1",
            name: "Claude",
            drawn: { status: "unknown", unread: undefined },
            close: { kind: "idle" },
            presentation: "gui",
            profile: { id: "claude", kind: "claude", chosenModel: undefined },
          },
        ],
      },
      repository,
    );
    const row = document.querySelector(".workspace-row:not(.is-scratch)")!;
    expect(row.querySelector(".row-note")).toHaveTextContent("接続中…");
    // The branch stays until the wait is said (`wait.css`).
    expect(row.querySelector(".row-branch")).toHaveClass("mac-wait-instead");
    // Beside a name that leaves the words no room, the mark says it.
    const mark = row.querySelector(".row-terminal-activity .mac-status");
    expect(mark).toHaveAttribute("data-status", "unknown");
    expect(mark).toHaveAccessibleName("接続中…");
    // Whole in the tooltip, and in what is spoken.
    const entry = document.querySelector("[data-tree-item-id='workspace:w-1']");
    expect(
      entry
        ?.closest("[data-tooltip-lines]")
        ?.getAttribute("data-tooltip-lines"),
    ).toMatch(/build\.example\.com に接続中….*\u00a0時点の表示/u);
    expect(entry?.getAttribute("aria-label")).toContain(
      "build.example.com に接続中…",
    );
    // Its Agent's says why its status is not known.
    expect(
      document
        .querySelector(".agent-row")
        ?.closest("[data-tooltip-lines]")
        ?.getAttribute("data-tooltip-lines"),
    ).toContain("build.example.com に接続中…");
  });

  it("says at once, without the branch, that its machine waits on the person", () => {
    mount(
      { ...REMOTE, silence: { since: Date.now(), doing: "person" } },
      { workspaceId: "w-1", branch: "topic", unborn: false },
    );
    const row = document.querySelector(".workspace-row:not(.is-scratch)")!;
    expect(row.querySelector(".row-note")).toHaveTextContent("入力が必要");
    expect(row.querySelector(".mac-wait")).toBeNull();
    expect(row.querySelector(".row-branch")).toBeNull();
  });

  it("changes nothing about a row whose folder is on this machine", () => {
    mount(LOCAL);
    expect(
      screen.getByRole("button", { name: /widget にエージェントを作成/u }),
    ).toBeEnabled();
  });
});
