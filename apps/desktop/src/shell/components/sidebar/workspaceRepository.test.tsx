// @vitest-environment jsdom

/**
 * What a Workspace row says about the work in it.
 *
 * The branch and the Issue live on the *Workspace* row, because the Issue is
 * recorded against the workspace: one fact, one place. The marks are links
 * rather than decoration, and the reason a look failed is drawn beside what is
 * still known rather than instead of it.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import { bareSnapshot } from "../../snapshot.fixture";
import type { WorkspaceRepositories } from "../../../model/workspaceRepository";
import { ITEM_STATE_WORDS, type Checks } from "../../../model/github";
import { knownItem, pullState, aChecks } from "../../../model/github.testKit";
import { readFileSync } from "node:fs";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AppSnapshotWire,
  TerminalActivityWire,
  CloseWire,
} from "../../../ipc/appShell";
import { clockTime } from "../../../model/clockTime";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { agentWire } from "../../picker/sheet.fixture";
import { Sidebar } from "./Sidebar";
import { workspaceRow, scratchWorkspace } from "../../../ipc/appShell.testKit";
import { fakeOf } from "../../../model/fake.testKit";
import { readSheet } from "../../../../test/sheet";

// The Sidebar asks main to put modals on screen and listens for menu
// commands. Both are what the component genuinely does, so the bridge is
// present rather than mocked away — and `openModal` is watched, because
// *whether a question is asked at all* is now part of what a row decides.
const openModal = vi.fn(() => Promise.resolve(""));
window.devhub = {
  openModal,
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

const SNAPSHOT = bareSnapshot({
  workspaces: [scratchWorkspace(), workspaceRow("w-1", "widget")],
});

function mount(
  repositoryStatus: WorkspaceRepositories,
  /** The workspace's own state, for the one test that is about a failed close. */
  workspaceClose: CloseWire = { kind: "idle" },
  /** What the workspace's own terminals are doing (`WorkspaceWire.terminals`). */
  terminals?: TerminalActivityWire,
) {
  const openLink = vi.fn();
  const answerWorktreeClose = vi.fn(() => Promise.resolve({}));
  const closeWorkspace = vi.fn();
  const dispatch = vi.fn();
  const reportFailure = vi.fn();
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch,
    openLink,
    closeWorkspace,
    reportFailure,
    agentProfiles: { availability: "available", profiles: [] },
    repositoryStatus,
    usageLimits: { clis: [] },
    appearance: undefined,
    board: undefined,
  });
  const snapshot = {
    ...SNAPSHOT,
    workspaces: SNAPSHOT.workspaces.map((workspace) => ({
      ...workspace,
      close: workspaceClose,
      ...(terminals === undefined || workspace.id !== "w-1"
        ? {}
        : { terminals }),
    })),
  } as unknown as AppSnapshotWire;
  render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshot} />
    </SidebarContext.Provider>,
  );
  return {
    dispatch,
    openLink,
    answerWorktreeClose,
    closeWorkspace,
    reportFailure,
  };
}

const WORKING_ON: WorkspaceRepositories = {
  workspaces: [
    {
      workspaceId: aWorkspaceId("w-1"),
      branch: "feature/128-tidy",
      issue: knownItem("https://github.com/example/widget/issues/128", {
        title: "Tidy the picker",
      }),
      pullRequest: knownItem("https://github.com/example/widget/pull/210", {
        title: "Tidy the picker, at last",
        state: "draft",
        pull: pullState(),
      }),
    },
  ],
};

/**
 * What the row's tooltip says, line by line. The marks and buttons inside a
 * row have no tooltip of their own — the pointer on any of them is the pointer
 * on the row — so everything they used to say is read here.
 */
type TipLine = {
  icon?: string;
  text: string;
  style?: string;
  href?: string;
};
function rowTip(): TipLine[] {
  const row = document.querySelector(".workspace-row:not(.is-scratch)");
  return JSON.parse(
    row?.getAttribute("data-tooltip-lines") ?? "[]",
  ) as TipLine[];
}
/** The same lines as icon and text only, which is what a test compares. */
function tipFacts(
  lines: TipLine[] = rowTip(),
): { icon?: string; text: string }[] {
  return lines.map(({ icon, text }) =>
    icon === undefined ? { text } : { icon, text },
  );
}
/** The pull request's lines in the row's tooltip. */
function prLines(): { icon?: string; text: string }[] {
  return tipFacts().filter((line) =>
    /^(pullRequest|conversation|checks)/u.test(line.icon ?? ""),
  );
}

describe("a workspace row's terminals", () => {
  const row = () =>
    document.querySelector(".workspace-row:not(.is-scratch)") as HTMLElement;

  it("draws nothing while its terminals are idle and read — no check mark", () => {
    mount(WORKING_ON);
    expect(row().querySelector(".row-terminal-activity")).toBeNull();
    expect(row().querySelector(".mac-status")).toBeNull();
  });

  it("draws the Agents' working mark while a command runs", () => {
    mount(WORKING_ON, { kind: "idle" }, { status: "working" });
    const mark = row().querySelector(".row-terminal-activity .mac-status");
    expect(mark).toHaveAttribute("data-status", "working");
    expect(mark).toHaveAttribute("aria-label", "ターミナル: 処理中");
    expect(row()).not.toHaveClass("is-unread");
    expect(
      row()
        .querySelector(".sidebar-context-button")
        ?.getAttribute("aria-label"),
    ).toContain("ターミナル処理中");
  });

  it("draws the Agents' unread mark when a command finished unseen", () => {
    mount(WORKING_ON, { kind: "idle" }, { status: "idle", unread: "idle" });
    const mark = row().querySelector(".row-terminal-activity .mac-status");
    expect(mark).toHaveAttribute("data-status", "unread");
    expect(mark).toHaveAttribute("aria-label", "ターミナル: 待機、未読");
    expect(row()).toHaveClass("is-unread");
  });
});

