/**
 * What DevHub reads out of GitHub, as rules about strings.
 *
 * Three questions live here, and all three are asked on both sides of the IPC
 * seam — which is why they are rules rather than requests. The page validates
 * an Issue URL as it is typed, and main parses the same URL to know what to
 * clone. The sidebar decides a workspace looks like it belongs to an Issue, and
 * the poller decides which Issue to ask about. Two implementations of any of
 * these would disagree on the first URL neither author thought about.
 *
 * Nothing here talks to the network.
 */

/** A repository, as GitHub names one. */
export interface RepositoryReference {
  readonly owner: string;
  readonly repository: string;
}

/** An Issue, as GitHub names one. */
export interface IssueReference extends RepositoryReference {
  readonly number: number;
}

const OWNER = "[A-Za-z0-9._-]+";

/**
 * Which of GitHub's two numbered things a reference names.
 *
 * They share one sequence per repository — #128 is an Issue or a pull request
 * and never both — so the number alone cannot say, and every reference that
 * travels has to carry which it was.
 */
export type GitHubItemKind = "issue" | "pull";

/**
 * An Issue or a pull request: the two things DevHub can be pointed at.
 *
 * The flow that assigns work takes either. They differ in exactly one way that
 * matters to it — an Issue has no branch yet and a pull request is a branch
 * that already exists — and that difference is what `kind` is for. Everything
 * else about them is the same three fields, which is why this extends the
 * reference rather than being a second kind of thing beside it.
 */
export interface GitHubItem extends IssueReference {
  readonly kind: GitHubItemKind;
}

/**
 * `https://github.com/owner/repo/issues/128`, or `.../pull/128`.
 *
 * The shape of the URL is the whole of the evidence. GitHub numbers Issues and
 * pull requests together, so `/issues/128` and `/pull/128` are different things
 * with the same number, and nothing but the path can tell them apart.
 */
export function parseGitHubItemUrl(url: string): GitHubItem | undefined {
  const match = new RegExp(
    `^https?://(?:www\\.)?github\\.com/(${OWNER})/(${OWNER})/(issues|pull)/(\\d+)(?:[/?#].*)?$`,
    "u",
  ).exec(url.trim());
  if (!match) return undefined;
  const [, owner, repository, section, number] = match;
  if (!owner || !repository || !section || !number) return undefined;
  return {
    owner,
    repository,
    number: Number(number),
    kind: section === "pull" ? "pull" : "issue",
  };
}

/**
 * `https://github.com/owner/repo`, and nothing else: a repository's own page
 * (a trailing `/` or `.git` allowed), not one of its Issues or files.
 */
export function parseGitHubRepositoryUrl(
  url: string,
): RepositoryReference | undefined {
  const match = new RegExp(
    `^https?://(?:www\\.)?github\\.com/(${OWNER})/(${OWNER}?)(?:\\.git)?/?$`,
    "u",
  ).exec(url.trim());
  if (!match) return undefined;
  const [, owner, repository] = match;
  if (!owner || !repository) return undefined;
  return { owner, repository };
}

/**
 * The repository any page of it is: `https://github.com/owner/repo` and
 * everything under it (`/issues/128`, `/pull/7/files`, `/blob/main/x.ts`).
 * GitHub's own top-level sections (`/orgs/…`, `/settings/…`) are pages of
 * no repository, but read here as one that no checkout is of.
 */
export function parseGitHubRepositoryOfPage(
  url: string,
): RepositoryReference | undefined {
  const match = new RegExp(
    `^https?://(?:www\\.)?github\\.com/(${OWNER})/(${OWNER}?)(?:\\.git)?(?:[/?#].*)?$`,
    "u",
  ).exec(url.trim());
  if (!match) return undefined;
  const [, owner, repository] = match;
  if (!owner || !repository) return undefined;
  return { owner, repository };
}

/**
 * `https://github.com/owner/repo/issues/128`, and nothing else.
 *
 * A pull request URL is deliberately not an Issue URL *here*: this is what the
 * poller and the sidebar read, and both ask Issue questions of what they get.
 * The flow that assigns work uses `parseGitHubItemUrl` instead, which takes
 * either and says which it was. One pattern underneath, so the two can never
 * come to disagree about what a GitHub URL looks like.
 */
export function parseIssueUrl(url: string): IssueReference | undefined {
  const item = parseGitHubItemUrl(url);
  if (item?.kind !== "issue") return undefined;
  return {
    owner: item.owner,
    repository: item.repository,
    number: item.number,
  };
}

/** The URL an Issue is read at, from the reference DevHub kept. */
export function issueUrl(issue: IssueReference): string {
  return `https://github.com/${issue.owner}/${issue.repository}/issues/${String(issue.number)}`;
}

/** The URL an Issue or a pull request is read at. */
export function gitHubItemUrl(item: GitHubItem): string {
  const section = item.kind === "pull" ? "pull" : "issues";
  return `https://github.com/${item.owner}/${item.repository}/${section}/${String(item.number)}`;
}

/**
 * The Issue a branch names: its number, and — when the branch names an Issue
 * of another repository, a tracker's — that repository (`in`). Absent `in`,
 * the number is numbered where the checkout numbers its Issues (`upstream` in
 * a fork, else `origin`: `issueRepositoryOf` in `shell/repositoryStatus.ts`).
 */
export interface BranchIssue {
  readonly number: number;
  readonly in?: RepositoryReference;
}

/**
 * How a branch names an Issue of another repository: `owner/repo#128`, the
 * reference GitHub itself writes across repositories, anywhere in the name
 * (`feature/acme/tracker#128-tidy`). The one definition of that form — what
 * `issueFromBranch` reads, and what DevHub asks a tracker's Issue's branch to
 * carry (`devhub --tell issue assign`) — so the two cannot disagree.
 */
