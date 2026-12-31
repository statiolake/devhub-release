// @vitest-environment jsdom

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueFolderRequest } from "../../ipc/workspaceOpening";
import type { GitHubItem } from "../../model/github";
import { itemAt } from "../../model/github.testKit";
import { worktreeDirectory } from "../../model/worktrees";
import type { PickerValue } from "./PickerContext";
import { PickerContext } from "./PickerContext";
import { IssueAssignmentPicker } from "./IssueAssignmentPicker";
import { hostPlatform } from "../../model/keyNotation";
import { aPickerValue, pastSessions } from "./pickerValue.testKit";
import { aProfileWire } from "../../ipc/appShell.testKit";

const MAC = hostPlatform() === "mac";

afterEach(cleanup);

const ISSUE = "https://github.com/example/widget/issues/128";
const PULL_REQUEST = "https://github.com/example/widget/pull/128";

/** Main's half of the folder step, as far as the flow can tell. */
function preparedFolder() {
  return vi.fn((request: IssueFolderRequest) => {
    return Promise.resolve(
      request.branch === undefined
        ? request.place
        : {
            ...request.place,
            path: worktreeDirectory(
              request.place.path,
              request.item,
              request.branch,
            ),
          },
    );
  });
}

/** A search that finds no clone of the repository. */
const noClone = () =>
  vi.fn().mockResolvedValue({ repositories: [], unanswered: undefined });

function mount(overrides: Partial<PickerValue> = {}) {
  const assignIssue = vi.fn().mockResolvedValue(undefined);
  const prepareIssueFolder = preparedFolder();
  // The page's own way to open or select anything. The flow must not reach
  // for it: the folder is opened by `assignIssue`, with the agent.
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const findIssueRepositories = vi.fn().mockResolvedValue({
    repositories: [
      {
        place: { kind: "local", path: "/projects/widget" },
        worktrees: [{ kind: "local", path: "/projects/widget" }],
      },
    ],
    unanswered: undefined,
  });
  const cloneRepository = vi.fn().mockResolvedValue("/projects/widget");
  // Nothing has a branch yet, so the flow offers `feature/128-wip` and the root
  // checkout.
  const assignmentBranch = vi.fn().mockResolvedValue({ reachable: false });
  const fetchForAssignment = vi.fn().mockResolvedValue("fetched");
  const onDismiss = vi.fn();
  const value = aPickerValue({
    agentProfiles: {
      availability: "available",
      profiles: [
        {
          id: "claude",
          displayName: "Claude",
          kind: "claude",
          presentation: "tui",
        },
        {
          id: "cursor",
          displayName: "Cursor",
          kind: "cursor",
          presentation: "tui",
        },
      ],
    },
    dispatch,
    findIssueRepositories,
    cloneRepository,
    prepareIssueFolder,
    assignIssue,
    projectDefaultDirectory: vi.fn().mockResolvedValue("/projects"),
    cloneParentDirectories: vi.fn().mockResolvedValue({
      folders: ["/projects", "/code/github"],
      unanswered: undefined,
    }),
    assignmentBranch,
    fetchForAssignment,
    listAgentSessions: vi.fn().mockResolvedValue([]),
    missingAgentClis: vi.fn().mockResolvedValue({}),
    previewAgentSession: vi.fn().mockResolvedValue([]),
    agentActions: vi.fn().mockResolvedValue([
      { id: "implement", displayName: "Work on it", trigger: "issue" },
      // A workspace button's action, in the same list. It is not an answer to
      // "what should the agent do with this Issue", so it must not be a row.
      { id: "commit_changes", displayName: "Commit", trigger: "commit" },
    ]),
    ...overrides,
  });
  const drawn = (given: PickerValue) => (
    <PickerContext.Provider value={given}>
      <IssueAssignmentPicker onDismiss={onDismiss} />
    </PickerContext.Provider>
  );
  const view = render(drawn(value));
  return {
    /** The flow drawn again, with the context changed. */
    rerender: (next: Partial<PickerValue>) => {
      view.rerender(drawn({ ...value, ...next }));
    },
    assignIssue,
    dispatch,
    prepareIssueFolder: value.prepareIssueFolder as ReturnType<
      typeof preparedFolder
    >,
    findIssueRepositories,
    cloneRepository,
    assignmentBranch,
    fetchForAssignment: value.fetchForAssignment as typeof fetchForAssignment,
    onDismiss,
  };
}

/**
 * Take the row that names something, rather than the pinned action.
 *
 * With nothing typed the picker leads with its pinned rows ("Clone…" here), so
 * Return would take one of those.
 */