describe("a workspace row", () => {
  it("says its name and the Issue's icon, in the branch's place, when the Issue is known", () => {
    // `{name} {icon}` and then the pull request's mark. Neither the branch nor
    // the Issue's title is drawn in words: the icon says there is an Issue and
    // in which state, and everything else is in its tooltip.
    mount(WORKING_ON);
    const row = document.querySelector(".workspace-row:not(.is-scratch)");
    expect(row?.querySelector(".row-text")?.textContent).toBe("widget");
    expect(row?.querySelector(".row-label")?.textContent).toBe("widget");
    expect(row?.querySelector(".row-branch")).toBeNull();
    const mark = row?.querySelector(".row-issue-title");
    expect(mark?.querySelector("svg")?.getAttribute("data-glyph")).toBe(
      "issueOpen",
    );
    // No title text anywhere on the row: not in the mark, not after it.
    expect(mark?.textContent).toBe("");
    expect(row?.textContent).not.toContain("Tidy the picker");
    // The pull request is the trailing group's last mark; the Issue is not in
    // that group any more.
    const marks = row?.querySelector(".row-marks");
    expect(marks?.querySelector('[data-mark="issueOpen"]')).toBeNull();
    expect(marks?.lastElementChild).toHaveAttribute(
      "data-mark",
      "pullRequestDraft",
    );
    // The mark has no hover of its own. Everything the row no longer says in
    // words is in the row's tooltip: the number and the whole title, as the
    // link to the Issue, and the branch.
    expect(mark).not.toHaveAttribute("data-tooltip");
    expect(mark).not.toHaveAttribute("data-tooltip-lines");
    expect(rowTip()).toContainEqual({
      icon: "issueOpen",
      text: "#128 Tidy the picker",
      style: "muted",
      href: "https://github.com/example/widget/issues/128",
    });
    expect(tipFacts()).toContainEqual({
      icon: "branch",
      text: "feature/128-tidy",
    });
    // And in its accessible name, for whoever cannot hover.
    expect(mark).toHaveAttribute(
      "aria-label",
      "Issue #128、オープン: Tidy the picker",
    );
  });

  it("names a tracker's Issue's repository from its URL, not the workspace's own", () => {
    // `feature/acme/tracker#128-tidy` in a clone of example/widget: GitHub
    // answered acme/tracker#128, and the row says where it is.
    mount({
      workspaces: [
        {
          ...WORKING_ON.workspaces[0],
          branch: "feature/acme/tracker#128-tidy",
          repositoryUrl: "https://github.com/example/widget",
          issueRepository: { owner: "example", repository: "widget" },
          issue: knownItem("https://github.com/acme/tracker/issues/128", {
            title: "Tidy the picker",
          }),
        },
      ],
    });
    expect(tipFacts()).toContainEqual({
      icon: "repository",
      text: "acme/tracker の Issue",
    });
  });

  it("says its name and the branch, with the marks trailing, when the Issue is not known", () => {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "spike/rework",
          pullRequest: knownItem("https://github.com/example/widget/pull/9", {
            title: "Rework",
            pull: pullState(),
          }),
        },
      ],
    });
    const row = document.querySelector(".workspace-row:not(.is-scratch)");
    expect(row?.querySelector(".row-text")?.textContent).toBe(
      "widgetspike/rework",
    );
    expect(row?.querySelector(".row-branch")?.textContent).toBe("spike/rework");
    expect(row?.querySelector(".row-issue-title")).toBeNull();
    expect(
      row?.querySelector('.row-marks [data-mark="pullRequest"]'),
    ).not.toBeNull();
  });

  it("opens the Issue from its mark and from its icon", () => {
    const { openLink } = mount(WORKING_ON);
    const mark = document.querySelector(".row-issue-title") as HTMLElement;
    fireEvent.click(mark);
    fireEvent.click(mark.querySelector("svg") as unknown as HTMLElement);
    expect(openLink).toHaveBeenCalledTimes(2);
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/example/widget/issues/128",
      "w-1",
    );
  });

  it("spends no words on the Issue's number", () => {
    mount(WORKING_ON);
    const row = document.querySelector(".workspace-row:not(.is-scratch)");
    expect(row?.textContent).not.toContain("#128");
  });

  it("is the same one line for a workspace that is only a repository", () => {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "main",
          mainWorktree: "/projects/widget",
          repositoryUrl: "https://github.com/example/widget",
        },
      ],
    });
    expect(
      document.querySelectorAll(".workspace-row:not(.is-scratch) .row-text"),
    ).toHaveLength(1);
    expect(
      document.querySelector(".workspace-row:not(.is-scratch)")?.textContent,
    ).toBe("widgetmain");
  });

  it("says what the pull request is called in the row's tooltip, not the mark's", () => {
    // A branch that names no Issue can still have a pull request out from it,
    // and then the pull request is what the work is called. The mark has no
    // hover of its own; the row's tooltip says it, as the link to it.
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "spike/rework",
          pullRequest: knownItem("https://github.com/example/widget/pull/7", {
            title: "Rework the picker",
            pull: pullState(),
          }),
        },
      ],
    });
    expect(
      document.querySelector('.row-link-button[data-mark="pullRequest"]'),
    ).not.toHaveAttribute("data-tooltip-lines");
    expect(prLines()).toEqual([
      { icon: "pullRequest", text: "#7 Rework the picker" },
    ]);
    expect(rowTip()).toContainEqual({
      icon: "pullRequest",
      text: "#7 Rework the picker",
      style: "muted",
      href: "https://github.com/example/widget/pull/7",
    });
  });

  /**
   * One drawing per pull-request state, and they are GitHub's own.
   *
   * This used to be two drawings and four colours: `merged` had a silhouette
   * and the other three were told apart by hue alone. Four shapes is what lets
   * the Sidebar go grey at rest — a mark whose state lives only in its colour
   * cannot be greyed without losing the state, and greying everything but an
   * Agent's status is the whole point of the column. It is also what a person
   * who reads GitHub all day already knows by heart.
   */
  it.each([
    ["open", "pullRequest"],
    ["draft", "pullRequestDraft"],
    ["closed", "pullRequestClosed"],
    ["merged", "pullRequestMerged"],
  ] as const)("draws a %s pull request as GitHub draws it", (state, glyph) => {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          pullRequest: knownItem("https://github.com/example/widget/pull/9", {
            title: "Tidy the picker",
            state,
            pull: pullState(),
          }),
        },
      ],
    });
    const mark = document.querySelector(
      `.row-link-button[data-mark="${glyph}"]`,
    );
    expect(mark).toHaveAttribute(
      "aria-label",
      expect.stringContaining(`プルリクエスト #9、${ITEM_STATE_WORDS[state]}`),
    );
    expect(mark?.querySelector("svg")?.getAttribute("data-glyph")).toBe(glyph);
  });

  it.each([
    ["open", "issueOpen"],
    ["closed", "issueClosed"],
  ] as const)("draws a %s Issue as GitHub draws it", (state, glyph) => {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          issue: knownItem("https://github.com/example/widget/issues/128", {
            title: "Tidy the picker",
            state,
          }),
        },
      ],
    });
    const mark = document.querySelector(
      `.row-issue-title[data-mark="${glyph}"]`,
    );
    expect(mark).toHaveAttribute(
      "aria-label",
      expect.stringContaining(`Issue #128、${ITEM_STATE_WORDS[state]}`),
    );
    expect(mark?.querySelector("svg")?.getAttribute("data-glyph")).toBe(glyph);
  });

  it("gives every pull-request state a drawing of its own", () => {
    // Not four references to two pictures. If two states ever shared a
    // silhouette again, the grey column would stop saying which one it is.
    const drawn = new Set<string>();
    for (const state of ["open", "draft", "closed", "merged"] as const) {
      cleanup();
      mount({
        workspaces: [
          {
            workspaceId: aWorkspaceId("w-1"),
            pullRequest: knownItem("https://github.com/example/widget/pull/9", {
              title: "t",
              state,
              pull: pullState(),
            }),
          },
        ],
      });
      drawn.add(
        document.querySelector(".row-marks .row-link-button svg")?.innerHTML ??
          "",
      );
    }
    expect(drawn.size).toBe(4);
  });
});

