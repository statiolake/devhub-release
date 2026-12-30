import type { WorkspaceRepository } from "./workspaceRepository.js";
import { issueFromBranch, type GitHubItem } from "./github.js";
import { baseName, joinPath, parentPath, isPartName } from "./pathNames.js";

/**
 * Where the worktree for a piece of work goes. It is named for the work, not
 * for the branch it holds: a branch is renamed once somebody knows what the
 * work is, and a folder named after the old name would then be a second one for
 * the same Issue.
 *
 * A rule about strings, so the page can show where the worktree is going to
 * land before main makes it there. It is only where a *new* one goes: a branch
 * checked out already is found by git's own record (`ensureWorktree`,
 * `main/shell/gitCheckouts.ts`), whatever its folder is called.
 */

/** `listed`: it was there when `branch` was picked. */
export const branchNowhere = (branch: string, listed = false): string =>
  `${branch} はこのマシンにも、このクローンのどのリモートにも${listed ? "もう" : ""}ありません。`;

export type WorkItem = Pick<GitHubItem, "kind" | "number">;

/**
 * The work a worktree is made for: an Issue, a pull request, or simply a branch
 * somebody named. One picked by name exists already, here or on a remote, so it
 * is checked out and never created. One named to be made (`create`) is work
 * that has no Issue yet, and is started from the remote's default branch when
 * it is nowhere yet.
 */
export type WorktreeWork =
  | WorkItem
  | { readonly kind: "branch"; readonly create?: boolean };

/**
 * What became of the fetch an assignment starts with. `on-disk`: it failed and
 * the person said to go on with the copy on this machine, or there is no
 * `origin` to fetch; the refs are then what there is, and nothing more is asked
 * of the network.
 */
export type OriginFetch = "fetched" | "on-disk";

export interface WorktreeOnBranch {
  readonly path: string;
  readonly branch?: string;
}

export interface WorktreeTerms {
  /**
   * Go ahead from the `origin` already on disk when the fetch fails: set only
   * when the person has been shown the reason and said to carry on anyway.
   * Otherwise a fetch that fails stops the worktree and is reported.
   */
  readonly allowStaleBase?: boolean;
  /**
   * The fetch this assignment already began with (`fetchOriginFirst`): `origin`
   * is not fetched again. Absent, the operation fetches for itself.
   */
  readonly origin?: OriginFetch;
  /**
   * The folder the work was in before: a session's, a closed Workspace's. It is
   * the answer while it is there, whatever its branch is now. Removed, the
   * worktree is made again in it: it is where the CLI kept the session, and
   * where its own resume looks first. Something else in that place falls back
   * to the usual name.
   */
  readonly folder?: string;
  /**
   * The worktree's folder name, given by whoever asked (`--worktree-name`) and
   * taken exactly. Never falls back on another name: a folder there already, or
   * the branch checked out in another worktree, is refused.
   */
  readonly folderName?: string;
  /**
   * The orchestrator's side asked: one made now is marked as its
   * (`ORCHESTRATOR_LOCK_REASON`), one found is left as it is. What it made is
   * all its sweep removes (`main/shell/finishedWork.ts`).
   */
  readonly forOrchestrator?: true;
}

/** The branch's where it has one, else one made for it first. */
export interface WorktreeWanted extends WorktreeTerms {
  /** A folder of the clone, on the Workspace's machine: where git is run. */
  readonly clone: string;
  readonly work: WorktreeWork;
  readonly branch: string;
}

/**
 * What a worktree is named by: an Issue's number. A pull request's is that of
 * the Issue its branch names, so it is reviewed in the folder the Issue was
 * worked in; one that names none has its own.
 *
 * An Issue of another repository is named with that repository too
 * (`owner-repo-128`): its number alone would be the folder of the checkout's
 * own Issue 128.
 */
export function worktreeFolderLabel(work: WorkItem, branch: string): string {
  const named = issueFromBranch(branch);
  const number =
    work.kind === "issue" ? work.number : (named?.number ?? work.number);
  return named?.in !== undefined && named.number === number
    ? `${named.in.owner}-${named.in.repository}-${String(number)}`
    : String(number);
}