async function choose(dialogName: RegExp, rowName: string | RegExp) {
  await screen.findByRole("dialog", { name: dialogName });
  // Found, not got: a sheet can be up before all of its rows are.
  fireEvent.click(await screen.findByRole("option", { name: rowName }));
}

/** The branch question answered with a new branch in a worktree of its own. */
const chooseNewWorktree = () =>
  choose(
    /example\/widget#128 の作業場所/u,
    /feature\/128-wip を新しいワークツリーに作成/u,
  );

/** The branch question answered with the root checkout as it is. */
const chooseRoot = () =>
  choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);

/** A folder nobody offered is typed, and the clone is made in it. */
async function clonesIntoTyped(
  cloneRepository: ReturnType<typeof mount>["cloneRepository"],
) {
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "/elsewhere/scratch" },
  });
  fireEvent.click(
    screen.getByRole("option", { name: /上に入力したフォルダにクローン/u }),
  );
  await chooseRoot();
  await vi.waitFor(() => {
    expect(cloneRepository).toHaveBeenCalledWith(
      "https://github.com/example/widget.git",
      "/elsewhere/scratch",
      expect.any(AbortSignal),
    );
  });
}

async function answer(
  name: string | RegExp,
  text?: string,
  modifiers: { metaKey?: boolean; ctrlKey?: boolean } = {},
) {
  const dialog = await screen.findByRole("dialog", { name });
  if (text !== undefined) {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  }
  fireEvent.keyDown(dialog, { key: "Enter", ...modifiers });
}

/** The rows on screen, by their titles, in order. */
function rowTitles(): readonly (string | null | undefined)[] {
  return screen
    .getAllByRole("option")
    .map((row) => row.querySelector(".mac-list-title")?.textContent);
}

/** A refusal in the shape main's actually arrives in. */
function refusal(summary: string): Error {
  return new Error(
    `Error: ${JSON.stringify({
      code: "workspace_unavailable",
      summary,
      module: "app",
      timestampMs: 0,
      runtimeVersion: "0.1.0",
      actions: [],
    })}`,
  );
}

