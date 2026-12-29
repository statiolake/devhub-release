// @vitest-environment jsdom

/**
 * Assigning an Issue, as the person walks it.
 *
 * The flow's value is in what it *asks*, what it does between the questions,
 * and what it finally sends, so that is what these check: the folder made —
 * and not opened — before the agent is asked about, the agent question listing
 * that folder's sessions by its path, the folder opened only with the agent, a
 * URL that is not an Issue URL, a folder that could not be made, and Escape
 * coming back to a question that has already been answered.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueFolderRequest } from "../../ipc/workspaceOpening";
import { parseGitHubItemUrl } from "../../model/github";
import { worktreeDirectory } from "../../model/worktrees";
import type { PickerValue } from "./PickerContext";
import { PickerContext } from "./PickerContext";
import { IssueAssignmentPicker } from "./IssueAssignmentPicker";
import { hostPlatform } from "../../model/keyNotation";
import { fakeOf } from "../../model/fake.testKit";

/** The platform's chord for the alternate choice (`picker:alternate`): Command on the Mac, Control off it. */
const MAC = hostPlatform() === "mac";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const ISSUE = "https://github.com/example/widget/issues/128";
const PULL_REQUEST = "https://github.com/example/widget/pull/128";

/**
 * Main's half of the folder step, as far as the flow can tell: the worktree
 * for the work's branch lands where `worktreeDirectory` says, and the answer is that
 * folder on its machine. Nothing is opened, so there is no outcome to apply.
 */
function preparedFolder() {
  return vi.fn((request: IssueFolderRequest) => {
    const item = parseGitHubItemUrl(request.issueUrl);
    if (!item) throw new Error(`not an item URL: ${request.issueUrl}`);
    return Promise.resolve(
      request.branch === undefined
        ? request.place
        : {
            ...request.place,
            path: worktreeDirectory(request.place.path, item, request.branch),
          },
    );
  });
}

