import type { WorkspaceRepository } from "./workspaceRepository.js";
import { issueFromBranch, type GitHubItem } from "./github.js";
import { baseName, joinPath, parentPath, isPartName } from "./pathNames.js";

/**
 * Where the worktree for a piece of work goes.
 *
 * A worktree is named for the *work* — the Issue it is for — and not for the
 * branch it holds. A branch is renamed once somebody knows what the work is
 * (`feature/128-wip` becomes `feature/128-short-name`), and a folder named
 * after the old name would then be a second folder for the same Issue the
 * next time the work is checked out for review. The number does not change.
 *
 * It is written here once, as a rule about strings, and the main process and
 * the page both read it — the page to show where the worktree is going to land
 * before the person commits to it, main to actually make it there.
 *
 * The parent is always the *main* worktree's parent, never the current one's.
 * A worktree made from inside another worktree otherwise nests, and the work's
 * directory would then depend on where you happened to be standing.
 *
 * The name is only where a *new* worktree goes. A branch that is already
 * checked out somewhere is found by git's own record of which worktree holds
 * which branch (`ensureWorktree`), whatever its folder is called — including
 * the `{repo}_{branch}` folders earlier versions of DevHub made.
 */

/** Why the work on `branch` cannot begin: neither this machine nor a remote of the clone has it. `listed`: it had, when `branch` was picked. */
export const branchNowhere = (branch: string, listed = false): string =>
  `${branch} はこのマシンにも、このクローンのどのリモートにも${listed ? "もう" : ""}ありません。`;

/** The work a worktree is for: an Issue, or a pull request. */
export type WorkItem = Pick<GitHubItem, "kind" | "number">;

/**
 * The work a worktree is made for: an Issue or a pull request it is assigned
 * to an Agent for, or simply a branch somebody named (the workspace picker's
 * branch rows, a session resumed on the branch it ran on, `workspace open
 * --worktree`).
 *
 * A branch picked by name exists already — here, or on a remote it was listed
 * from — so, like a pull request's, it is checked out and never created. One
 * named to be made (`create`: the picker's New Branch row, `workspace open
 * --worktree`) is work that has no Issue yet — the investigation an Issue is
 * written from — and is started from the remote's default branch, as an
 * Issue's is, when it is nowhere yet. Either way the folder is named for the
 * branch (`branchWorktreeDirectory`), or for the Issue its name carries.
 */
export type WorktreeWork =
  | WorkItem
  | { readonly kind: "branch"; readonly create?: boolean };

/**
 * What became of the fetch an assignment starts with.
 *
 * - `fetched`: `origin` was fetched just now, so what the refs say about it is
 *   what it has today, and the remote can be asked which branch is its default.
 * - `on-disk`: it was not — the fetch failed and the person said to go on with
 *   the copy on this machine, or there is no `origin` to fetch — so the refs
 *   are what there is, and nothing more is asked of the network.
 */
export type OriginFetch = "fetched" | "on-disk";

/** A worktree's folder, and the branch it is on, when it is on one. */
export interface WorktreeOnBranch {
  readonly path: string;
  readonly branch?: string;
}