/**
 * Whether anybody is still waiting on an answer in the pull request.
 *
 * A pull request whose review conversations are all resolved says nothing
 * about them, and one with any left open wears a small conversation mark over
 * its own, and the row's tooltip says how many — the same words the mark's
 * spoken name carries, from one list of facts.
 */
describe("a pull request's unresolved conversations", () => {
  function withConversations(unresolved: number, uncounted = 0) {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          pullRequest: knownItem("https://github.com/example/widget/pull/7", {
            title: "Rework the picker",
            pull: { conversations: { unresolved, uncounted } },
          }),
        },
      ],
    });
    return document.querySelector('.row-link-button[data-mark="pullRequest"]');
  }

  it("puts the conversation mark on the pull request mark", () => {
    const mark = withConversations(3);
    const badge = mark?.querySelector(".row-mark-badge");
    expect(badge).not.toBeNull();
    expect(badge?.getAttribute("data-glyph")).toBe("conversation");
    // The pull request's own drawing is still the mark's first, untouched.
    expect(mark?.querySelector("svg")?.getAttribute("data-glyph")).toBe(
      "pullRequest",
    );
  });

  it("says how many in the row's tooltip, and to a reader", () => {
    const mark = withConversations(3);
    expect(mark).not.toHaveAttribute("data-tooltip-lines");
    expect(prLines()).toEqual([
      { icon: "pullRequest", text: "#7 Rework the picker" },
      { icon: "conversation", text: "未解決の会話 3 件" },
    ]);
    expect(mark).toHaveAttribute(
      "aria-label",
      "プルリクエスト #7、オープン: Rework the picker\n未解決の会話 3 件",
    );
  });

  it("says one conversation in the singular", () => {
    withConversations(1);
    expect(JSON.stringify(prLines())).toContain('"未解決の会話 1 件"');
  });

  it("says it in the row's own tooltip too", () => {
    withConversations(2);
    const row = document.querySelector(".workspace-row:not(.is-scratch)");
    expect(
      JSON.parse(row?.getAttribute("data-tooltip-lines") ?? "[]"),
    ).toContainEqual({
      icon: "conversation",
      text: "未解決の会話 2 件",
      style: "muted",
    });
  });

  it("draws nothing and says nothing when every conversation is resolved", () => {
    const mark = withConversations(0);
    expect(mark?.querySelector(".row-mark-badge")).toBeNull();
    expect(prLines()).toEqual([
      { icon: "pullRequest", text: "#7 Rework the picker" },
    ]);
    expect(
      document
        .querySelector(".workspace-row:not(.is-scratch)")
        ?.getAttribute("data-tooltip-lines"),
    ).not.toContain("conversation");
  });

  it("draws nothing when there is no pull request to be about", () => {
    mount({
      workspaces: [
        { workspaceId: aWorkspaceId("w-1"), branch: "feature/128-tidy" },
      ],
    });
    expect(document.querySelector(".row-mark-badge")).toBeNull();
  });

  it("says a count read from one page of threads is only that", () => {
    const mark = withConversations(4, 150);
    expect(mark?.querySelector(".row-mark-badge")).not.toBeNull();
    expect(JSON.stringify(prLines())).toContain(
      '"未解決の会話 4 件、ほか未集計 150 件"',
    );
  });

  it("does not draw a conversation it did not count, but says it went uncounted", () => {
    const mark = withConversations(0, 150);
    expect(mark?.querySelector(".row-mark-badge")).toBeNull();
    expect(JSON.stringify(prLines())).toContain(
      '"未解決の会話 0 件、ほか未集計 150 件"',
    );
  });
});

/**
 * What the pull request's CI says.
 *
 * A failure wears a red cross and a run still going an amber dot, at the pull
 * request mark's bottom-right; a pass is said in words and not drawn, because
 * it is the ordinary case and asks nothing. Nothing is drawn or said when
 * nothing has reported. The words are the same in the row's tooltip and the
 * mark's spoken name, from one list of facts.
 */