/**
 * Whether git takes `name` for a branch to make: its own rule (`git
 * check-ref-format --branch`), and its own list of characters, whatever DevHub
 * takes for a line of text (`hasControlCharacter`).
 */
export function canNameBranch(name: string): boolean {
  return (
    name !== "" &&
    name !== "@" &&
    name !== "HEAD" &&
    !name.startsWith("-") &&
    !name.endsWith(".") &&
    !name.includes("..") &&
    !name.includes("@{") &&
    // eslint-disable-next-line no-control-regex -- git refuses control characters
    !/[\u0000-\u0020\u007f~^:?*[\\]/u.test(name) &&
    name
      .split("/")
      .every(
        (part) =>
          part !== "" && !part.startsWith(".") && !part.endsWith(".lock"),
      )
  );
}

export function worktreeNameProblem(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed === "") return "--worktree-name needs a folder name";
  if (trimmed !== name)
    return `--worktree-name ${JSON.stringify(name)} has spaces around it`;
  if (name.includes("/") || name.includes("\\"))
    return `--worktree-name ${JSON.stringify(name)} is one folder name, beside the clone: no / in it`;
  if (!isPartName(name) || name.startsWith("-"))
    return `--worktree-name ${JSON.stringify(name)} is not a folder name to make`;
  return undefined;
}

/**
 * The folder `name` beside the main worktree, exactly. Beside the current one,
 * a worktree made from inside another would nest in it.
 */
export function namedWorktreeDirectory(
  mainWorktree: string,
  name: string,
): string {
  return joinPath(parentPath(mainWorktree), name);
}

export function worktreeFolderPrefix(repositoryFolder: string): string {
  return `${repositoryFolder}_`;
}

/** `{main worktree's parent}/{repo}_{number}`. */
export function worktreeDirectory(
  mainWorktree: string,
  work: WorkItem,
  branch: string,
): string {
  const name =
    worktreeFolderPrefix(baseName(mainWorktree)) +
    worktreeFolderLabel(work, branch);
  return namedWorktreeDirectory(mainWorktree, name);
}

/**
 * Where a worktree picked by its branch goes: the Issue's folder when the
 * branch names one (`feature/128-short-name` → `{repo}_128`), as the Issue flow
 * would have made it. A branch that names none has nothing steadier than its
 * own name (`release/2.0` → `{repo}_release-2.0`).
 */
export function branchWorktreeDirectory(
  mainWorktree: string,
  branch: string,
): string {
  const named = issueFromBranch(branch);
  const suffix =
    named !== undefined
      ? worktreeFolderLabel({ kind: "issue", number: named.number }, branch)
      : dashed(branch);
  const name =
    worktreeFolderPrefix(baseName(mainWorktree)) +
    (suffix.length > 0 ? suffix : "branch");
  return namedWorktreeDirectory(mainWorktree, name);
}

export function newWorktreeDirectory(
  mainWorktree: string,
  {
    work,
    branch,
    folderName,
  }: Pick<WorktreeWanted, "work" | "branch" | "folderName">,
): string {
  if (folderName !== undefined)
    return namedWorktreeDirectory(mainWorktree, folderName);
  return work.kind === "branch"
    ? branchWorktreeDirectory(mainWorktree, branch)
    : worktreeDirectory(mainWorktree, work, branch);
}

/**
 * What every worktree DevHub makes for this repository starts with: a session
 * that ran in a folder under it ran in one of them, even after the folder is
 * gone.
 */
export function worktreeSiblingPrefix(mainWorktree: string): string {
  return namedWorktreeDirectory(
    mainWorktree,
    worktreeFolderPrefix(baseName(mainWorktree)),
  );
}

/**
 * The DevHub worktree of `clone` that `folder` is in; undefined when it is
 * named otherwise.
 */
export function worktreeFolderOf(
  clone: string,
  folder: string,
): string | undefined {
  return worktreeNamedBy(worktreeSiblingPrefix(clone), folder);
}

