/** What each Workspace is working on, as git and GitHub last said: read by `main/shell/repositoryStatus.ts` alone, and asked by whatever decides or draws by it. */

import type { WorkspaceId } from "./ids.js";
import {
  sameRepositoryName,
  type KnownItem,
  type RepositoryReference,
} from "./github.js";
import type { Reason } from "./refusal.js";

/**
 * What one workspace is working on: the branch, and the Issue it is about.
 *
 * A separate projection from the snapshot, on its own clock, because it is the
 * only thing in the window that is *observed* rather than decided — a branch
 * changes because somebody ran git, and an Issue closes because somebody
 * clicked a button on another continent. Folding it into the snapshot would
 * make every poll a revision of the whole application state.
 */
export interface WorkspaceRepository {
  readonly workspaceId: WorkspaceId;
  /** What is checked out, or nothing when the workspace is not a repository. */
  readonly branch?: string;
  /**
   * The branch is checked out but nothing has been committed to it yet.
   *
   * A repository made on GitHub a minute ago and cloned. `branch` is set — git
   * has a branch in mind and says so — but there is no commit under it, and
   * every question about what is *in* the repository has no answer rather than
   * a boring one. The row says so instead of showing a branch that looks like
   * every other branch, because the two are not the same thing to a person
   * deciding whether to cut a worktree from it.
   */
  readonly unborn?: boolean;
  /**
   * The repository this workspace belongs to: its main worktree's path.
   *
   * The identity git itself answers with, and the only honest way to tell that
   * two open workspaces are the same repository in two places. The Sidebar
   * sorts by it — worktrees under the repository they came from — because a
   * flat list in the order folders happened to be opened puts a worktree three
   * rows from the repository it is a worktree of.
   */
  readonly mainWorktree?: string;
  /**
   * The root of the checkout this workspace sits in.
   *
   * Equal to `mainWorktree` for the repository itself, different for one of its
   * worktrees — the pair is what says which of the two a row is. The workspace's
   * own path is neither when somebody opens a subdirectory, which is why this is
   * a field rather than a comparison against the row's root: doing that made
   * `repo/packages/app` read as a worktree of `repo`, drawn with a worktree's
   * mark and offered a button that would have deleted the checkout around it.
   */
  readonly worktree?: string;
  /**
   * The repository's page, for a workspace whose `origin` is on GitHub.
   *
   * Only GitHub: a URL is built from a remote, and github.com is the only host
   * DevHub knows the shape of. A remote it cannot build a page for has nothing
   * here rather than a guess that leads somewhere wrong.
   */
  readonly repositoryUrl?: string;
  /**
   * Where this workspace's Issues and pull requests are numbered, for a
   * workspace whose `origin` is on GitHub: `upstream` in a fork, else
   * `origin` — the repository `issue` and `pullRequest` are read from.
   *
   * What a bare `#128` in a GUI Agent's conversation links to. Absent, it is
   * not a link: a number without a repository names nothing.
   */
  readonly issueRepository?: RepositoryReference;
  /**
   * Work here that removing the folder would destroy, as of the last look.
   *
   * Tracked changes and untracked files alike. Absent when DevHub could not
   * tell, which is not the same as clean.
   *
   * It decides whether removing the worktree is *asked about*, and never
   * whether the removal is safe: it is a poll up to a minute old, so a removal
   * DevHub believes is safe still goes to git without `--force` and git's
   * refusal is the authority. Absent is treated as dirty — the question is the
   * safe branch, and DevHub not knowing is not a reason to skip it.
   */
  readonly dirty?: boolean;
  /**
   * Commits here that the branch's upstream does not have.
   *
   * `0` when the branch is level with what it tracks, and absent when there is
   * nothing to compare against — a branch nobody has pushed, or a repository
   * with no remotes. Absent is not zero: "there is nothing to push" and "there
   * is nowhere to push it" are different answers, and only one of them means a
   * push would help.
   */
  readonly ahead?: number;
  /**
   * What `origin` calls its default branch, when the clone knows.
   *
   * Absent means not knowing, and the shortcut that reads it stays quiet then:
   * it is how "this branch is the trunk" is decided, and offering to open a
   * pull request from the trunk is a button with nothing to do.
   */
  readonly defaultBranch?: string;
  /** The Issue the branch names. */
  readonly issue?: KnownItem;
  /**
   * The pull request out from the checked-out branch.
   *
   * Found by asking the branch what is out from it, not by reading closing
   * keywords out of open pull request bodies — so it is here for a branch that
   * names no Issue at all, and it is here after the pull request is merged or
   * closed. Where a branch has more than one, it is the live one, and the most
   * recently updated of those.
   */
  readonly pullRequest?: KnownItem;
  /**
   * GitHub has not said yet what is out from this branch. Without it, no
   * `pullRequest` means that there is none.
   */
  readonly pullRequestUnknown?: true;
  /**
   * DevHub knows which Issue this is and has not heard back yet.
   *
   * The third answer to "what is this working on?", and it needs to exist
   * because the branch is now read on a much faster clock than GitHub is
   * asked. A branch you have just switched to appears at once; for the second
   * or two before GitHub answers, the row would otherwise look like a branch
   * that is about no Issue — the same blank that used to hide every failure,
   * arriving now on every successful switch.
   *
   * Never present alongside `issue` or `unavailable`: those are answers, and
   * this is the state of having none yet.
   */
  readonly pending?: {
    readonly number: number;
    /**
     * GitHub's own limit holds the reading back until then (ms since the
     * epoch); it goes on by itself after that.
     */
    readonly until?: number;
  };
  /**
   * Why this row cannot say what the workspace is working on.
   *
   * A branch called `feature/128-…` is a workspace that *is* about Issue 128
   * whether or not GitHub answered. Without this the row looked exactly like a
   * branch that names no Issue at all, and the reason — a number that is
   * really a pull request, a private repository, a token without the scope,
   * a rate limit — was one line at the foot of the whole Sidebar, attached to
   * nothing. Two different facts drawn identically, with the explanation kept
   * somewhere else, is how "it just does not link" becomes unanswerable.
   *
   * One field rather than one per failing step, because the row is asking a
   * single question — *what is this working on?* — and every way of failing to
   * answer it produces the same blank. A second channel for the failures that
   * happen before an Issue number is known would be a second way of saying the
   * one thing, and the two would drift: git refusing to run, an `origin` that
   * is not a GitHub repository, and GitHub declining to answer all leave the
   * person looking at the same empty line, and all of them belong here.
   *
   * `number` is present only when the branch actually named an Issue — the
   * failures upstream of that (no git, no repository, a remote DevHub cannot
   * resolve) know there is a question but not which one.
   *
   * It is never present alongside `issue`: what was last known outranks a look
   * that failed, because a network that dropped must not read as an Issue that
   * closed. So this appears only when there is nothing known to show instead,
   * and it is replaced the moment a later look succeeds.
   */
  readonly unavailable?: {
    /** The Issue the branch named, when the branch got far enough to name one. */
    readonly number?: number;
    /**
     * GitHub's, git's or DevHub's: to `devhub --tell` in the program's words,
     * and on the row in the person's.
     */
    readonly reason: Reason;
  };
}

/** Every open Workspace's, made anew from the readings at each telling. */
export interface WorkspaceRepositories {
  readonly workspaces: readonly WorkspaceRepository[];
}

/** What was last read of the Workspace `workspaceId`; undefined before its first round. */
export function repositoryOf(
  { workspaces }: WorkspaceRepositories,
  workspaceId: WorkspaceId | undefined,
): WorkspaceRepository | undefined {
  return workspaces.find((one) => one.workspaceId === workspaceId);
}

/** Whether a Workspace's Issues are in `repository`. */
export const isOfRepository = (
  { issueRepository }: Pick<WorkspaceRepository, "issueRepository">,
  repository: RepositoryReference,
): boolean =>
  issueRepository !== undefined &&
  sameRepositoryName(issueRepository, repository);