/** On what terms a worktree is made, and where. */
export interface WorktreeTerms {
  /**
   * Go ahead from the `origin` already on disk when the fetch fails.
   *
   * Absent means no: a fetch that fails stops the worktree and is reported,
   * and this is set only when the person has been shown the reason and said
   * to carry on anyway.
   */
  readonly allowStaleBase?: boolean;
  /**
   * The fetch this assignment already began with (`fetchOriginFirst`).
   *
   * Present, `origin` is not fetched again: `fetched` reads the refs as
   * current and asks the remote for its default branch, `on-disk` reads them
   * as they are and asks the network nothing. Absent, the operation fetches
   * for itself, as a branch picked in the workspace picker does.
   */
  readonly origin?: OriginFetch;
  /**
   * The folder the work was in before: a session's, a closed Workspace's.
   *
   * It is the answer while it is there, whatever its branch is now. Removed,
   * the worktree is made again in it, in place of the name the work gives it:
   * it is where the CLI kept the session, and where its own resume looks
   * first. Something else in that place falls back to the usual name.
   */
  readonly folder?: string;
  /**
   * The worktree's folder name, given by whoever asked (`--worktree-name`
   * from the orchestrator's side): the folder beside the clone, taken
   * exactly. Never falls back on another name: a folder there already, or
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

/**
 * The worktree a Workspace is opened on (`open_folder`): the branch's where it
 * has one, else one made for it first.
 */
export interface WorktreeWanted extends WorktreeTerms {
  /** A folder of the clone, on the Workspace's machine: where git is run. */
  readonly clone: string;
  readonly work: WorktreeWork;
  readonly branch: string;
}

/**
 * What a worktree is named by: the Issue's number.
 *
 * An Issue is its own number. A pull request is named by the Issue it is for
 * when DevHub can tell, and DevHub tells the way it tells everywhere else —
 * by the Issue its branch names (`issueFromBranch`, the rule the Sidebar
 * links a Workspace to its Issue by) — so an Issue's worktree and the
 * worktree its pull request is reviewed in are the same folder. A pull
 * request whose branch names no Issue is named by its own number.
 *
 * An Issue of another repository — a tracker's, which the branch names as
 * `owner/repo#128` — is named with that repository too
 * (`owner-repo-128`): its number alone would be the folder of the
 * checkout's own Issue 128.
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
 * Whether git takes `name` for a branch to make: its own rule
 * (`git check-ref-format --branch`), asked before a branch of that name is
 * offered. The characters it refuses are git's list, whatever DevHub takes
 * for a line of text (`hasControlCharacter`).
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

/**
 * Why `name` cannot be a worktree's folder name as given (`--worktree-name`),
 * or undefined: one path segment, not `.` or `..`, not starting with `-`.
 */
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
 * Where a worktree named by its caller goes (`--worktree-name`): the folder
 * `name` beside the main worktree, exactly. Nothing is derived from the
 * branch or the Issue.
 */
export function namedWorktreeDirectory(
  mainWorktree: string,
  name: string,
): string {
  return joinPath(parentPath(mainWorktree), name);
}

/** What the folder of a worktree DevHub makes begins with: its repository's own folder name. */
export function worktreeFolderPrefix(repositoryFolder: string): string {
  return `${repositoryFolder}_`;
}

/**
 * `{main worktree's parent}/{repo}_{number}` — a sibling of the repository,
 * named for the repository and the Issue (see `worktreeFolderLabel`).
 */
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
 * Where a worktree picked by its branch goes — the workspace picker's branch
 * rows, and a session resumed in a worktree that is gone.
 *
 * The same sibling as an Issue's, under the same rule: a branch that carries
 * an Issue number (`feature/128-short-name`, `issueFromBranch`) is that
 * Issue's work and lands in `{repo}_128`, the folder the Issue flow would have
 * made for it (a tracker's, `feature/acme/tracker#128-…`, in
 * `{repo}_acme-tracker-128`). A branch that names no Issue has nothing steadier than its own
 * name, so the folder is named for it, every character a folder name would
 * trip on (`/` above all) turned into `-`: `release/2.0` → `{repo}_release-2.0`.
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

/**
 * Where a new worktree goes, of the clone whose main worktree is given: the
 * folder named by whoever asked, else the work's.
 */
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
 * The prefix every worktree DevHub makes for this repository starts with:
 * `{main worktree's parent}/{repo}_`. A session that ran in a folder under it
 * ran in one of this repository's worktrees, even after the folder is gone.
 */
export function worktreeSiblingPrefix(mainWorktree: string): string {
  return namedWorktreeDirectory(
    mainWorktree,
    worktreeFolderPrefix(baseName(mainWorktree)),
  );
}

/**
 * The DevHub worktree of `clone` that `folder` is in (`<clone>_<name>`,
 * `worktreeSiblingPrefix`); undefined when it is named otherwise.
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

/** A clone, and the folder of a worktree of it. */
export interface WorktreeOfClone {
  readonly clone: string;
  readonly worktree: string;
}

/**
 * The clones `folder` could be a DevHub worktree of, by its name alone, each
 * with that worktree's folder: a `_` of any name on its way may be the one
 * that ends the clone's.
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

/** The checkouts git names for a folder: the repository's main one, and the folder's own. */
type Checkouts = Pick<WorkspaceRepository, "mainWorktree" | "worktree">;

/**
 * The main checkout the checkout of `repository` is a worktree of; undefined:
 * it is the repository itself, or no repository. Said of the checkout a
 * folder sits in: one inside the repository is no worktree of it.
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
 * Whether closing this workspace deletes a folder — the one rule, in one place.
 *
 * "Close" and "delete the worktree" are the same act in DevHub: a worktree is a
 * folder git made so that work could happen somewhere, and closing the
 * workspace while leaving the folder is how a machine fills with checkouts
 * nobody can account for. So there is exactly one question — *is this row a
 * worktree of something?* — and everything that closes a workspace asks it
 * here: main, to decide what to do, and the sidebar, so its button can say what
 * it is about to do rather than guessing at a second copy of the rule.
 *
 * Three facts have to hold, and each of them rules out a real row:
 *
 *   - git knows a main worktree for it. Its absence is the whole of what "not a
 *     repository" means, and a plain folder is only ever closed.
 *   - the checkout is not that main worktree. Removing the repository itself is
 *     not a close, it is losing the repository.
 *   - the row *is* the checkout's root, not merely inside it. `git worktree
 *     remove` takes the root, so a workspace opened on `worktree/packages/app`
 *     would delete the whole checkout around it — a folder the person never
 *     named.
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
  /** Whether it holds changes not committed; undefined: it could not be told. */
  readonly dirty: boolean | undefined;
}

/** The folder a close of the Workspace at `root` deletes (`closingDeletesWorktree`), if it deletes one. */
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
 * How a worktree that goes is removed. A clean one without --force: git still
 * refuses if that was a stale look. Any other only once whoever closes it
 * said that it goes with what is in it, which is what --force is.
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

/** The main checkout of the repository whose common git directory is `commonDir`; undefined: it is bare. */
export function mainCheckout(commonDir: string): string | undefined {
  return baseName(commonDir) === ".git" ? parentPath(commonDir) : undefined;
}

/** The common git directory of the linked worktree whose own is `gitDir` (`<common>/worktrees/<name>`); undefined: it is no linked worktree's. */
export function commonDirOf(gitDir: string): string | undefined {
  const records = parentPath(gitDir);
  return baseName(records) === "worktrees" ? parentPath(records) : undefined;
}

/** How the person deletes a worktree DevHub left where it is. */
export const DELETE_A_KEPT_WORKTREE =
  "不要なら、開いてからもう一度閉じると、確認のうえで削除できます。";
