/**
 * What each Workspace is working on, as git and GitHub last said: read by
 * `main/shell/repositoryStatus.ts` alone.
 */

import type { WorkspaceId } from "./ids.js";
import {
  sameRepositoryName,
  type KnownItem,
  type RepositoryReference,
} from "./github.js";
import type { Reason } from "./refusal.js";

/**
 * Apart from the snapshot, on its own clock: it is observed rather than
 * decided, and folded into the snapshot every poll would be a revision of the
 * whole application state.
 */
export interface WorkspaceRepository {
  readonly workspaceId: WorkspaceId;
  /** What is checked out; absent: it is not a repository. */
  readonly branch?: string;
  /**
   * `branch` has no commit under it yet (a repository made on GitHub a minute
   * ago and cloned): there is nothing to cut a worktree from, and the row says
   * so.
   */
  readonly unborn?: boolean;
  /**
   * The path of its repository's main worktree: git's own answer, and the only
   * honest way to tell that two open Workspaces are the same repository in two
   * places.
   */
  readonly mainWorktree?: string;
  /**
   * The root of the checkout this Workspace sits in: `mainWorktree` for the
   * repository itself. Its own path would not do for either, since it may be a
   * subdirectory: `repo/packages/app` is no worktree of `repo`.
   */
  readonly worktree?: string;
  /**
   * Of an `origin` on GitHub only: a URL is built from a remote, and github.com
   * is the only host DevHub knows the shape of.
   */
  readonly repositoryUrl?: string;
  /**
   * Where its Issues and pull requests are numbered (`issueRepositoryOf`,
   * `main/shell/repositoryStatus.ts`). Absent, a bare `#128` in a conversation
   * is not a link: a number without a repository names nothing.
   */
  readonly issueRepository?: RepositoryReference;
  /**
   * Work here that removing the folder would destroy, untracked files included,
   * as of the last look. Absent: DevHub could not tell, which is taken as
   * dirty.
   *
   * It decides whether removing the worktree is *asked about*, and never
   * whether the removal is safe (`removeWorktree` in
   * `main/shell/gitCheckouts.ts` says what is).
   */
  readonly dirty?: boolean;
  /**
   * Commits here that the branch's upstream does not have. Absent is not zero:
   * there is nothing to compare against, as with a branch nobody has pushed.
   */
  readonly ahead?: number;
  /**
   * What `origin` calls its default branch; absent: not known
   * (`main/shell/gitReadings.ts`).
   */
  readonly defaultBranch?: string;
  /** The Issue the branch names. */
  readonly issue?: KnownItem;
  /**
   * The pull request out from the checked-out branch, merged or closed too. It
   * is found by asking the branch what is out from it, so a branch that names
   * no Issue has one. Of several, the live one, and the most recently updated
   * of those.
   */
  readonly pullRequest?: KnownItem;
  /**
   * GitHub has not said yet what is out from this branch. Without it, no
   * `pullRequest` means that there is none.
   */
  readonly pullRequestUnknown?: true;
  /**
   * DevHub knows which Issue this is and has not heard back yet: a branch you
   * have just switched to appears at once, and would look like one that is
   * about no Issue. Never alongside `issue` or `unavailable`.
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
   * Why this row cannot say what the Workspace is working on: a branch that
   * names an Issue is about it whether or not GitHub answered. One field for
   * every way of failing (git refusing to run, an `origin` not on GitHub,
   * GitHub declining to answer), since the row asks one question.
   *
   * Never alongside `issue`: what was last known outranks a look that failed,
   * because a network that dropped must not read as an Issue that closed.
   */
  readonly unavailable?: {
    /** Absent when it failed before an Issue was known. */
    readonly number?: number;
    readonly reason: Reason;
  };
}

/** Every open Workspace's, made anew from the readings at each telling. */
export interface WorkspaceRepositories {
  readonly workspaces: readonly WorkspaceRepository[];
}

/** Undefined before its first round. */
export function repositoryOf(
  { workspaces }: WorkspaceRepositories,
  workspaceId: WorkspaceId | undefined,
): WorkspaceRepository | undefined {
  return workspaces.find((one) => one.workspaceId === workspaceId);
}

export const isOfRepository = (
  { issueRepository }: Pick<WorkspaceRepository, "issueRepository">,
  repository: RepositoryReference,
): boolean =>
  issueRepository !== undefined &&
  sameRepositoryName(issueRepository, repository);