describe("a pull request's CI", () => {
  function withChecks(checks: Checks | undefined, unresolved = 0) {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          pullRequest: knownItem("https://github.com/example/widget/pull/7", {
            title: "Rework the picker",
            pull: {
              conversations: { unresolved, uncounted: 0 },
              ...(checks === undefined ? {} : { checks }),
            },
          }),
        },
      ],
    });
    return document.querySelector('.row-link-button[data-mark="pullRequest"]');
  }

  function badges(mark: Element | null) {
    return [...(mark?.querySelectorAll(".row-mark-badge") ?? [])].map((badge) =>
      badge.getAttribute("data-glyph"),
    );
  }

  // The mark has no hover of its own; what it would have said is in the
  // row's tooltip.
  function hover(mark: Element | null) {
    expect(mark).not.toHaveAttribute("data-tooltip-lines");
    return prLines() as unknown;
  }

  it("wears a cross when it is failing, and says how many of how many", () => {
    const mark = withChecks(
      aChecks({ state: "failing", total: 12, failing: 3 }),
    );
    expect(badges(mark)).toEqual(["checksFailing"]);
    expect(hover(mark)).toEqual([
      { icon: "pullRequest", text: "#7 Rework the picker" },
      { icon: "checksFailing", text: "CI: 失敗（12 件のチェック中 3 件）" },
    ]);
    expect(mark).toHaveAttribute(
      "aria-label",
      "プルリクエスト #7、オープン: Rework the picker\nCI: 失敗（12 件のチェック中 3 件）",
    );
  });

  it("wears a dot while it is pending, and says how many have not finished", () => {
    const mark = withChecks(
      aChecks({ state: "pending", total: 12, pending: 4 }),
    );
    expect(badges(mark)).toEqual(["checksPending"]);
    expect(hover(mark)).toContainEqual({
      icon: "checksPending",
      text: "CI: 実行中（12 件のチェック中 4 件）",
    });
  });

  it("wears nothing when it is passing, and says so in words", () => {
    const mark = withChecks(aChecks({ state: "passing", total: 1 }));
    expect(badges(mark)).toEqual([]);
    expect(hover(mark)).toContainEqual({
      icon: "checksPassing",
      text: "CI: 成功（1 件のチェック）",
    });
  });

  it("says the verdict alone when none of the counted checks are in it", () => {
    const mark = withChecks(aChecks({ state: "failing", total: 5 }));
    expect(badges(mark)).toEqual(["checksFailing"]);
    expect(hover(mark)).toContainEqual({
      icon: "checksFailing",
      text: "CI: 失敗",
    });
  });

  it("draws nothing and says nothing when nothing has reported", () => {
    const mark = withChecks(undefined);
    expect(badges(mark)).toEqual([]);
    expect(JSON.stringify(hover(mark))).not.toContain("CI:");
  });

  it("sits beside the conversation badge, each saying its own line", () => {
    const mark = withChecks(
      aChecks({ state: "failing", total: 12, failing: 3 }),
      2,
    );
    expect(badges(mark)).toEqual(["conversation", "checksFailing"]);
    expect(hover(mark)).toEqual([
      { icon: "pullRequest", text: "#7 Rework the picker" },
      { icon: "conversation", text: "未解決の会話 2 件" },
      { icon: "checksFailing", text: "CI: 失敗（12 件のチェック中 3 件）" },
    ]);
  });

  it("says it in the row's own tooltip too", () => {
    withChecks(aChecks({ state: "pending", total: 3, pending: 1 }));
    const row = document.querySelector(".workspace-row:not(.is-scratch)");
    expect(
      JSON.parse(row?.getAttribute("data-tooltip-lines") ?? "[]"),
    ).toContainEqual({
      icon: "checksPending",
      text: "CI: 実行中（3 件のチェック中 1 件）",
      style: "muted",
    });
  });
});

/**
 * Which mark a row starts with.
 *
 * Two, where there were four. A repository and a worktree of one had marks of
 * their own and the column paid twice: three silhouettes to tell apart at
 * thirteen pixels, bought with a distinction that changes nothing about what
 * the row is or what can be done to it. Every Workspace is a folder you have
 * open. The one distinction left is *where* — a folder on another machine is a
 * different thing to open, to close and to run an Agent in.
 */
describe("the mark a workspace row starts with", () => {
  function leadingGlyph(): string | undefined {
    return (
      document
        .querySelector(".workspace-row:not(.is-scratch) .row-glyph svg")
        ?.getAttribute("data-glyph") ?? undefined
    );
  }

  it("is a folder, whatever kind of checkout the folder is", () => {
    for (const workspaces of [
      [{ workspaceId: aWorkspaceId("w-1") }],
      [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "main",
          mainWorktree: "/projects/widget",
          worktree: "/projects/widget",
        },
      ],
      [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          mainWorktree: "/projects/other",
          worktree: "/projects/widget",
        },
      ],
    ]) {
      mount({ workspaces });
      expect(leadingGlyph()).toBe("folder");
      cleanup();
    }
  });

  /** Being a worktree is still said — in words, where it is a fact and not a
      shape a person has to learn. */
  it("says a worktree is one in the row's facts, not in its mark", () => {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          mainWorktree: "/projects/other",
          worktree: "/projects/widget",
        },
      ],
    });
    const button = document.querySelector(
      "[data-tree-item-id='workspace:w-1']",
    );
    // On the one path line, after the path and subdued: no second bare path.
    expect(rowTip()).toContainEqual({
      text: "/projects/widget",
      style: "muted",
      copy: "/projects/widget",
      qualifier: "（ワークツリー元: /projects/other）",
      qualifierCopy: "/projects/other",
      qualifierCopyAfter: "/projects/other",
    });
    expect(rowTip().filter((line) => line.icon === "worktree")).toEqual([]);
    expect(button?.getAttribute("aria-label")).toContain(
      "/projects/other のワークツリー",
    );
  });

  it("offers no worktree removal for a folder inside one", () => {
    // The row is /projects/widget and the checkout it is in starts at
    // /projects, which is also the repository, so nothing here is a worktree
    // root and nothing is going to be deleted.
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "main",
          mainWorktree: "/projects",
          worktree: "/projects",
        },
      ],
    });
    expect(
      screen.queryByRole("button", { name: /Remove the worktree/u }),
    ).toBeNull();
  });

  it("is no link even when there is a repository behind it", () => {
    // The folder used to open the repository's page, and people pressed it
    // meaning to select the row. It is inert now: under the select button's
    // hit area, so a click on it is a click on the row.
    const { openLink } = mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "main",
          mainWorktree: "/projects/widget",
          worktree: "/projects/widget",
          repositoryUrl: "https://github.com/example/widget",
        },
      ],
    });
    expect(leadingGlyph()).toBe("folder");
    const glyph = document.querySelector(
      ".workspace-row:not(.is-scratch) .row-glyph",
    );
    expect(glyph?.tagName).toBe("SPAN");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button", { name: /on GitHub/u })).toBeNull();
    fireEvent.click(glyph!);
    expect(openLink).not.toHaveBeenCalled();
    // Its CSS does not raise it over the select button's hit area, which is
    // what makes a click on it land on the row in the app.
    const shell = readSheet("src/shell/styles/shell.css");
    expect(shell).not.toContain("row-glyph-button");
  });

  it("is inert, and not a control at all, when there is no repository", () => {
    // The row is selected by clicking it, because the select button's hit
    // area runs under the whole row.
    mount({
      workspaces: [{ workspaceId: aWorkspaceId("w-1"), branch: "main" }],
    });
    const glyph = document.querySelector(
      ".workspace-row:not(.is-scratch) .row-glyph",
    );
    expect(glyph?.tagName).toBe("SPAN");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button", { name: /on GitHub/u })).toBeNull();
  });

  it("leaves the trailing group to what the row is for, not what it is", () => {
    // What this is a checkout of is a line in the row's tooltip. Nothing in
    // the mark group draws it.
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "main",
          repositoryUrl: "https://github.com/example/widget",
        },
      ],
    });
    expect(document.querySelector(".row-mark-repository")).toBeNull();
    expect(
      document.querySelector(".row-marks [data-glyph='repository']"),
    ).toBeNull();
    expect(
      document.querySelector(".row-marks [data-glyph='worktree']"),
    ).toBeNull();
  });
});