/** The folder starting with `prefix` (`worktreeSiblingPrefix`) that `path` is or is in. */
export function worktreeNamedBy(
  prefix: string,
  path: string,
): string | undefined {
  if (!path.startsWith(prefix)) return undefined;
  const [named] = path.slice(prefix.length).split("/");
  return named ? `${prefix}${named}` : undefined;
}

export interface WorktreeOfClone {
  readonly clone: string;
  readonly worktree: string;
}

/**
 * The clones `folder` could be a DevHub worktree of, by its name alone: a `_`
 * of any name on its way may be the one that ends the clone's.
 */
export function possibleClonesOf(folder: string): readonly WorktreeOfClone[] {
  const parts = folder.split("/");
  return parts.slice(1).flatMap((part, index) => {
    const parent = parts.slice(0, index + 1).join("/");
    return [...part.matchAll(/_/gu)].flatMap(({ index: cut }) => {
      const clone = `${parent}/${part.slice(0, cut)}`;
      const worktree = cut > 0 ? worktreeFolderOf(clone, folder) : undefined;
      return worktree === undefined ? [] : [{ clone, worktree }];
    });
  });
}

type Checkouts = Pick<WorkspaceRepository, "mainWorktree" | "worktree">;

/**
 * The main checkout it is a worktree of; undefined: it is the repository
 * itself, or no repository. Said of the checkout a folder sits in: one inside
 * the repository is no worktree of it.
 */
export function worktreeOf(
  repository: Checkouts | undefined,
): string | undefined {
  return repository?.worktree !== undefined &&
    repository.worktree !== repository.mainWorktree
    ? repository.mainWorktree
    : undefined;
}

/**
 * Whether closing this Workspace deletes a folder (`model/commands.ts`): the
 * one rule, which main acts by and the Sidebar's button is worded by.
 *
 * Removing the main worktree is not a close, it is losing the repository. The
 * row has to be the checkout's root, not merely inside it: `git worktree
 * remove` takes the root, so a Workspace opened on `worktree/packages/app`
 * would delete the whole checkout around it, a folder the person never named.
 */
export function closingDeletesWorktree(
  repository: Checkouts | undefined,
  root: string,
): boolean {
  return worktreeOf(repository) !== undefined && repository?.worktree === root;
}

/** The worktree a close of its Workspace deletes, as git last said it is. */
export interface ClosingFolder {
  readonly root: string;
  readonly branch: string | undefined;
  /** Undefined: it could not be told. */
  readonly dirty: boolean | undefined;
}

export function closingFolder(
  repository:
    | (NonNullable<Parameters<typeof closingDeletesWorktree>[0]> &
        Partial<Pick<ClosingFolder, "branch" | "dirty">>)
    | undefined,
  root: string,
): ClosingFolder | undefined {
  return closingDeletesWorktree(repository, root)
    ? { root, branch: repository?.branch, dirty: repository?.dirty }
    : undefined;
}

/**
 * A clean one goes without --force: git still refuses if that was a stale look.
 * Any other goes only once whoever closes it said that it goes with what is in
 * it, which is what --force is.
 */
export function worktreeRemoval({
  dirty,
}: Pick<ClosingFolder, "dirty">): "remove" | "remove-anyway" {
  return dirty === false ? "remove" : "remove-anyway";
}

/**
 * `text` as a part of a folder's or a branch's name: every character either
 * would trip on (`/` above all) turned into `-`, none of it at an end.
 */
export function dashed(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^[-.]+|[-.]+$/gu, "");
}

/** Undefined: the repository is bare. */
export function mainCheckout(commonDir: string): string | undefined {
  return baseName(commonDir) === ".git" ? parentPath(commonDir) : undefined;
}

/**
 * `gitDir`: a linked worktree's own, `<common>/worktrees/<name>`; undefined: it
 * is none's.
 */
export function commonDirOf(gitDir: string): string | undefined {
  const records = parentPath(gitDir);
  return baseName(records) === "worktrees" ? parentPath(records) : undefined;
}

export const DELETE_A_KEPT_WORKTREE =
  "不要なら、開いてからもう一度閉じると、確認のうえで削除できます。";
