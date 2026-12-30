// @vitest-environment jsdom

/**
 * git, the HEAD watcher and the Issue lookup run through the folder's own
 * machine, and an Agent runs there too.
 */

import { tooltipLinesOf } from "../../tooltip/lines.testKit";
import { aWorkspaceId } from "../../../model/ids.testKit";
import type { WorkspaceWire } from "../../../ipc/appShell";
import { bareSnapshot } from "../../snapshot.fixture";
import { knownItem, pullState } from "../../../model/github.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentRow,
  workspaceRow,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { sidebarBridge, sidebarValue, SidebarOf } from "./mount.testKit.js";
import { sshHost } from "../../../model/location.js";
import { rootedAt } from "../../../ipc/appShell.testKit.js";
import type { WorkspaceRepository } from "../../../model/workspaceRepository.js";

window.devhub = sidebarBridge();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mount(
  workspace: WorkspaceWire,
  repository?: WorkspaceRepository,
  agentProfiles: Record<string, unknown> = {
    availability: "available",
    profiles: [{ id: "codex", displayName: "Codex" }],
  },
) {
  const value = sidebarValue({
    agentProfiles,
    repositoryStatus: {
      workspaces: repository ? [repository] : [],
    },
  });
  const snapshot = bareSnapshot({
    workspaces: [scratchWorkspace(), workspace],
  });
  render(<SidebarOf value={value} snapshot={snapshot} />);
}

const REMOTE = workspaceRow("w-1", "api", {
  location: { kind: "ssh", host: sshHost("build.example.com") },
  ...rootedAt("/srv/api"),
  key: "ssh://build.example.com/srv/api",
});

const LOCAL = workspaceRow("w-1", "widget");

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
    mount(REMOTE);
    expect(
      document.querySelector(".workspace-row:not(.is-scratch) .row-glyph svg"),
    ).toHaveAttribute("data-glyph", "remote");
    expect(document.querySelectorAll('[data-glyph="remote"]')).toHaveLength(1);
  });

  it("draws the branch its own machine's git reported, beside the name", () => {
    mount(REMOTE, {
      workspaceId: aWorkspaceId("w-1"),
      branch: "feature/128-tidy",
    });
    expect(
      document.querySelector(".workspace-row:not(.is-scratch) .row-glyph svg"),
    ).toHaveAttribute("data-glyph", "remote");
    expect(screen.getByText("feature/128-tidy")).toBeInTheDocument();
  });

  it("draws the Issue and the pull request the branch is about", () => {
    mount(REMOTE, {
      workspaceId: aWorkspaceId("w-1"),
      branch: "feature/128-tidy",
      issue: knownItem("https://github.com/example/widget/issues/128", {
        title: "Tidy the widget",
      }),
      pullRequest: knownItem("https://github.com/example/widget/pull/131", {
        title: "Tidy the widget",
        pull: pullState(),
      }),
    });
    expect(screen.queryByText("#128")).toBeNull();
    expect(
      document.querySelector('.row-issue-title[data-mark="issueOpen"]'),
    ).toHaveAttribute("aria-label", "Issue #128、オープン: Tidy the widget");
    expect(
      document.querySelector('.row-link-button[data-mark="pullRequest"]'),
    ).toHaveAttribute(
      "aria-label",
      "プルリクエスト #131、オープン: Tidy the widget",
    );
  });

  it("offers New Agent on the row, exactly as a local one does", () => {
    mount(REMOTE);
    const button = screen.getByRole("button", {
      name: /api にエージェントを作成/u,
    });
    expect(button).not.toBeDisabled();
    expect(button).not.toHaveAttribute("data-tooltip");
  });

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
    const lines = tooltipLinesOf(
      document.querySelector("[data-tree-item-id='workspace:w-1']"),
    ) as { icon?: string; text: string }[];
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
      workspaceId: aWorkspaceId("w-1"),
      branch: "topic",
      unborn: false,
    };
    mount(
      {
        ...REMOTE,
        silence: { since: Date.now(), doing: "connecting" },
        agents: [
          agentRow("a-1", aWorkspaceId("w-1"), {
            name: "Claude",
            drawn: { status: "unknown", unread: undefined },
          }),
        ],
      },
      repository,
    );
    const row = document.querySelector(".workspace-row:not(.is-scratch)")!;
    expect(row.querySelector(".row-note")).toHaveTextContent("接続中…");
    // The branch stays until the wait is said (`wait.css`).
    expect(row.querySelector(".row-branch")).toHaveClass("mac-wait-instead");
    // Beside a name that leaves the words no room.
    const mark = row.querySelector(".row-terminal-activity .mac-status");
    expect(mark).toHaveAttribute("data-status", "unknown");
    expect(mark).toHaveAccessibleName("接続中…");
    const entry = document.querySelector("[data-tree-item-id='workspace:w-1']");
    expect(
      entry
        ?.closest("[data-tooltip-lines]")
        ?.getAttribute("data-tooltip-lines"),
    ).toMatch(/build\.example\.com に接続中….*\u00a0時点の表示/u);
    expect(entry?.getAttribute("aria-label")).toContain(
      "build.example.com に接続中…",
    );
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
      { workspaceId: aWorkspaceId("w-1"), branch: "topic", unborn: false },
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