describe("a workspace row, continued", () => {
  it("says only its name when there is nothing else to say", () => {
    mount({ workspaces: [] });
    const row = document.querySelector(".workspace-row:not(.is-scratch)");
    expect(row?.querySelector(".row-label")?.textContent).toBe("widget");
    expect(row?.querySelector(".row-branch")).toBeNull();
  });

  it("offers no repository button for a remote it cannot name a page for", () => {
    mount({
      workspaces: [{ workspaceId: aWorkspaceId("w-1"), branch: "main" }],
    });
    expect(screen.queryByRole("button", { name: /on GitHub/u })).toBeNull();
  });

  describe("getting rid of a workspace", () => {
    const worktree = (dirty: boolean | undefined) => ({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          // The row is /projects/widget, and so is the checkout it is in; the
          // repository is somewhere else. So this workspace is a worktree of
          // it, and it is the worktree's root rather than a folder inside it.
          mainWorktree: "/projects/other",
          worktree: "/projects/widget",
          ...(dirty === undefined ? {} : { dirty }),
        },
      ],
    });
    const close = () =>
      screen.queryByRole("button", {
        name: /^(ワークツリー )?widget を閉じる/u,
      });

    it("offers one close, and no second control that means the same thing", () => {
      // The row used to have a close *and* a trash, so whether a worktree
      // survived depended on which of the two you happened to press. There is
      // one button now, and one rule behind it.
      mount(worktree(true));
      expect(close()).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Remove the worktree/u }),
      ).toBeNull();
    });

    it("asks main to close it, whatever kind of workspace it is", () => {
      // The page no longer decides whether a worktree is deleted, or whether
      // to ask first. It could only decide it from a poll up to a minute old,
      // and the chords decided the same question somewhere else — one of the
      // two was always going to be the wrong one. See
      // `closeWorkspaceOrWorktree` in `main/shell/closeQuestions.ts`.
      for (const dirty of [false, true, undefined]) {
        const { closeWorkspace } = mount(worktree(dirty));
        fireEvent.click(close() as HTMLElement);
        expect(closeWorkspace).toHaveBeenCalledWith("w-1");
        expect(openModal).not.toHaveBeenCalled();
        cleanup();
        vi.clearAllMocks();
      }
    });

    /**
     * The button says which of the two closes it is. Closing a worktree
     * deletes the folder, and a control that says "workspace を閉じる" while
     * deleting a directory is a control that lies once and is never trusted
     * again. The ellipsis is the rest of the promise: a question may follow.
     */
    it("says it is a worktree it is about to close", () => {
      mount(worktree(true));
      const button = screen.getByRole("button", {
        name: "ワークツリー widget を閉じる",
      });
      // No hover of its own, and the row's tooltip does not describe what
      // the × would do: the button's name says it.
      expect(button).not.toHaveAttribute("data-tooltip");
      expect(JSON.stringify(rowTip())).not.toContain("ワークツリーを閉じる");
    });

    it("says only 'close' where nothing is going to be deleted", () => {
      // A plain folder, and a folder *inside* a worktree: `git worktree
      // remove` takes the checkout's root, so a row that is not that root is
      // closed and nothing on disk is touched.
      for (const workspaces of [
        [{ workspaceId: aWorkspaceId("w-1"), branch: "main" }],
        [
          {
            workspaceId: aWorkspaceId("w-1"),
            mainWorktree: "/projects/other",
            worktree: "/projects/widget/nested",
          },
        ],
      ]) {
        mount({ workspaces });
        const button = screen.getByRole("button", { name: "widget を閉じる" });
        // The × alone says "close", and the row's tooltip adds nothing.
        expect(button).not.toHaveAttribute("data-tooltip");
        expect(JSON.stringify(rowTip())).not.toContain("ワークツリーを閉じる");
        cleanup();
      }
    });

    it("retries a failed close through the same one close, not a second one", () => {
      // A close that failed is retried by asking for the same thing again —
      // and "the same thing" is main's one close, exactly as on the first
      // attempt. The page used to read `closing-failed` here and dispatch a
      // different intent, which is a rule the sidebar knew and the surface
      // pane did not: whether a retry went past the worktree rule depended on
      // which control you happened to press.
      const { closeWorkspace, dispatch } = mount(worktree(false), {
        kind: "failed",
        step: "terminal",
        diagnostic: "cleanup_failed",
      });
      fireEvent.click(close() as HTMLElement);
      expect(closeWorkspace).toHaveBeenCalledWith("w-1");
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("says in the row's tooltip that the × is a retry, once a close has failed", () => {
      // The × looks the same either way; that the last close stopped, and
      // why, is one line in the row's tooltip. The × has no hover.
      mount(worktree(false), {
        kind: "failed",
        step: "terminal",
        diagnostic: "cleanup_failed",
      });
      expect(close()).not.toHaveAttribute("data-tooltip");
      const lines = rowTip().filter((line) =>
        line.text.startsWith("閉じる処理を再試行: "),
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ icon: "warning", style: "danger" });
    });
  });

  it("opens the Issue and the pull request on GitHub", () => {
    const { openLink } = mount(WORKING_ON);

    fireEvent.click(
      document.querySelector(
        '.row-issue-title[data-mark="issueOpen"]',
      ) as HTMLElement,
    );
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/example/widget/issues/128",
      "w-1",
    );

    fireEvent.click(
      document.querySelector(
        '.row-link-button[data-mark="pullRequestDraft"]',
      ) as HTMLElement,
    );
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/example/widget/pull/210",
      "w-1",
    );
  });

  it("says nothing about an Issue when the workspace has none", () => {
    mount({
      workspaces: [{ workspaceId: aWorkspaceId("w-1"), branch: "main" }],
    });
    expect(screen.getByText("main")).toBeInTheDocument();
    expect(document.querySelector(".row-issue-title")).toBeNull();
  });

  it("says which Issue it is about, and why, when the look failed", () => {
    // A branch called feature/128-… is about Issue 128 whether or not GitHub
    // answered. Before this the row was indistinguishable from one about no
    // Issue at all, and the reason sat at the foot of the Sidebar naming none
    // of the rows it belonged to.
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/128-tidy",
          unavailable: {
            number: 128,
            reason: {
              message: "GitHub has no issue example/widget#128.",
              shown: "GitHub に example/widget#128 という Issue はありません。",
            },
          },
        },
      ],
    });
    // A mark rather than a sentence, and still on the row rather than only in
    // the tooltip: a failure nobody can see without hovering is a failure
    // nobody sees.
    const mark = document.querySelector(".row-mark-unavailable");
    expect(mark).toHaveAttribute(
      "aria-label",
      "#128 · GitHub に example/widget#128 という Issue はありません。",
    );
    // Why, in the row's tooltip; the mark has no hover of its own.
    expect(mark).not.toHaveAttribute("data-tooltip");
    expect(tipFacts()).toContainEqual({
      icon: "warning",
      text: "使用不可: #128 · GitHub に example/widget#128 という Issue はありません。",
    });
    // The branch is still said; it is the fact this row is named by.
    expect(screen.getByText("feature/128-tidy")).toBeInTheDocument();
    // And no Issue mark, because DevHub does not know the state to draw.
    expect(document.querySelector(".row-issue-title")).toBeNull();
  });

  it("gives the reason alone when the failure never reached an Issue number", () => {
    // git that would not run, or a remote that is not a GitHub repository:
    // there is a question and no number to put on it, so leading with `#undefined`
    // would be worse than leading with the sentence.
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          unavailable: {
            reason: {
              message:
                "DevHub could not read this repository: fatal: detected dubious ownership",
              shown:
                "Git がこのフォルダのリポジトリを読み込めませんでした。fatal: detected dubious ownership",
            },
          },
        },
      ],
    });
    const note = document
      .querySelector(".workspace-row:not(.is-scratch)")
      ?.querySelector(".row-mark-unavailable")
      ?.getAttribute("aria-label");
    expect(note).toMatch(/^Git が.*detected dubious ownership/u);
    expect(note).not.toMatch(/undefined|^#/u);
  });

  it("says from when it is read where GitHub's limit holds it back, with nothing turning", () => {
    const until = new Date();
    until.setHours(until.getHours() + 1, 5, 0, 0);
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/7-x",
          pending: { number: 7, until: until.getTime() },
        },
      ],
    });
    expect(document.querySelector(".row-marks > .mac-spinner")).toBeNull();
    expect(document.querySelector(".row-mark-unavailable")).toBeNull();
    expect(tipFacts()).toContainEqual({
      text: `#7 は GitHub のレート制限のため、${clockTime(until.getTime(), Date.now())} 以降に読み込み`,
    });
  });
});