describe("assigning an Issue", () => {
  it("makes the folder, asks which agent, then opens it with the agent and the Issue", async () => {
    // The repository is not asked because there is exactly one clone.
    const { prepareIssueFolder, assignIssue, dispatch } = mount();

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    await screen.findByRole("dialog", {
      name: /example\/widget#128 のエージェント/u,
    });

    expect(prepareIssueFolder).toHaveBeenCalledWith(
      {
        item: itemAt(ISSUE),
        place: { kind: "local", path: "/projects/widget" },
        branch: "feature/128-wip",
        origin: "fetched",
      },
      expect.any(AbortSignal),
    );
    expect(assignIssue).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();

    await answer(/example\/widget#128 のエージェント/u);

    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith({
        kind: "agent",
        item: itemAt(ISSUE),
        place: { kind: "local", path: "/projects/widget_128" },
        profileId: "claude",
        actionId: "implement",
      });
    });
    expect(prepareIssueFolder).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("offers Just open the editor after the New rows, and opens the folder with no agent", async () => {
    const { assignIssue, prepareIssueFolder, dispatch } = mount();

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    await screen.findByRole("dialog", {
      name: /example\/widget#128 のエージェント/u,
    });
    const rows = await screen.findAllByRole("option");
    expect(rows[0]).toHaveTextContent(/Claude/u);
    expect(rows[2]).toHaveTextContent(/エディタだけを開く/u);

    fireEvent.click(
      screen.getByRole("option", { name: /エディタだけを開く/u }),
    );

    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith({
        kind: "editor",
        item: itemAt(ISSUE),
        place: { kind: "local", path: "/projects/widget_128" },
      });
    });
    expect(assignIssue).toHaveBeenCalledTimes(1);
    expect(prepareIssueFolder).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("asks the agent question in New Agent's words, with the Issue in the title", async () => {
    mount();

    await answer("Issue をアサイン", ISSUE);
    await chooseRoot();

    const dialog = await screen.findByRole("dialog", {
      name: /example\/widget#128 のエージェント/u,
    });
    expect(dialog).not.toHaveTextContent(/以前のセッションを続けて/u);
    expect(dialog).toHaveTextContent(
      "エージェントはこのフォルダで起動します。",
    );
    expect(dialog).not.toHaveTextContent(/TUI と GUI/u);
  });

  it("launches the agent chosen with no presentation, whatever is held", async () => {
    const { assignIssue } = mount();

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    const dialog = await screen.findByRole("dialog", {
      name: /example\/widget#128 のエージェント/u,
    });
    fireEvent.keyDown(dialog, {
      key: MAC ? "Meta" : "Control",
      ...COMMAND_HELD,
    });
    expect(
      screen.getByRole("option", { name: /Claude/u }),
    ).not.toHaveTextContent(/TUI|GUI/u);
    fireEvent.keyUp(dialog, { key: MAC ? "Meta" : "Control" });
    await answer(
      /example\/widget#128 のエージェント/u,
      undefined,
      COMMAND_HELD,
    );

    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith(
        expect.objectContaining({ profileId: "claude" }),
      );
    });
    expect(assignIssue.mock.calls[0]?.[0]).not.toHaveProperty("presentation");
  });

  it("asks which repository only when there are two of them", async () => {
    const { prepareIssueFolder } = mount({
      findIssueRepositories: vi.fn().mockResolvedValue({
        repositories: [
          {
            place: { kind: "local", path: "/projects/widget" },
            worktrees: [{ kind: "local", path: "/projects/widget" }],
          },
          {
            place: { kind: "local", path: "/other/widget" },
            worktrees: [{ kind: "local", path: "/other/widget" }],
          },
        ],
        unanswered: undefined,
      }),
    });

    await answer("Issue をアサイン", ISSUE);
    await choose(/どの example\/widget/u, /\/other\/widget/u);
    await chooseRoot();

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          item: itemAt(ISSUE),
          place: { kind: "local", path: "/other/widget" },
          origin: "fetched",
        },
        expect.any(AbortSignal),
      );
    });
  });

  it("opens the worktree a branch is already checked out in, where it is", async () => {
    const { prepareIssueFolder } = mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "alice/fix-the-crash",
        reachable: true,
        checkedOutAt: "/projects/widget_alice_fix-the-crash",
      }),
    });

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(
      /の作業場所/u,
      /alice\/fix-the-crash をそのワークツリーで開く/u,
    );

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          item: itemAt(PULL_REQUEST),
          place: {
            kind: "local",
            path: "/projects/widget_alice_fix-the-crash",
          },
          origin: "fetched",
        },
        expect.any(AbortSignal),
      );
    });
  });

  it("keeps the machine on every step once the clone is on one", async () => {
    const place = {
      kind: "ssh",
      host: "build.example.com",
      path: "/srv/widget",
    };
    const assignmentBranch = vi.fn().mockResolvedValue({ reachable: false });
    const listAgentSessions = vi.fn().mockResolvedValue([]);
    const { prepareIssueFolder } = mount({
      findIssueRepositories: vi.fn().mockResolvedValue({
        repositories: [
          {
            place,
            worktrees: [place],
          },
        ],
        unanswered: undefined,
      }),
      assignmentBranch,
      listAgentSessions,
    });
    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    await screen.findByRole("dialog", { name: /のエージェント/u });

    expect(prepareIssueFolder).toHaveBeenCalledWith(
      expect.objectContaining({ place, branch: "feature/128-wip" }),
      expect.any(AbortSignal),
    );
    expect(assignmentBranch).toHaveBeenCalledWith(
      itemAt(ISSUE),
      place,
      expect.any(AbortSignal),
    );
    // By the agent step once it is shown, so not necessarily yet as it appears.
    await vi.waitFor(() => {
      expect(listAgentSessions).toHaveBeenCalledWith(
        { ...place, path: "/srv/widget_128" },
        "claude",
      );
    });
  });

  it("stops before the branch question for a fork's branch this clone cannot reach", async () => {
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "patch-1",
        fork: "alice/widget",
        reachable: false,
        pullRequestState: "open",
      }),
    });

    await answer("Issue をアサイン", PULL_REQUEST);

    expect(
      await screen.findByText(
        "patch-1 は alice/widget にあり、このクローンにはそのリモートがないため、example/widget#128 をここにチェックアウトできません。",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", { name: /の作業場所/u })).toBeNull();
  });

  it("stops before the branch question for a merged pull request whose branch was deleted", async () => {
    const { prepareIssueFolder } = mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "claude/auto-detect-container-ports",
        reachable: false,
        pullRequestState: "merged",
      }),
    });

    await answer(
      "Issue をアサイン",
      "https://github.com/example/widget/pull/3",
    );

    expect(
      await screen.findByText(
        "example/widget#3 はマージ済みのプルリクエストで、そのブランチ claude/auto-detect-container-ports はもう存在しません。",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", { name: /の作業場所/u })).toBeNull();
    expect(screen.queryByText(/feature\/3-wip/u)).toBeNull();
    expect(prepareIssueFolder).not.toHaveBeenCalled();
  });

  it("offers an open pull request's head and no new branch", async () => {
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "patch-1",
        reachable: true,
        pullRequestState: "open",
      }),
    });

    await answer("Issue をアサイン", PULL_REQUEST);
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(rowTitles()).toEqual([
      "patch-1 を新しいワークツリーで開く",
      "patch-1 をルートのチェックアウトで開く",
      "ルートのチェックアウトをそのまま開く",
    ]);
    expect(screen.queryByText("選択できるものはありません。")).toBeNull();
  });

  it("offers a new branch, and says nothing is missing, for an Issue with no branch anywhere", async () => {
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/3-wip",
        reachable: false,
      }),
    });

    await answer(
      "Issue をアサイン",
      "https://github.com/example/widget/issues/3",
    );
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(screen.queryByText(/no longer exists|on neither/u)).toBeNull();
    expect(screen.queryByText("選択できるものはありません。")).toBeNull();
    expect(rowTitles()).toEqual([
      "ルートのチェックアウトをそのまま開く",
      "feature/3-wip を新しいワークツリーに作成",
      "feature/3-wip をルートのチェックアウトに作成",
    ]);
    expect(screen.getAllByRole("option")[0]).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("never opens on a row that makes a branch, and still reaches one by the arrows", async () => {
    const { prepareIssueFolder } = mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/3-wip",
        reachable: false,
      }),
    });

    await answer(
      "Issue をアサイン",
      "https://github.com/example/widget/issues/3",
    );
    const sheet = await screen.findByRole("dialog", {
      name: /の作業場所/u,
    });
    const selected = () =>
      screen
        .getAllByRole("option")
        .find((row) => row.getAttribute("aria-selected") === "true")
        ?.querySelector(".mac-list-title")?.textContent;
    expect(selected()).toBe("ルートのチェックアウトをそのまま開く");
    // Up from the top wraps to the last row; Down from there to the first.
    fireEvent.keyDown(sheet, { key: "ArrowUp" });
    expect(selected()).toBe("feature/3-wip をルートのチェックアウトに作成");
    fireEvent.keyDown(sheet, { key: "ArrowUp" });
    expect(selected()).toBe("feature/3-wip を新しいワークツリーに作成");
    fireEvent.keyDown(sheet, { key: "Enter" });
    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        expect.objectContaining({ branch: "feature/3-wip" }),
        expect.any(AbortSignal),
      );
    });
  });

  it("makes no branch when the work stays in the root checkout", async () => {
    const { prepareIssueFolder, assignIssue } = mount();

    await answer("Issue をアサイン", ISSUE);
    await chooseRoot();
    await answer(/のエージェント/u);

    expect(prepareIssueFolder).toHaveBeenCalledWith(
      {
        item: itemAt(ISSUE),
        place: { kind: "local", path: "/projects/widget" },
        origin: "fetched",
      },
      expect.any(AbortSignal),
    );
    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith(
        expect.objectContaining({
          place: { kind: "local", path: "/projects/widget" },
        }),
      );
    });
  });

  it("offers the profiles that arrived after the flow started", async () => {
    // The profiles are a projection that lands after the sheet mounts, while
    // the flow is built once and walked over several seconds: a step must not
    // close over the value it was built with.
    const empty: PickerValue["agentProfiles"] = {
      availability: "unavailable",
      profiles: [],
    };
    const { rerender } = mount({ agentProfiles: empty });

    rerender({
      agentProfiles: {
        availability: "available",
        profiles: [aProfileWire("claude", "Claude")],
      },
    });
    await answer("Issue をアサイン", ISSUE);
    await chooseRoot();

    expect(
      await screen.findByRole("option", {
        name: /新しいエージェント: Claude/u,
      }),
    ).toBeInTheDocument();
  });

  it("asks again, keeping what was typed, when the URL is not an Issue", async () => {
    mount();

    await answer("Issue をアサイン", "https://example.com/nope");

    expect(
      await screen.findByText(
        "GitHub の Issue またはプルリクエストの URL ではありません。",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("https://example.com/nope");
  });

  it("asks for the Issue once, and shows the shape of one", async () => {
    mount();

    const field = await screen.findByRole("textbox");
    expect(field).toHaveAttribute(
      "placeholder",
      "https://github.com/owner/repo/issues/128 または /pull/128",
    );
    expect(screen.queryByText(/Paste an Issue URL/u)).toBeNull();
    expect(document.querySelector(".picker-empty")).toBeNull();
  });

  it("makes a pull request's worktree on the branch it is asking to merge", async () => {
    const assignmentBranch = vi
      .fn()
      .mockResolvedValue({ branch: "alice/fix-the-crash", reachable: true });
    const { prepareIssueFolder } = mount({
      assignmentBranch,
    });

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(
      /example\/widget#128 の作業場所/u,
      /alice\/fix-the-crash を新しいワークツリーで開く/u,
    );

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          item: itemAt(PULL_REQUEST),
          place: { kind: "local", path: "/projects/widget" },
          branch: "alice/fix-the-crash",
          origin: "fetched",
        },
        expect.any(AbortSignal),
      );
    });
    expect(assignmentBranch).toHaveBeenCalledWith(
      itemAt(PULL_REQUEST),
      { kind: "local", path: "/projects/widget" },
      expect.any(AbortSignal),
    );
  });

  it("says what each row does and where, in the folder names it will use", async () => {
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "alice/fix-the-crash",
        reachable: true,
        home: "/projects",
      }),
    });

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(
      screen.getByRole("option", {
        name: /alice\/fix-the-crash を新しいワークツリーで開く/u,
      }),
    ).toHaveTextContent("既存のブランチを ../widget_128 にチェックアウト");
    expect(
      screen.getByRole("option", {
        name: /feature\/128-wip を新しいワークツリーに作成/u,
      }),
    ).toHaveTextContent(
      "デフォルトブランチからの新しいブランチ、../widget_128 に作成",
    );
    expect(
      screen.getByRole("option", {
        name: /alice\/fix-the-crash をルートのチェックアウトで開く/u,
      }),
    ).toHaveTextContent("~/widget を既存のブランチに切り替える");
    expect(
      screen.getByRole("option", {
        name: /feature\/128-wip をルートのチェックアウトに作成/u,
      }),
    ).toHaveTextContent(
      "デフォルトブランチからの新しいブランチ、~/widget で切り替え",
    );
    expect(
      screen.getByRole("option", {
        name: /^ルートのチェックアウトをそのまま開く/u,
      }),
    ).toHaveTextContent("~/widget のブランチは変更しない");
  });

  it("switches the root checkout to a new branch when asked to", async () => {
    const { prepareIssueFolder } = mount();

    await answer("Issue をアサイン", ISSUE);
    await choose(
      /の作業場所/u,
      /feature\/128-wip をルートのチェックアウトに作成/u,
    );

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          item: itemAt(ISSUE),
          place: { kind: "local", path: "/projects/widget" },
          branch: "feature/128-wip",
          inRoot: true,
          origin: "fetched",
        },
        expect.any(AbortSignal),
      );
    });
  });

  it("switches the root checkout to the branch the work already has", async () => {
    const { prepareIssueFolder } = mount({
      assignmentBranch: vi
        .fn()
        .mockResolvedValue({ branch: "alice/fix-the-crash", reachable: true }),
    });

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(
      /の作業場所/u,
      /alice\/fix-the-crash をルートのチェックアウトで開く/u,
    );

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          item: itemAt(PULL_REQUEST),
          place: { kind: "local", path: "/projects/widget" },
          branch: "alice/fix-the-crash",
          inRoot: true,
          origin: "fetched",
        },
        expect.any(AbortSignal),
      );
    });
  });

  it("names a pull request's new worktree by the Issue its branch is for", async () => {
    // The branch is renamed from `feature/128-wip` once the work has a name;
    // the folder is still the Issue's.
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/128-short-name",
        reachable: true,
      }),
    });

    await answer(
      "Issue をアサイン",
      "https://github.com/example/widget/pull/130",
    );
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(
      screen.getByRole("option", {
        name: /feature\/128-short-name を新しいワークツリーで開く/u,
      }),
    ).toHaveTextContent("既存のブランチを ../widget_128 にチェックアウト");
  });

  it("names an existing worktree by its folder, and offers no second row for the same branch", async () => {
    // An earlier worktree, found by the Issue's number, in a folder named after
    // its branch: offered whatever it is called.
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/128-wip",
        reachable: true,
        checkedOutAt: "/projects/widget_feature_128-wip",
      }),
    });

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(rowTitles()).toEqual([
      "feature/128-wip をそのワークツリーで開く",
      "ルートのチェックアウトをそのまま開く",
    ]);
    expect(
      screen.getByRole("option", { name: /をそのワークツリーで開く/u }),
    ).toHaveTextContent("../widget_feature_128-wip にチェックアウト済み");
  });

  it("offers the root checkout once when the work's branch is checked out there", async () => {
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/128-tidy",
        reachable: true,
        checkedOutAt: "/projects/widget",
      }),
    });

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(rowTitles()).toEqual([
      "feature/128-tidy をルートのチェックアウトで開く",
      "feature/128-wip を新しいワークツリーに作成",
      "feature/128-wip をルートのチェックアウトに作成",
    ]);
  });

  it("orders the five answers: the existing ones, worktree first, then the new branches", async () => {
    mount({
      assignmentBranch: vi
        .fn()
        .mockResolvedValue({ branch: "alice/fix-the-crash", reachable: true }),
    });

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(rowTitles()).toEqual([
      "alice/fix-the-crash を新しいワークツリーで開く",
      "alice/fix-the-crash をルートのチェックアウトで開く",
      "ルートのチェックアウトをそのまま開く",
      "feature/128-wip を新しいワークツリーに作成",
      "feature/128-wip をルートのチェックアウトに作成",
    ]);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "nothing-like-this" },
    });
    expect(screen.getAllByRole("option")).toHaveLength(5);
  });

  it("says why a clone is being asked about when nobody asked for one", async () => {
    mount({
      findIssueRepositories: noClone(),
    });

    await answer("Issue をアサイン", ISSUE);

    expect(
      await screen.findByRole("dialog", { name: "example/widget をクローン" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        /このマシンに example\/widget のクローンが見つからないため、エージェントを始める前にクローンが必要です。クローン先のフォルダを選んでください。/u,
      ),
    ).toBeVisible();
    // And it is the second question, not the first: Escape has somewhere to go.
    expect(screen.getByText("ステップ 2")).toBeVisible();
  });

  it("does not say there is no clone when a source did not answer: which, why and what to do", async () => {
    const unanswered =
      "答えなかったソースがあるため、足りないものがあるかもしれません。「repos」: ghq を実行できません（コマンドが見つかりません）。設定の「ワークスペースのソース」を確かめてください。";
    mount({
      findIssueRepositories: vi.fn().mockResolvedValue({
        repositories: [],
        unanswered: { message: "for an Agent", shown: unanswered },
      }),
    });

    await answer("Issue をアサイン", ISSUE);

    const sheet = await screen.findByRole("dialog", {
      name: "example/widget をクローン",
    });
    expect(sheet).toHaveTextContent(
      "このマシンに example/widget のクローンは見つかりませんでしたが、答えなかったソースがあります。クローンがなければ、ここでクローンできます。クローン先のフォルダを選んでください。",
    );
    // Which, why and what to do, once: under the list, as in every sheet.
    expect(screen.getByText(unanswered)).toBeVisible();
  });

  it("takes Escape back to the question before, opening no Workspace", async () => {
    const { prepareIssueFolder, assignIssue, dispatch } = mount();

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    fireEvent.keyDown(
      await screen.findByRole("dialog", { name: /のエージェント/u }),
      { key: "Escape" },
    );
    // The repository step before this one asked nothing: Escape goes past it.
    fireEvent.keyDown(
      await screen.findByRole("dialog", { name: /の作業場所/u }),
      {
        key: "Escape",
      },
    );

    expect(
      await screen.findByRole("dialog", { name: "Issue をアサイン" }),
    ).toBeVisible();
    expect(prepareIssueFolder).toHaveBeenCalledTimes(1);
    expect(assignIssue).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("shows a folder that could not be made on the branch question, and asks no agent", async () => {
    const prepareIssueFolder = vi
      .fn()
      .mockRejectedValueOnce(
        refusal(
          "/projects/widget_128 はすでに存在し、feature/128-wip のワークツリーではありません。",
        ),
      );
    const { assignIssue } = mount({
      prepareIssueFolder,
    });

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();

    // The branch question again, redrawn with the reason under it.
    expect(
      await screen.findByText(
        "/projects/widget_128 はすでに存在し、feature/128-wip のワークツリーではありません。",
      ),
    ).toBeVisible();
    expect(screen.getByRole("dialog", { name: /の作業場所/u })).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: /のエージェント/u }),
    ).toBeNull();
    expect(prepareIssueFolder).toHaveBeenCalledTimes(1);
    expect(assignIssue).not.toHaveBeenCalled();
  });

  it("shows an agent that could not start on the agent question", async () => {
    const assignIssue = vi
      .fn()
      .mockRejectedValueOnce(refusal("Claude is not on this machine's PATH."));
    mount({ assignIssue });

    await answer("Issue をアサイン", ISSUE);
    await chooseRoot();
    await answer(/のエージェント/u);

    // The agent question again, redrawn with the reason under it.
    expect(
      await screen.findByText("Claude is not on this machine's PATH."),
    ).toBeVisible();
    expect(
      screen.getByRole("dialog", { name: /のエージェント/u }),
    ).toBeVisible();
  });

  it("fetches origin once, before the branch is read, and hands the result on", async () => {
    const order: string[] = [];
    const fetchForAssignment = vi.fn(() => {
      order.push("fetch");
      return Promise.resolve("fetched" as const);
    });
    const assignmentBranch = vi.fn(() => {
      order.push("branch");
      return Promise.resolve({ reachable: false });
    });
    const { prepareIssueFolder } = mount({
      fetchForAssignment,
      assignmentBranch,
    });

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    await screen.findByRole("dialog", { name: /のエージェント/u });

    expect(order).toEqual(["fetch", "branch"]);
    expect(fetchForAssignment).toHaveBeenCalledTimes(1);
    expect(fetchForAssignment).toHaveBeenCalledWith(
      { kind: "local", path: "/projects/widget" },
      expect.anything(),
    );
    expect(prepareIssueFolder).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "fetched" }),
      expect.any(AbortSignal),
    );
  });

  it("does not fetch again when the branch question is asked again", async () => {
    const fetchForAssignment = vi.fn().mockResolvedValue("fetched");
    const prepareIssueFolder = vi
      .fn()
      .mockRejectedValueOnce(refusal("/projects/widget_128 already exists."))
      .mockImplementation(preparedFolder());
    mount({
      fetchForAssignment,
      prepareIssueFolder,
    });

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    await screen.findByText("/projects/widget_128 already exists.");
    await chooseNewWorktree();
    await screen.findByRole("dialog", { name: /のエージェント/u });
    expect(fetchForAssignment).toHaveBeenCalledTimes(1);
  });

  it("stops on a fetch that failed, with git's reason, before any branch is read", async () => {
    const failure = Object.assign(new Error("fetch"), {
      code: "git_fetch_failed",
      summary: "最新の変更を取得できませんでした: Could not read origin.",
      module: "app",
      actions: [],
    });
    const fetchForAssignment = vi.fn().mockRejectedValue(failure);
    const { prepareIssueFolder, assignmentBranch } = mount({
      fetchForAssignment,
    });

    await answer("Issue をアサイン", ISSUE);

    expect(
      await screen.findByText(
        "最新の変更を取得できませんでした: Could not read origin.",
      ),
    ).toBeInTheDocument();
    expect(assignmentBranch).not.toHaveBeenCalled();
    expect(prepareIssueFolder).not.toHaveBeenCalled();

    await choose(
      /リモートに接続できませんでした/u,
      /このマシンのコピーから始める/u,
    );
    await chooseNewWorktree();

    await screen.findByRole("dialog", { name: /のエージェント/u });
    expect(fetchForAssignment).toHaveBeenCalledTimes(1);
    expect(prepareIssueFolder).toHaveBeenLastCalledWith(
      expect.objectContaining({
        branch: "feature/128-wip",
        origin: "on-disk",
      }),
      expect.any(AbortSignal),
    );
  });

  // Naming the agent at launch is the command line's (`issue assign --name`):
  // the agent question asks only for the agent.
  it("asks no name for the agent, which keeps DevHub's own label", async () => {
    const { assignIssue } = mount();

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    await screen.findByRole("dialog", { name: /のエージェント/u });
    expect(screen.queryByRole("textbox", { name: "名前" })).toBeNull();
    await answer(/example\/widget#128 のエージェント/u);

    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalled();
    });
    expect(assignIssue.mock.calls[0]?.[0]).not.toHaveProperty("name");
  });

  it("clones when there is no clone to work in", async () => {
    const { cloneRepository, prepareIssueFolder } = mount({
      findIssueRepositories: noClone(),
    });

    await answer("Issue をアサイン", ISSUE);
    await choose(/example\/widget をクローン/u, /\/code\/github/u);
    await chooseRoot();

    await vi.waitFor(() => {
      expect(cloneRepository).toHaveBeenCalledWith(
        "https://github.com/example/widget.git",
        "/code/github",
        expect.any(AbortSignal),
      );
    });
    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalled();
    });
  });

  it("clones into a folder no source knows about, when one is typed", async () => {
    const { cloneRepository } = mount({
      findIssueRepositories: noClone(),
    });

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /example\/widget をクローン/u });
    await clonesIntoTyped(cloneRepository);
  });

  it("turns a lookup that failed into a question, not another lookup", async () => {
    const findIssueRepositories = vi
      .fn()
      .mockRejectedValue(
        refusal("example/widget could not be found within 20s."),
      );
    mount({ findIssueRepositories });

    await answer("Issue をアサイン", ISSUE);

    const sheet = await screen.findByRole("dialog", {
      name: /example\/widget を探しています/u,
    });
    expect(sheet).toHaveTextContent(/could not be found within 20s/u);
    expect(screen.getByRole("option", { name: /もう一度探す/u })).toBeVisible();
    expect(screen.getByRole("option", { name: /クローン/u })).toBeVisible();

    expect(findIssueRepositories).toHaveBeenCalledTimes(1);
  });

  it("asks for the folder anyway when the walk that lists them did not finish", async () => {
    const cloneParentDirectories = vi
      .fn()
      .mockRejectedValue(
        refusal("クローン先の候補フォルダ could not be found within 20s."),
      );
    const { cloneRepository } = mount({
      findIssueRepositories: noClone(),
      cloneParentDirectories,
    });

    await answer("Issue をアサイン", ISSUE);

    const sheet = await screen.findByRole("dialog", {
      name: /example\/widget をクローン/u,
    });
    expect(sheet).toHaveTextContent(/could not be found within 20s/u);
    expect(cloneParentDirectories).toHaveBeenCalledTimes(1);

    await clonesIntoTyped(cloneRepository);
  });

  it("aborts the lookup's signal when the person escapes the spinner", async () => {
    let signal: AbortSignal | undefined;
    const findIssueRepositories = vi.fn(
      (_item: GitHubItem, given?: AbortSignal) => {
        signal = given;
        return new Promise<never>(() => {});
      },
    );
    mount({ findIssueRepositories });

    await answer("Issue をアサイン", ISSUE);

    const working = await screen.findByRole("dialog", {
      name: /example\/widget を探しています/u,
    });
    expect(signal?.aborted).toBe(false);

    fireEvent.keyDown(working, { key: "Escape" });

    // `PickerContext.tsx` turns the signal into `cancelPickerLookup`.
    await vi.waitFor(() => {
      expect(signal?.aborted).toBe(true);
    });

    // Back to the question before, not the step again: that would start the
    // lookup the person just escaped.
    expect(
      await screen.findByRole("dialog", { name: "Issue をアサイン" }),
    ).toBeVisible();
    expect(findIssueRepositories).toHaveBeenCalledTimes(1);
  });
});