function mount(overrides: Partial<PickerValue> = {}) {
  const assignIssue = vi.fn().mockResolvedValue(undefined);
  const prepareIssueFolder = preparedFolder();
  // The page's own way to open or select anything. The flow must not reach
  // for it: the folder is opened by `assignIssue`, with the agent.
  const dispatch = vi.fn().mockResolvedValue(undefined);
  // One repository, checked out in one place: the shape most of these walk.
  const findIssueRepositories = vi.fn().mockResolvedValue({
    repositories: [
      {
        place: { kind: "local", path: "/projects/widget" },
        worktrees: [
          {
            place: { kind: "local", path: "/projects/widget" },
            branch: "main",
            isMainWorktree: true,
          },
        ],
      },
    ],
    unanswered: undefined,
  });
  const cloneRepository = vi.fn().mockResolvedValue("/projects/widget");
  // Nothing has a branch yet: the shape most of these walk, where the flow
  // offers `feature/128-wip` and the root checkout.
  const assignmentBranch = vi.fn().mockResolvedValue({ reachable: false });
  // `origin` fetched, once, before the branch is asked about.
  const fetchForAssignment = vi.fn().mockResolvedValue("fetched");
  const onDismiss = vi.fn();
  const value = fakeOf<PickerValue>("PickerValue", {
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
    // No earlier sessions unless a test says so.
    listAgentSessions: vi.fn().mockResolvedValue([]),
    missingAgentClis: vi.fn().mockResolvedValue({}),
    previewAgentSession: vi.fn().mockResolvedValue([]),
    // The URL step's rows are the person's own actions.
    agentActions: vi.fn().mockResolvedValue([
      { id: "implement", displayName: "Work on it", trigger: "issue" },
      // A workspace button's action, in the same list. It is not an answer to
      // "what should the agent do with this Issue", so it must not be a row.
      { id: "commit_changes", displayName: "Commit", trigger: "commit" },
    ]),
    ...overrides,
  });
  render(
    <PickerContext.Provider value={value}>
      <IssueAssignmentPicker onDismiss={onDismiss} />
    </PickerContext.Provider>,
  );
  return {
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

/** The same, for a test that has to change the context after mounting. */
function mountFor(agentProfiles: PickerValue["agentProfiles"]) {
  const value = fakeOf<PickerValue>("PickerValue", {
    agentProfiles,
    findIssueRepositories: vi.fn().mockResolvedValue({
      repositories: [
        {
          place: { kind: "local", path: "/projects/widget" },
          worktrees: [],
        },
      ],
      unanswered: undefined,
    }),
    listAgentSessions: vi.fn().mockResolvedValue([]),
    missingAgentClis: vi.fn().mockResolvedValue({}),
    previewAgentSession: vi.fn().mockResolvedValue([]),
    cloneRepository: vi.fn().mockResolvedValue("/projects/widget"),
    prepareIssueFolder: preparedFolder(),
    assignIssue: vi.fn().mockResolvedValue(undefined),
    projectDefaultDirectory: vi.fn().mockResolvedValue("/projects"),
    cloneParentDirectories: vi
      .fn()
      .mockResolvedValue({ folders: [], unanswered: undefined }),
    assignmentBranch: vi.fn().mockResolvedValue({ reachable: false }),
    fetchForAssignment: vi.fn().mockResolvedValue("fetched"),
    agentActions: vi.fn().mockResolvedValue([
      { id: "implement", displayName: "Work on it", trigger: "issue" },
      // A workspace button's action, in the same list. It is not an answer to
      // "what should the agent do with this Issue", so it must not be a row.
      { id: "commit_changes", displayName: "Commit", trigger: "commit" },
    ]),
    state: undefined,
    pickerCandidates: undefined,
    pickerBusy: undefined,
    pickerSourceCount: undefined,
    pickerLeftOut: undefined,
    pickerUnanswered: undefined,
    pendingConfirmation: undefined,
  });
  const view = render(
    <PickerContext.Provider value={value}>
      <IssueAssignmentPicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return {
    value,
    rerender: (next: PickerValue) => {
      view.rerender(
        <PickerContext.Provider value={next}>
          <IssueAssignmentPicker onDismiss={vi.fn()} />
        </PickerContext.Provider>,
      );
    },
  };
}

/**
 * Take the row that names something, rather than the pinned action.
 *
 * With nothing typed the picker leads with its pinned rows — "Clone…" here —
 * because that is the menu of what one can do. Choosing a clone that exists is
 * choosing a row, so the test chooses it the way a person would.
 */
async function choose(dialogName: RegExp, rowName: string | RegExp) {
  await screen.findByRole("dialog", { name: dialogName });
  // Found, not got: a sheet can be up before all of its rows are — the Agent
  // question fills in the folder's earlier sessions after it opens — and a
  // person clicks the row once it is there, not the moment the sheet is.
  fireEvent.click(await screen.findByRole("option", { name: rowName }));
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
    // The Issue, which folder, and the agent. The repository is not asked
    // because there is exactly one clone, and the Issue has no branch of its
    // own: DevHub offers `feature/128-wip` and the agent is told to rename it.
    const { prepareIssueFolder, assignIssue, dispatch } = mount();

    await answer("Issue をアサイン", ISSUE);
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );
    await screen.findByRole("dialog", {
      name: /example\/widget#128 のエージェント/u,
    });

    // The folder is made before the agent is asked about — and only made:
    // nothing opens or selects a Workspace while the question is up, so no
    // editor starts behind it and the keyboard stays in it.
    expect(prepareIssueFolder).toHaveBeenCalledWith(
      {
        issueUrl: ISSUE,
        place: { kind: "local", path: "/projects/widget" },
        branch: "feature/128-wip",
        origin: "fetched",
      },
      expect.any(AbortSignal),
    );
    expect(assignIssue).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();

    await answer(/example\/widget#128 のエージェント/u);

    // Choosing the agent is what opens the folder: the worktree, by its path
    // on its machine, with the agent and the Issue's action to queue for it.
    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith({
        issueUrl: ISSUE,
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
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );
    await screen.findByRole("dialog", {
      name: /example\/widget#128 のエージェント/u,
    });
    // After the New rows, so the first row, and Return, are unchanged.
    const rows = await screen.findAllByRole("option");
    expect(rows[0]).toHaveTextContent(/Claude/u);
    expect(rows[2]).toHaveTextContent(/エディタだけを開く/u);

    fireEvent.click(
      screen.getByRole("option", { name: /エディタだけを開く/u }),
    );

    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith({
        issueUrl: ISSUE,
        place: { kind: "local", path: "/projects/widget_128" },
        editorOnly: true,
      });
    });
    expect(assignIssue).toHaveBeenCalledTimes(1);
    expect(prepareIssueFolder).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("asks the agent question in New Agent's words, with the Issue in the title", async () => {
    mount();

    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);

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
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );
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
            worktrees: [
              {
                place: { kind: "local", path: "/projects/widget" },
                branch: "main",
                isMainWorktree: true,
              },
            ],
          },
          {
            place: { kind: "local", path: "/other/widget" },
            worktrees: [
              {
                place: { kind: "local", path: "/other/widget" },
                branch: "main",
                isMainWorktree: true,
              },
            ],
          },
        ],
        unanswered: undefined,
      }),
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await choose(/どの example\/widget/u, /\/other\/widget/u);
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          issueUrl: ISSUE,
          place: { kind: "local", path: "/other/widget" },
          origin: "fetched",
        },
        expect.any(AbortSignal),
      );
    });
  });

  it("opens the worktree a branch is already checked out in, where it is", async () => {
    // A pull request whose branch is already checked out somewhere. git gives
    // one branch one worktree, so the honest offer is the folder the work is
    // already in — opening it, not making a second one git would refuse.
    const { prepareIssueFolder } = mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "alice/fix-the-crash",
        reachable: true,
        checkedOutAt: "/projects/widget_alice_fix-the-crash",
      }),
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(
      /の作業場所/u,
      /alice\/fix-the-crash をそのワークツリーで開く/u,
    );

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          issueUrl: PULL_REQUEST,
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
    // A repository on a host. Every git question after this is asked of that
    // host, and the worktree the flow makes is beside the repository — on the
    // host, because a worktree of a remote repository cannot be anywhere else.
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
            worktrees: [{ place, branch: "main", isMainWorktree: true }],
          },
        ],
        unanswered: undefined,
      }),
      assignmentBranch,
      listAgentSessions,
    } as unknown as Partial<PickerValue>);
    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /feature\/128-wip を新しいワークツリーに作成/u);
    await screen.findByRole("dialog", { name: /のエージェント/u });

    expect(prepareIssueFolder).toHaveBeenCalledWith(
      expect.objectContaining({ place, branch: "feature/128-wip" }),
      expect.any(AbortSignal),
    );
    expect(assignmentBranch).toHaveBeenCalledWith(
      ISSUE,
      place,
      expect.any(AbortSignal),
    );
    // And the sessions are read on that host, in the worktree: by the agent
    // step once it is shown, so not necessarily yet as it appears.
    await vi.waitFor(() => {
      expect(listAgentSessions).toHaveBeenCalledWith(
        { ...place, path: "/srv/widget_128" },
        "claude",
      );
    });
  });

  it("stops before the branch question for a fork's branch this clone cannot reach", async () => {
    // DevHub will not add a remote on somebody's behalf, and a pull request is
    // work on its head and nothing else, so there is nothing to ask.
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "patch-1",
        fork: "alice/widget",
        reachable: false,
        pullRequestState: "open",
      }),
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", PULL_REQUEST);

    expect(
      await screen.findByText(
        "patch-1 は alice/widget にあり、このクローンにはそのリモートがないため、example/widget#128 をここにチェックアウトできません。",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", { name: /の作業場所/u })).toBeNull();
  });

  it("stops before the branch question for a merged pull request whose branch was deleted", async () => {
    // Merged into master, its head deleted, and no wip branch.
    const { prepareIssueFolder } = mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "claude/auto-detect-container-ports",
        reachable: false,
        pullRequestState: "merged",
      }),
    } as unknown as Partial<PickerValue>);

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
    } as unknown as Partial<PickerValue>);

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
    // A master-only repository and Issue #3, whose branch main says is nowhere.
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/3-wip",
        reachable: false,
      }),
    } as unknown as Partial<PickerValue>);

    await answer(
      "Issue をアサイン",
      "https://github.com/example/widget/issues/3",
    );
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(screen.queryByText(/no longer exists|on neither/u)).toBeNull();
    expect(screen.queryByText("選択できるものはありません。")).toBeNull();
    // The rows that cut a branch come last, so Return on the sheet as it
    // opens takes the one that does not.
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
    } as unknown as Partial<PickerValue>);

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
    // Which also means it is linked to no Issue unless the branch already
    // happens to name one — see the branch-only linking rule.
    const { prepareIssueFolder, assignIssue } = mount();

    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);
    await answer(/のエージェント/u);

    expect(prepareIssueFolder).toHaveBeenCalledWith(
      {
        issueUrl: ISSUE,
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
    // The profiles are a projection: at the moment the sheet mounts there are
    // none, and they land a beat later. The flow is built once and walked over
    // several seconds, so a step that closed over the value asked "which
    // agent?" over an empty list and answered "profiles are unavailable" —
    // true at mount, false by the time anyone read it.
    const empty = {
      availability: "unavailable",
      profiles: [],
    } as unknown as PickerValue["agentProfiles"];
    const { rerender, value } = mountFor(empty);

    rerender({
      ...value,
      agentProfiles: {
        availability: "available",
        profiles: [{ id: "claude", displayName: "Claude", kind: "claude" }],
      } as unknown as PickerValue["agentProfiles"],
    });
    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);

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
    // The typing survives, because retyping a URL is the one thing a person
    // who mistyped a URL should not have to do.
    expect(screen.getByRole("textbox")).toHaveValue("https://example.com/nope");
  });

  it("asks for the Issue once, and shows the shape of one", async () => {
    // The heading asks the question. The placeholder is the only thing on the
    // sheet that is not the question — an example, showing where the number
    // goes — and the caption that used to say "Paste an Issue URL" under a
    // heading already saying so is gone.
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
    // An Issue has no branch yet, so DevHub makes one. A pull request *is* a
    // branch, and it is the one being reviewed — a new `feature/128-wip` beside
    // it would be an empty worktree under a name promising somebody's work.
    const assignmentBranch = vi
      .fn()
      .mockResolvedValue({ branch: "alice/fix-the-crash", reachable: true });
    const { prepareIssueFolder } = mount({
      assignmentBranch,
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(
      /example\/widget#128 の作業場所/u,
      /alice\/fix-the-crash を新しいワークツリーで開く/u,
    );

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          issueUrl: PULL_REQUEST,
          place: { kind: "local", path: "/projects/widget" },
          branch: "alice/fix-the-crash",
          origin: "fetched",
        },
        expect.any(AbortSignal),
      );
    });
    expect(assignmentBranch).toHaveBeenCalledWith(
      PULL_REQUEST,
      { kind: "local", path: "/projects/widget" },
      expect.any(AbortSignal),
    );
  });

  it("says what each row does and where, in the folder names it will use", async () => {
    // "A worktree of its own, beside widget" left the person to guess whether
    // an existing folder was meant, and which. Each row now says whether it
    // creates or opens, and names the folder.
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "alice/fix-the-crash",
        reachable: true,
        home: "/projects",
      }),
    } as unknown as Partial<PickerValue>);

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
          issueUrl: ISSUE,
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
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(
      /の作業場所/u,
      /alice\/fix-the-crash をルートのチェックアウトで開く/u,
    );

    await vi.waitFor(() => {
      expect(prepareIssueFolder).toHaveBeenCalledWith(
        {
          issueUrl: PULL_REQUEST,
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
    // A case seen in use: the branch was renamed from `feature/128-wip` once
    // the work had a name, and checking it out again for review proposed a
    // folder named after the new branch. The folder is the Issue's, so the
    // pull request lands where the Issue's worktree does.
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/128-short-name",
        reachable: true,
      }),
    } as unknown as Partial<PickerValue>);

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
    // A case seen in use: an earlier `feature/128-wip` worktree, found by the
    // Issue's number, in the folder an earlier DevHub named after the branch.
    // git says where the branch is, so that folder is offered whatever it is
    // called. Opening it is the answer; "New worktree: feature/128-wip" beside
    // it would open the same folder while claiming to create one.
    mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "feature/128-wip",
        reachable: true,
        checkedOutAt: "/projects/widget_feature_128-wip",
      }),
    } as unknown as Partial<PickerValue>);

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
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(rowTitles()).toEqual([
      "feature/128-tidy をルートのチェックアウトで開く",
      "feature/128-wip を新しいワークツリーに作成",
      "feature/128-wip をルートのチェックアウトに作成",
    ]);
  });

  it("orders the five answers: the existing ones, worktree first, then the new branches", async () => {
    // Read top to bottom that is the order the decision is considered in, and
    // the branch this work already has leads, because a person whose Issue has a
    // branch has decided what to work on and it is not a new branch — so it is
    // also what Return takes on a sheet nobody has typed into. The two rows
    // that cut a branch trail the rest, so Return never takes one by default.
    mount({
      assignmentBranch: vi
        .fn()
        .mockResolvedValue({ branch: "alice/fix-the-crash", reachable: true }),
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /の作業場所/u });

    expect(rowTitles()).toEqual([
      "alice/fix-the-crash を新しいワークツリーで開く",
      "alice/fix-the-crash をルートのチェックアウトで開く",
      "ルートのチェックアウトをそのまま開く",
      "feature/128-wip を新しいワークツリーに作成",
      "feature/128-wip をルートのチェックアウトに作成",
    ]);
    // Every row is an answer rather than a name to search among, so they are
    // all pinned and typing narrows nothing away: there is no list here that a
    // query could leave empty.
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "nothing-like-this" },
    });
    expect(screen.getAllByRole("option")).toHaveLength(5);
  });

  it("says why a clone is being asked about when nobody asked for one", async () => {
    // The sheet the complaint was about. A flow that started at "assign this
    // Issue" puts up a list of folders, and without this the person has to
    // work out from the rows alone that the repository was not found and that
    // they are being asked where a clone should go.
    mount({
      findIssueRepositories: vi
        .fn()
        .mockResolvedValue({ repositories: [], unanswered: undefined }),
    } as unknown as Partial<PickerValue>);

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
    } as unknown as Partial<PickerValue>);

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
    // Declining to start an agent opens nothing: the folder became a
    // Workspace only with an agent. The worktree made for it stays on disk —
    // nothing asks main to take it back — and nothing is started or selected.
    const { prepareIssueFolder, assignIssue, dispatch } = mount();

    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /feature\/128-wip を新しいワークツリーに作成/u);
    // Escape from the agent question goes back to where to work.
    fireEvent.keyDown(
      await screen.findByRole("dialog", { name: /のエージェント/u }),
      { key: "Escape" },
    );
    // Escape from the question *after* the repository step, which decided for
    // itself and asked nothing. It must reach the Issue question rather than
    // the step that would only decide the same way again.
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
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /feature\/128-wip を新しいワークツリーに作成/u);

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
    mount({ assignIssue } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);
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
    // The user's own order: fetch first, then every question that depends on
    // what the remote has — the branch reading, the folder step — reads the
    // refs it left and fetches nothing more.
    const order: string[] = [];
    const fetchForAssignment = vi.fn(() => {
      order.push("fetch");
      return Promise.resolve("fetched");
    });
    const assignmentBranch = vi.fn(() => {
      order.push("branch");
      return Promise.resolve({ reachable: false });
    });
    const { prepareIssueFolder } = mount({
      fetchForAssignment,
      assignmentBranch,
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );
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
    // A folder in the way brings the branch question back; the fetch the flow
    // began with still stands.
    const fetchForAssignment = vi.fn().mockResolvedValue("fetched");
    const prepareIssueFolder = vi
      .fn()
      .mockRejectedValueOnce(refusal("/projects/widget_128 already exists."))
      .mockImplementation(preparedFolder());
    mount({
      fetchForAssignment,
      prepareIssueFolder,
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );
    await screen.findByText("/projects/widget_128 already exists.");
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );
    await screen.findByRole("dialog", { name: /のエージェント/u });
    expect(fetchForAssignment).toHaveBeenCalledTimes(1);
  });

  it("stops on a fetch that failed, with git's reason, before any branch is read", async () => {
    // The fetch failing is not the end of the flow and not a silent fallback:
    // the reason is shown before the branch question, and going on from what
    // is on disk is a decision the person makes once, in words.
    const failure = Object.assign(new Error("fetch"), {
      code: "git_fetch_failed",
      summary: "最新の変更を取得できませんでした: Could not read origin.",
      module: "app",
      actions: [],
    });
    const fetchForAssignment = vi.fn().mockRejectedValue(failure);
    const { prepareIssueFolder, assignmentBranch } = mount({
      fetchForAssignment,
    } as unknown as Partial<PickerValue>);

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
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );

    await screen.findByRole("dialog", { name: /のエージェント/u });
    // Once: going on from the copy on disk is not a second attempt.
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
    await choose(
      /example\/widget#128 の作業場所/u,
      /feature\/128-wip を新しいワークツリーに作成/u,
    );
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
      findIssueRepositories: vi
        .fn()
        .mockResolvedValue({ repositories: [], unanswered: undefined }),
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    // Nothing was found, so the repository question has no answers to put and
    // is skipped: cloning is where the flow goes. The folders offered are the
    // parents of everything the workspace sources find.
    await choose(/example\/widget をクローン/u, /\/code\/github/u);
    // A fresh clone is checked out in one place, and that place plus a new
    // worktree is the same location question everybody else gets.
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);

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
    // The escape hatch, and the whole of what is left of the field this
    // replaced: a path nobody offered, typed, and taken by the pinned row.
    const { cloneRepository } = mount({
      findIssueRepositories: vi
        .fn()
        .mockResolvedValue({ repositories: [], unanswered: undefined }),
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await screen.findByRole("dialog", { name: /example\/widget をクローン/u });
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "/elsewhere/scratch" },
    });
    fireEvent.click(
      screen.getByRole("option", { name: /上に入力したフォルダにクローン/u }),
    );
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);

    await vi.waitFor(() => {
      expect(cloneRepository).toHaveBeenCalledWith(
        "https://github.com/example/widget.git",
        "/elsewhere/scratch",
        expect.any(AbortSignal),
      );
    });
  });

  it("turns a lookup that failed into a question, not another lookup", async () => {
    // The runner re-runs a step that failed, and this step begins with the
    // lookup — so a failure handed straight back starts a second lookup, and a
    // third. The person watches a spinner that reports nothing however long
    // they wait, which is the original complaint arrived at from the other
    // side. The refusal has to become something answerable.
    const findIssueRepositories = vi
      .fn()
      .mockRejectedValue(
        refusal("example/widget could not be found within 20s."),
      );
    mount({ findIssueRepositories } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);

    const sheet = await screen.findByRole("dialog", {
      name: /example\/widget を探しています/u,
    });
    // The words main refused with, drawn where the person is looking.
    expect(sheet).toHaveTextContent(/could not be found within 20s/u);
    // And rows to act on, rather than a spinner that keeps its own counsel.
    expect(screen.getByRole("option", { name: /もう一度探す/u })).toBeVisible();
    expect(screen.getByRole("option", { name: /クローン/u })).toBeVisible();

    // One lookup, not a stream of them.
    expect(findIssueRepositories).toHaveBeenCalledTimes(1);
  });

  it("asks for the folder anyway when the walk that lists them did not finish", async () => {
    // The folder step's first act is slow too, so it had the same two bugs: no
    // refusal in the sheet, and re-running the step would restart the walk. A
    // walk that did not finish loses the rows and not the question — the folder
    // can still be typed, and the pinned row has always taken it.
    const cloneParentDirectories = vi
      .fn()
      .mockRejectedValue(
        refusal("クローン先の候補フォルダ could not be found within 20s."),
      );
    const { cloneRepository } = mount({
      findIssueRepositories: vi
        .fn()
        .mockResolvedValue({ repositories: [], unanswered: undefined }),
      cloneParentDirectories,
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);

    const sheet = await screen.findByRole("dialog", {
      name: /example\/widget をクローン/u,
    });
    expect(sheet).toHaveTextContent(/could not be found within 20s/u);
    // One walk, not a stream of them.
    expect(cloneParentDirectories).toHaveBeenCalledTimes(1);

    // And the question still works: a typed folder is taken by the pinned row.
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "/elsewhere/scratch" },
    });
    fireEvent.click(
      screen.getByRole("option", { name: /上に入力したフォルダにクローン/u }),
    );
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);
    await vi.waitFor(() => {
      expect(cloneRepository).toHaveBeenCalledWith(
        "https://github.com/example/widget.git",
        "/elsewhere/scratch",
        expect.any(AbortSignal),
      );
    });
  });

  it("aborts the lookup's signal when the person escapes the spinner", async () => {
    // The end of "spins forever, and then nothing can be cancelled". Escape on
    // the working panel has to reach the lookup itself, not only the spinner
    // drawn over it, or the `gh` main started outlives the question by up to a
    // whole deadline.
    let signal: AbortSignal | undefined;
    const findIssueRepositories = vi.fn((_url: string, given?: AbortSignal) => {
      signal = given;
      // Never settles: the state being tested is the one where the lookup
      // does not come back on its own.
      return new Promise<never>(() => {});
    });
    mount({ findIssueRepositories } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);

    const working = await screen.findByRole("dialog", {
      name: /example\/widget を探しています/u,
    });
    expect(signal?.aborted).toBe(false);

    fireEvent.keyDown(working, { key: "Escape" });

    // The signal is what PickerContext turns into `cancelPickerLookup`, so
    // this is the renderer's whole half of killing the child.
    await vi.waitFor(() => {
      expect(signal?.aborted).toBe(true);
    });

    // And it goes back to the question before it rather than re-running the
    // step, which would start the very lookup the person just escaped.
    expect(
      await screen.findByRole("dialog", { name: "Issue をアサイン" }),
    ).toBeVisible();
    expect(findIssueRepositories).toHaveBeenCalledTimes(1);
  });
});