/**
 * How bright a row's marks are when nobody is pointing at them.
 *
 * A row has marks at both ends — the folder, repository or worktree glyph on
 * the left, GitHub's Issue and pull-request marks on the right — and they are
 * read in one glance, down a column, as one thing. So they rest at one ink.
 * They did not: the leading glyph sat at `--secondary` and the trailing marks
 * at `--tertiary`, which is twice the ink on the left of every row, and the
 * eye read the difference as the folder being the point.
 *
 * The assertion is on the stylesheet because that is where the fact lives; the
 * marks are `currentcolor` all the way down, and jsdom resolves no custom
 * property, so there is nothing to measure on a rendered node.
 */
describe("the ink every mark in a row rests at", () => {
  // Vitest runs from the package root, and these are files rather than modules
  // a jsdom test can import.
  const shell = readSheet("src/shell/styles/shell.css");
  const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");

  it("is the secondary ink, with no token of its own", () => {
    // Two inks carry text and marks (`docs/design-language.md`): a mark at
    // rest is the second, by its name and not by a token standing for it.
    expect(tokens).not.toMatch(/--row-glyph-ink\s*:/);
    expect(shell).not.toContain("var(--row-glyph-ink)");
  });

  it("is what an unlit state falls back to, so no state is brighter at rest", () => {
    // A pull request with no colour of its own — a draft — must rest exactly
    // where a folder rests, not one step up or down.
    expect(shell).toContain("color: var(--state-ink, var(--secondary));");
    expect(shell).not.toContain("var(--state-ink, var(--tertiary))");
    expect(shell).not.toContain("var(--state-ink, var(--primary))");
  });
});

/**
 * A row's leading geometry, and the indent that says whose Agent a row is.
 *
 * The arrangement is one thing and it is stated once, in `tokens.css`:
 *
 *     [ icon ][ the Workspace's words … ]
 *              [ icon ][ the Agent's words … ]
 *
 * An Agent is indented and no guide is drawn: its status mark stands under
 * its Workspace's name, and its words follow one gap on, as a Workspace's
 * follow its folder. In the rail the indent
 * and the words come off and every mark stands in the one column.
 *
 * jsdom resolves neither `calc` nor a custom property, so the numbers are
 * resolved from the tokens themselves and the expressions are checked to be
 * written in those terms — which is what keeps the two halves of this from
 * drifting: a stylesheet that stopped reading the token would fail the second
 * half, and a token whose value moved would fail the first.
 */