describe("going on with an earlier session", () => {
  it("offers the sessions of the folder the work is in, and resumes the one taken before the Issue is said", async () => {
    const checkout = {
      kind: "local",
      path: "/projects/widget_alice_fix-the-crash",
    };
    const listAgentSessions = pastSessions("claude", {
      id: "session-1",
      title: "Fix the crash",
      cwd: checkout.path,
      branch: "alice/fix-the-crash",
    });
    const { assignIssue } = mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "alice/fix-the-crash",
        reachable: true,
        checkedOutAt: checkout.path,
      }),
      listAgentSessions,
    });

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(/の作業場所/u, /をそのワークツリーで開く/u);
    await choose(/のエージェント/u, /^Claude セッション: Fix the crash/u);

    expect(listAgentSessions).toHaveBeenCalledWith(checkout, "claude");
    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith({
        kind: "agent",
        item: itemAt(PULL_REQUEST),
        place: checkout,
        profileId: "claude",
        // The Issue's action is still said, into the resumed session.
        actionId: "implement",
        resume: "session-1",
      });
    });
  });

  it("offers the root checkout's sessions", async () => {
    const listAgentSessions = pastSessions("claude", {
      id: "session-2",
      title: "Tidy the parser",
      cwd: "/projects/widget",
    });
    mount({ listAgentSessions });

    await answer("Issue をアサイン", ISSUE);
    await chooseRoot();

    expect(
      await screen.findByRole("option", {
        name: /Claude セッション: Tidy the parser/u,
      }),
    ).toBeInTheDocument();
    expect(listAgentSessions).toHaveBeenCalledWith(
      { kind: "local", path: "/projects/widget" },
      "claude",
    );
  });

  it("offers only New rows in a worktree just made, which has had no session", async () => {
    const listAgentSessions = vi.fn().mockResolvedValue([]);
    mount({ listAgentSessions });

    await answer("Issue をアサイン", ISSUE);
    await chooseNewWorktree();
    await screen.findByRole("dialog", { name: /のエージェント/u });

    await vi.waitFor(() => {
      expect(listAgentSessions).toHaveBeenCalledWith(
        { kind: "local", path: "/projects/widget_128" },
        "claude",
      );
    });
    await vi.waitFor(() => {
      expect(rowTitles()).toEqual([
        "新しいエージェント: Claude",
        "新しいエージェント: Cursor",
        "エディタだけを開く",
      ]);
    });
  });
});