describe("going on with an earlier session", () => {
  it("offers the sessions of the folder the work is in, and resumes the one taken before the Issue is said", async () => {
    // Review comments on a pull request whose branch is already checked out:
    // the session that wrote it is there, and is what the person goes on with.
    const checkout = {
      kind: "local",
      path: "/projects/widget_alice_fix-the-crash",
    };
    const listAgentSessions = vi.fn((_place: unknown, profileId: string) =>
      Promise.resolve(
        profileId === "claude"
          ? [
              {
                id: "session-1",
                title: "Fix the crash",
                cwd: checkout.path,
                branch: "alice/fix-the-crash",
                resumableHere: true,
              },
            ]
          : [],
      ),
    );
    const { assignIssue } = mount({
      assignmentBranch: vi.fn().mockResolvedValue({
        branch: "alice/fix-the-crash",
        reachable: true,
        checkedOutAt: checkout.path,
      }),
      listAgentSessions,
    } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", PULL_REQUEST);
    await choose(/の作業場所/u, /をそのワークツリーで開く/u);
    await choose(/のエージェント/u, /^Claude セッション: Fix the crash/u);

    // Listed where the Agent will run — the folder, by its path, before it is
    // opened as anything — not the repository's root.
    expect(listAgentSessions).toHaveBeenCalledWith(checkout, "claude");
    await vi.waitFor(() => {
      expect(assignIssue).toHaveBeenCalledWith({
        issueUrl: PULL_REQUEST,
        place: checkout,
        profileId: "claude",
        // The Issue's action is still said, into the resumed session.
        actionId: "implement",
        resume: "session-1",
      });
    });
  });

  it("offers the root checkout's sessions", async () => {
    const listAgentSessions = vi.fn((_place: unknown, profileId: string) =>
      Promise.resolve(
        profileId === "claude"
          ? [
              {
                id: "session-2",
                title: "Tidy the parser",
                cwd: "/projects/widget",
                resumableHere: true,
              },
            ]
          : [],
      ),
    );
    mount({ listAgentSessions } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /ルートのチェックアウトをそのまま開く/u);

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
    // Nothing special-cased: the new folder is listed like any other, and a
    // folder nobody has worked in lists nothing.
    const listAgentSessions = vi.fn().mockResolvedValue([]);
    mount({ listAgentSessions } as unknown as Partial<PickerValue>);

    await answer("Issue をアサイン", ISSUE);
    await choose(/の作業場所/u, /feature\/128-wip を新しいワークツリーに作成/u);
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