describe("a row's leading columns: the rail's, and the tree grown out of it", () => {
  const shell = readSheet("src/shell/styles/shell.css");
  const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
  const reorder = readFileSync("src/shell/styles/reorder.css", "utf8");

  /** One `--name: 12px;` out of the stylesheet, as a number. */
  function pixels(source: string, name: string): number {
    const match = new RegExp(`${name}: (\\d+)px;`, "u").exec(source);
    if (!match?.[1]) throw new Error(`${name} is not a plain px value`);
    return Number(match[1]);
  }
  /** One `--name: var(--space-N);` resolved through the spacing scale. */
  function spacing(source: string, name: string): number {
    const match = new RegExp(`${name}: var\\((--space-\\d)\\);`, "u").exec(
      source,
    );
    if (!match?.[1]) throw new Error(`${name} is not a spacing step`);
    return pixels(tokens, match[1]);
  }

  const gap = pixels(tokens, "--space-2");

  /**
   * Where a row's marks land from the pane's leading edge — in the rail and
   * expanded (the overlay and the docked column, which are one layout) — in
   * one chrome, through the expressions the stylesheets are
   * written in. The rail's width is main's (`windowLayout.sidebarColumnWidth`):
   * the glyph column and 12px either side with a title bar, the traffic
   * lights' 76px without.
   */
  function geometry(titleBar: "shown" | "hidden") {
    const glyph = pixels(tokens, "--icon-size");
    const rowHeight = pixels(tokens, "--row-height");
    const scrollInset = spacing(tokens, "--sidebar-scroll-inset");
    const rail = titleBar === "shown" ? glyph + 2 * 12 : 76;
    // `--sidebar-row-inset`: half the rail, less half a glyph, past the
    // scroll region's own inset.
    const rowInset = (rail - glyph) / 2 - scrollInset;
    const expanded = scrollInset + rowInset;
    // The rail: `--sidebar-rail-air`, then the entry's own padding.
    const air = (rail - rowHeight) / 2;
    const railed = air + (rowHeight - glyph) / 2;
    const words = expanded + glyph + gap;
    // `--sidebar-agent-indent`: one glyph and one gap.
    const indent = glyph + gap;
    const agentIcon = expanded + indent;
    return {
      expanded,
      railed,
      words,
      /** The rail takes the indent off: an Agent at its Workspace's x. */
      railAgent: railed,
      agentIcon,
      indent,
      agentWords: agentIcon + glyph + gap,
    };
  }

  /**
   * Compact mode turned on or off moves no Workspace sideways: the expanded
   * column puts its icon column where the rail centres it.
   */
  it("puts every Workspace's mark at the rail's x, in either chrome", () => {
    for (const titleBar of ["shown", "hidden"] as const) {
      const at = geometry(titleBar);
      expect(at.expanded).toBe(at.railed);
    }
    expect(geometry("shown").expanded).toBe(12);
    expect(geometry("shown").words).toBe(36);
    expect(geometry("hidden").expanded).toBe(30);
  });

  /**
   * Expanded, an Agent is indented under its Workspace's name; in the rail it
   * stands at its Workspace's x, and the indent is the one distance the tree
   * grows in by.
   */
  it("indents an Agent under its Workspace's name", () => {
    for (const titleBar of ["shown", "hidden"] as const) {
      const at = geometry(titleBar);
      expect(at.agentIcon).toBe(at.words);
      expect(at.agentWords - at.agentIcon).toBe(at.words - at.expanded);
      expect(at.railAgent + at.indent).toBe(at.agentIcon);
    }
    expect(geometry("shown").agentIcon).toBe(36);
    expect(geometry("shown").agentWords).toBe(60);
  });

  it("is one arrangement, declared once", () => {
    expect(tokens).toContain(
      "--sidebar-row-inset: calc(\n    (var(--sidebar-rail-collapsed-width) - var(--icon-size)) / 2 -\n      var(--sidebar-scroll-inset)\n  );",
    );
    expect(tokens).not.toContain("--sidebar-tree-");
    expect(tokens).toContain(
      "--sidebar-agent-indent: calc(var(--icon-size) + var(--space-2));",
    );
    expect(tokens).toContain(
      "--sidebar-text-inset: calc(\n    var(--sidebar-row-inset) + var(--sidebar-agent-indent)\n  );",
    );
    expect(tokens).toContain(
      "--sidebar-agent-text-inset: calc(\n    var(--sidebar-text-inset) + var(--sidebar-agent-indent)\n  );",
    );
    // On `.app-shell`, where the rail's width they are
    // written in terms of is also declared: a custom property resolves its
    // own `var()`s where it is *declared*, so the same expression at `:root`
    // inherits down as nothing.
    const at = tokens.indexOf("--sidebar-agent-text-inset:");
    expect(tokens.lastIndexOf(".app-shell {", at)).toBeGreaterThan(
      tokens.lastIndexOf(":root {", at),
    );
    expect(tokens).not.toContain("--sidebar-rail-width");
    expect(shell).not.toContain(".row-rail");
    expect(shell).toContain("  padding-inline: var(--sidebar-row-inset) 0;");
    expect(shell).toContain("  margin-left: var(--sidebar-agent-indent);");
    expect(shell).toContain(
      '.sidebar[data-collapsed="true"] .sidebar-row {\n  padding-inline: calc((var(--sidebar-rail-entry) - var(--icon-size)) / 2);\n}',
    );
    expect(shell).toContain(
      '.sidebar[data-collapsed="true"] .sidebar-scroll-region {\n  --sidebar-rail-air: calc(\n    (var(--sidebar-rail-collapsed-width) - var(--sidebar-rail-entry)) / 2\n  );',
    );
    expect(reorder).toContain("  left: var(--sidebar-text-inset);");
    expect(reorder).toContain("  left: var(--sidebar-agent-text-inset);");
  });

  /** The indent says the level: no connector line and no tree guide. */
  it("draws no guide: an Agent's row is indented and nothing more", () => {
    expect(shell).not.toMatch(/\.agent-row[^{]*::(before|after)/u);
    expect(shell).not.toMatch(/sidebar-tree-(guide|elbow)-in/u);
    expect(shell).toContain(
      '.sidebar[data-collapsed="true"] .agent-row .row-glyph {\n  margin-left: 0;\n}',
    );
  });

  /**
   * The tree grows in as the Sidebar grows out of the rail, and folds back as
   * it retracts: a transition of one number (`--sidebar-fold`), so turned
   * round half way it goes on from where it is drawn, and by a transform
   * alone, so nothing is laid out twice and no row moves vertically.
   */
  it("grows the indent in with the card, from wherever it is drawn", () => {
    const ruleOf = (selector: string) => {
      const at = shell.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThan(-1);
      return shell.slice(at, shell.indexOf("}", at));
    };
    const row = ".agent-row .row-head";
    const growing = ruleOf(`.sidebar[data-tree="growing"] ${row}`);
    expect(growing).toMatch(
      /transition: --sidebar-fold calc\(var\(--motion-base\) \* var\(--motion-travel\)\)\s*var\(--ease-enter\);/u,
    );
    expect(growing).not.toContain("--sidebar-fold:");
    const shrinking = ruleOf(`.sidebar[data-tree="shrinking"] ${row}`);
    expect(shrinking).toContain("--sidebar-fold: 1;");
    expect(shrinking).toMatch(
      /transition: --sidebar-fold calc\(var\(--motion-exit\) \* var\(--motion-travel\)\)\s*var\(--ease-exit\);/u,
    );
    // From the rail, where it is folded, to out of it, where it is not.
    expect(ruleOf(`.sidebar[data-collapsed="true"] ${row}`)).toContain(
      "--sidebar-fold: 1;",
    );
    expect(shell).toMatch(
      /@property --sidebar-fold \{[^}]*inherits: false;\s*initial-value: 0;/u,
    );
    // The indent opens from the rail's x, by exactly the indent.
    expect(ruleOf(`.sidebar[data-tree] ${row}`)).toMatch(
      /transform: translateX\(\s*calc\(-1 \* var\(--sidebar-fold\) \* var\(--sidebar-agent-indent\)\)\s*\);/u,
    );
  });

  /**
   * And no mark moves down: the section heading is the rail's rule in the
   * docked column too, with the rail's air either side, so every row below it
   * is at one height in both. The words stay in the document for whoever
   * reads the list without seeing it.
   */
  it("is headed by its section's words on a row of its own, which the rail keeps as an empty line", () => {
    const heading = /\.sidebar-section-heading \{([^}]*)\}/.exec(shell)?.[1];
    expect(heading).toContain("min-height: var(--row-height);");
    const words = /\.sidebar-section-heading h2 \{([^}]*)\}/.exec(shell)?.[1];
    expect(words).toContain("color: var(--secondary);");
    expect(words).toContain("font-size: var(--text-caption);");
    // Collapsed, the line stays and only stops showing: the rows under it
    // are at the y they have in the open Sidebar.
    const railed =
      /\.sidebar\[data-collapsed="true"\] \.sidebar-section-heading \{([^}]*)\}/.exec(
        shell,
      )?.[1];
    expect(railed).toContain("visibility: hidden;");
    expect(railed).not.toContain("display");
  });
});