export function branchIssueMark(issue: IssueReference): string {
  return `${issue.owner}/${issue.repository}#${String(issue.number)}`;
}

/**
 * `branchIssueMark`'s form, read back. The owner is a whole path segment (a
 * GitHub owner: letters, digits and `-`, not starting with `-`); the
 * repository is the segment's text up to the `#`, and does not end in `-`, so
 * `feature/fix-#1234-crash` is still Issue 1234 of the checkout's own
 * repository rather than one of a repository called `fix-`.
 */
const QUALIFIED_ISSUE =
  /(?:^|\/)([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]*[A-Za-z0-9._])#(\d+)/u;

/**
 * The Issue a branch name says it is for, by DevHub's own naming convention.
 *
 * A Workspace is linked to its Issue by this and nothing else (see
 * `Workspace` in `domain.ts`): a record cannot follow a checkout, and the
 * branch is what is checked out. It is how a branch made outside DevHub — by
 * hand, by an agent, on another machine — is recognised too.
 *
 * Three ways of writing it, because there are three things to tell apart.
 *
 * `acme/tracker#128` names Issue 128 of `acme/tracker` (`branchIssueMark`):
 * the way a branch in the code repository says it is for a tracker's Issue,
 * which a bare number would misattribute to the code repository's own #128.
 *
 * `#128` is read wherever it appears. In a branch name `#` means an Issue and
 * means nothing else — no other convention puts one there — so the sigil is the
 * whole of the evidence and nothing about the surroundings has to agree with
 * anything. `feature/#128`, `step/feature/#128-body` and `feature/fix-#128-crash`
 * are all Issue 128, and so is a name that puts it somewhere this file did not
 * think of.
 *
 * A bare `128` has to look like the name DevHub itself would have made:
 * `feature/128-…`, the number first in its path segment and a dash after it.
 * Both halves are load-bearing, because a bare number in a branch name is
 * usually not an Issue — dropping the slash makes `v2-rewrite` an Issue, and
 * dropping the dash makes `release/2024` one. The prefix stays deliberately
 * loose: several segments deep (`alice/fix/128-…`) is how a shared remote is
 * usually laid out, and a segment may be empty, so a name that starts at the
 * slash reads the same as one that does not.
 *
 * The sigil used to be optional decoration on the strict shape — `#?` inside
 * the one pattern — which meant writing the number the clearest way a person
 * can still had to satisfy every rule the ambiguous way needs. `feature/#1234`
 * named an Issue as plainly as a branch can and was read as naming none, in
 * silence, while `release/2024-q1` was read as Issue 2024. That is backwards,
 * and it is what splitting them fixes.
 */
export function issueFromBranch(branch: string): BranchIssue | undefined {
  const qualified = QUALIFIED_ISSUE.exec(branch);
  if (qualified !== null) {
    const [, owner, repository, number] = qualified;
    return {
      number: Number(number),
      in: { owner: owner!, repository: repository! },
    };
  }
  const sigil = /#(\d+)/u.exec(branch)?.[1];
  if (sigil !== undefined) return { number: Number(sigil) };
  const bare = /^(?:[^/]*\/)+(\d+)-/u.exec(branch)?.[1];
  return bare === undefined ? undefined : { number: Number(bare) };
}

/**
 * Whether `branch` names `item`, in a checkout whose Issues are numbered in
 * `own`: by its full reference, or by its number alone when `item` is
 * numbered in `own`. Owner and repository compare without case, as GitHub's.
 */
export function branchNamesIssue(
  branch: string,
  item: IssueReference,
  own: RepositoryReference,
): boolean {
  const named = issueFromBranch(branch);
  return (
    named !== undefined &&
    named.number === item.number &&
    sameRepositoryName(named.in ?? own, item)
  );
}

/** One GitHub repository, compared as GitHub does: without case. */
export function sameRepositoryName(
  left: RepositoryReference,
  right: RepositoryReference,
): boolean {
  return (
    left.owner.toLowerCase() === right.owner.toLowerCase() &&
    left.repository.toLowerCase() === right.repository.toLowerCase()
  );
}

/**
 * The branch DevHub starts an Issue on, before anybody knows what to call it.
 *
 * `feature/128-wip`. The flow does not ask for a branch name, because the good
 * name is the one you have *after* reading the Issue and this is the moment
 * before: asking produced either a considered answer nobody could give yet or
 * a placeholder typed to get past the question. So DevHub types the
 * placeholder, work starts immediately, and the agent is asked to rename it —
 * which is a sentence in a template the person owns, not a rule in here.
 *
 * It matches `issueFromBranch`, so a workspace on it is linked to its
 * Issue from the first second, and stays linked through the rename as long as
 * the new name keeps the number.
 */
export function wipBranchForIssue(issueNumber: number): string {
  return `feature/${String(issueNumber)}-wip`;
}

/**
 * Whether `link` — an agent's recorded Issue or pull request URL — names
 * `item`. Owner and repository compare without case, as GitHub does; the kind
 * of URL (`issues` or `pull`) does not matter, because the number is one
 * sequence per repository.
 */
export function linkNamesItem(
  link: string | undefined,
  item: Pick<GitHubItem, "owner" | "repository" | "number">,
): boolean {
  const theirs = link === undefined ? undefined : parseGitHubItemUrl(link);
  return (
    theirs !== undefined &&
    theirs.owner.toLowerCase() === item.owner.toLowerCase() &&
    theirs.repository.toLowerCase() === item.repository.toLowerCase() &&
    theirs.number === item.number
  );
}