/**
 * A hover is for what a control's look does not say. The section's + and its
 * Issue mark, a row's ×, and the status marks are what they look like, so none
 * of them reads its label back on hover; the pointer on a row's control is the
 * pointer on its row.
 */
describe("the hovers the Sidebar does not raise", () => {
  it("reads no section action and no status mark back", () => {
    mount(WORKING_ON, { kind: "idle" }, { status: "idle", unread: "idle" });
    for (const name of ["Issue をアサイン", "ワークスペースピッカーを開く"]) {
      expect(screen.getByRole("button", { name })).not.toHaveAttribute(
        "data-tooltip",
      );
    }
    const marks = document.querySelectorAll(".mac-status");
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) {
      expect(mark).not.toHaveAttribute("data-tooltip");
      expect(mark).not.toHaveAttribute("data-tooltip-lines");
    }
  });

  /**
   * Nothing small inside a row has a hover of its own — not the Issue or pull
   * request mark, the unavailable or dev-container mark, the spinner, +, × or
   * stop. The only element that raises a tooltip in a row is the row.
   */
  it("raises no tooltip from any element inside a row but the row", () => {
    const { container } = renderEverything();
    const rows = container.querySelectorAll(".sidebar-row");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(
        row.querySelectorAll("[data-tooltip], [data-tooltip-lines]"),
      ).toHaveLength(0);
    }
    // And every one of them is in the row's own tooltip instead.
    const facts = tipFacts();
    expect(facts).toContainEqual({
      icon: "issueOpen",
      text: "#128 Tidy the picker",
    });
    expect(facts).toContainEqual({
      icon: "pullRequestDraft",
      text: "#210 Tidy the picker, at last",
    });
    expect(rowTip()[0]).toEqual({ text: "widget", style: "name" });
    expect(JSON.stringify(facts)).not.toContain("ワークツリーを閉じる");
    // The repository, then the one path line: the folder written with `~`,
    // and the checkout it is a worktree of on the same line, with `~` too.
    // Each carries its absolute path for the copy button beside it.
    const repositoryAt = facts.findIndex((line) => line.icon === "repository");
    expect(rowTip()[repositoryAt + 1]).toEqual({
      text: "~/src/widget-tooltips",
      style: "muted",
      copy: "/Users/me/src/widget-tooltips",
      qualifier: "（ワークツリー元: ~/src/widget）",
      qualifierCopy: "/Users/me/src/widget",
      qualifierCopyAfter: "~/src/widget",
    });
    expect(facts.filter((line) => line.text.includes("/Users/me"))).toEqual([]);
    // Projects wear a mark like every other fact line.
    expect(facts).toContainEqual({
      icon: "project",
      text: "Projects: Roadmap — In progress",
    });
  });

  it("puts Reading #N in the row's tooltip, and not on the spinner", () => {
    mount({
      workspaces: [
        {
          workspaceId: aWorkspaceId("w-1"),
          branch: "feature/7-x",
          pending: { number: 7 },
        },
      ],
    });
    const spinner = document.querySelector(".row-marks > .mac-spinner");
    expect(spinner).not.toBeNull();
    expect(spinner).not.toHaveAttribute("data-tooltip");
    expect(tipFacts()).toContainEqual({ text: "#7 を読み込み中" });
  });
});

/** A row with everything a row can carry: an Issue, a pull request, a
    worktree it would remove, its terminals and an Agent whose
    stop failed. */
function renderEverything() {
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch: vi.fn(),
    openLink: vi.fn(),
    closeWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    agentProfiles: { availability: "degraded", profiles: [] },
    repositoryStatus: {
      workspaces: [
        {
          ...WORKING_ON.workspaces[0],
          issue: {
            ...WORKING_ON.workspaces[0]!.issue!,
            boards: [
              { ref: "example/3", title: "Roadmap", lane: "In progress" },
            ],
          },
          mainWorktree: "/Users/me/src/widget",
          worktree: "/Users/me/src/widget-tooltips",
          repositoryUrl: "https://github.com/example/widget",
        },
      ],
    },
    usageLimits: { clis: [] },
    appearance: undefined,
    board: undefined,
  });
  const snapshot = {
    ...SNAPSHOT,
    workspaces: SNAPSHOT.workspaces.map((workspace) =>
      workspace.id !== "w-1"
        ? workspace
        : {
            ...workspace,
            root: "/Users/me/src/widget-tooltips",
            displayRoot: "~/src/widget-tooltips",
            terminals: { status: "working" },
            agents: [
              agentWire({
                name: "Claude 1",
                drawn: { status: "idle", unread: undefined },
                close: {
                  kind: "failed",
                  step: "agents",
                  diagnostic: "close_agents_unknown",
                },
              }),
            ],
          },
    ),
  } as unknown as AppSnapshotWire;
  return render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshot} />
    </SidebarContext.Provider>,
  );
}
