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

import type { Brand } from "./brand.js";
import { countedWords } from "./amounts.js";

/** A repository, as GitHub names one. */
export interface RepositoryReference {
  readonly owner: string;
  readonly repository: string;
}

/** An Issue, as GitHub names one. */
export interface IssueReference extends RepositoryReference {
  readonly number: number;
}

/** `owner/name`, as GitHub writes a repository. */
export function repositoryName({
  owner,
  repository,
}: RepositoryReference): string {
  return `${owner}/${repository}`;
}

/**
 * `owner/name` of the repository `item` is numbered in, when that is not the
 * checkout's own (`own`, its page): an upstream's in a fork, a tracker's.
 */
export function repositoryElsewhere(
  item: GitHubItem,
  own: string | undefined,
): string | undefined {
  const its = parseGitHubRepositoryUrl(own ?? "");
  return its !== undefined && sameRepositoryName(its, item)
    ? undefined
    : repositoryName(item);
}

/** A repository's page. */
export function repositoryUrl(repository: RepositoryReference): string {
  return `https://github.com/${repositoryName(repository)}`;
}

/**
 * How GitHub spells an owner: letters, digits, `-` and `_` (a managed
 * account's), beginning with a letter or a digit. Every pattern that reads
 * one is made of this.
 */
export const OWNER_PATTERN = "[A-Za-z0-9][A-Za-z0-9_-]*";

/** How GitHub spells a repository's own name: those and `.`, but neither `.` nor `..`. */
export const REPOSITORY_PATTERN =
  "(?!\\.{1,2}(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+";

const OWNER_NAME = new RegExp(`^${OWNER_PATTERN}$`, "u");
const REPOSITORY_NAME = new RegExp(`^${REPOSITORY_PATTERN}$`, "u");

/** Whether both halves of `repository` are spelled as GitHub spells them. */
export function isRepositorySpelled({
  owner,
  repository,
}: RepositoryReference): boolean {
  return OWNER_NAME.test(owner) && REPOSITORY_NAME.test(repository);
}

/** What is said of a name `parseRepositoryName` does not read. */
export const notRepositoryName = (typed: string) =>
  `${typed} は owner/repo の形ではありません`;

/** `owner/name` (`repositoryName`), read back; undefined for anything else. */
export function parseRepositoryName(
  text: string,
): RepositoryReference | undefined {
  const [owner = "", repository = "", ...rest] = text.split("/");
  return rest.length === 0 && isRepositorySpelled({ owner, repository })
    ? { owner, repository }
    : undefined;
}

/**
 * Which of GitHub's two numbered things a reference names.
 *
 * They share one sequence per repository — #128 is an Issue or a pull request
 * and never both — so the number alone cannot say, and every reference that
 * travels has to carry which it was.
 */
export const GITHUB_ITEM_KINDS = ["issue", "pull"] as const;
export type GitHubItemKind = (typeof GITHUB_ITEM_KINDS)[number];

/** What a kind of item is called in a line: `PR #12`. */
export const ITEM_KIND_WORDS: Readonly<Record<GitHubItemKind, string>> = {
  issue: "Issue",
  pull: "PR",
};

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
  const read = itemPage(url);
  return read?.host.toLowerCase() === "github.com" ? read.item : undefined;
}

const ITEM_PAGE = new RegExp(
  `^https?://(?:www\\.)?([^/\\s]+)/(${OWNER_PATTERN})/(${REPOSITORY_PATTERN})/(issues|pull)/(\\d+)(?:[/?#].*)?$`,
  "iu",
);

/** The item a page of any host is of, a GitHub Enterprise's too. */
function itemPage(
  url: string,
): { readonly host: string; readonly item: GitHubItem } | undefined {
  const match = ITEM_PAGE.exec(url.trim());
  if (!match) return undefined;
  const [, host, owner, repository, section, number] = match;
  return {
    host: host!,
    item: {
      owner: owner!,
      repository: repository!,
      number: Number(number),
      kind: section!.toLowerCase() === "pull" ? "pull" : "issue",
    },
  };
}

/** The addresses as a refusal spells them: a repository's (`parseGitHubRepositoryUrl`), an Issue's and a pull request's (`parseGitHubItemUrl`). */
export const REPOSITORY_URL_FORM = "https://github.com/OWNER/NAME";
export const ISSUE_URL_FORM = `${REPOSITORY_URL_FORM}/issues/N`;
export const PULL_URL_FORM = `${REPOSITORY_URL_FORM}/pull/N`;
export const ITEM_URL_FORMS = `${ISSUE_URL_FORM} か ${PULL_URL_FORM}`;

/** What is said of an address `parseGitHubItemUrl` does not read. */
export const NOT_AN_ITEM_URL =
  "GitHub の Issue またはプルリクエストの URL ではありません。";

/** An address up to its path, which is one in any case. */
const SCHEME_AND_HOST = /^[a-z]+:\/\/[^/?#]*/iu;

/** The repository a GitHub address names, where what follows its name is `rest` (a pattern). */
function repositoryAt(
  url: string,
  rest: string,
): RepositoryReference | undefined {
  const match = new RegExp(
    `^https?://(?:www\\.)?github\\.com/(${OWNER_PATTERN})/(${REPOSITORY_PATTERN}?)(?:\\.git)?${rest}$`,
    "u",
  ).exec(url.trim().replace(SCHEME_AND_HOST, (it) => it.toLowerCase()));
  if (!match) return undefined;
  const [, owner, repository] = match;
  if (!owner || !repository) return undefined;
  return { owner, repository };
}

/** A commit as a line about it names it. */
export const shortCommit = (commit: string): string => commit.slice(0, 7);

/**
 * `https://github.com/owner/repo`, and nothing else: a repository's own page
 * (a trailing `/` or `.git` allowed), not one of its Issues or files.
 */
export function parseGitHubRepositoryUrl(
  url: string,
): RepositoryReference | undefined {
  return repositoryAt(url, "/?");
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
  return repositoryAt(url, "(?:[/?#].*)?");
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
  return gitHubItemUrl({ ...issue, kind: "issue" });
}

/** The URL an Issue or a pull request is read at. */
export function gitHubItemUrl(item: GitHubItem): string {
  const section = item.kind === "pull" ? "pull" : "issues";
  return `${repositoryUrl(item)}/${section}/${String(item.number)}`;
}

/**
 * Which Issue or pull request an item is: the one thing every lookup, link
 * and task compares it by. GitHub numbers a repository's Issues and pull
 * requests together, so `/issues/128` and `/pull/128` are two addresses of one
 * item: its id is the address `/issues/N`, lower case, whichever of them it is
 * (GitHub sends a pull request's on to its own page). Which it is, is asked of
 * the item (`GitHubItem.kind`), never of its id.
 *
 * What GitHub itself holds on to is the item's node id
 * (`ItemSummary.nodeId`), which only its answers say; a name becomes another
 * once its repository is renamed or the Issue transferred. So a link has the
 * id of the name it was written with until GitHub first answers for it, and
 * the name the answer gives is the item's from then on (`KnownItems.idOf`):
 * the tasks' links under the old one are written anew under it
 * (`TaskStore.itemsRenamed`).
 */
export type GitHubItemId = Brand<string, "GitHubItemId">;

/** The id of item `n` of `repository`, on `host`. */
function idAt(host: string, item: IssueReference): GitHubItemId {
  return `https://${host}/${repositoryName(item)}/issues/${String(item.number)}`.toLowerCase() as GitHubItemId;
}

/** `item`'s id. */
export function itemId(item: IssueReference): GitHubItemId {
  return idAt("github.com", item);
}

/**
 * The item `url` is a page of (`/files`, a comment's anchor, `www.` and
 * letter case are the same item); undefined for any other link.
 */
export function linkedItem(url: string): GitHubItemId | undefined {
  const item = parseGitHubItemUrl(url);
  return item === undefined ? undefined : itemId(item);
}

/**
 * What any link is told apart by: its item, on whichever host (a GitHub
 * Enterprise's too), or for any other link the address itself.
 */
export function linkId(url: string): GitHubItemId {
  const read = itemPage(url);
  return read === undefined
    ? (url.trim() as GitHubItemId)
    : idAt(read.host, read.item);
}

/** The item `id` is, by its Issue's page: its kind is not known until it is read. Undefined for a link that is no item's. */
export const itemOfId = (id: GitHubItemId): GitHubItem | undefined =>
  parseGitHubItemUrl(id);

/** The page of the pull request `id` is, where it is to be read or given back as one. */
export function pullPage(id: GitHubItemId): string {
  return id.replace("/issues/", "/pull/");
}

/** Whether two are one item, whichever of its pages each was named by. */
export const sameItem = (a: IssueReference, b: IssueReference): boolean =>
  itemId(a) === itemId(b);

/** `items` with each item once, by the first said of it. */
export const distinctItems = <T extends IssueReference>(
  items: Iterable<T>,
): readonly T[] => [...itemsById(items).values()];

/** Which item `item` is, and nothing that was read of it: what a record of DevHub's keeps. */
export const itemAlone = ({
  owner,
  repository,
  number,
  kind,
}: GitHubItem): GitHubItem => ({ owner, repository, number, kind });

/** `items` by what each is; the first of two that are one stands. */
export function itemsById<T extends IssueReference>(
  items: Iterable<T> | undefined,
): ReadonlyMap<GitHubItemId, T> {
  const out = new Map<GitHubItemId, T>();
  for (const item of items ?? []) {
    const id = itemId(item);
    if (!out.has(id)) out.set(id, item);
  }
  return out;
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
 * An Issue or pull request by its whole name, `owner/repo#128`: how GitHub
 * writes a reference across repositories, how DevHub names one on screen, and
 * how a branch names an Issue of another repository, anywhere in the name
 * (`feature/acme/tracker#128-tidy`). The one definition of that form — what
 * `issueFromBranch` reads, and what DevHub asks a tracker's Issue's branch to
 * carry (`devhub --tell issue assign`) — so the two cannot disagree.
 */
export function issueName(issue: IssueReference): string {
  return `${repositoryName(issue)}#${String(issue.number)}`;
}

/** `issueName`'s form alone, read back; undefined for anything else. */
export function parseIssueName(name: string): IssueReference | undefined {
  const match = /^([^#]*)#(\d+)$/u.exec(name.trim());
  const repository = parseRepositoryName(match?.[1] ?? "");
  return match === null || repository === undefined
    ? undefined
    : { ...repository, number: Number(match[2]) };
}

/** The item `url` is a page of, by its name; any other link as it is. */
export function linkName(url: string): string {
  const item = parseGitHubItemUrl(url);
  return item === undefined ? url : issueName(item);
}

/**
 * `issueName`'s form, read back. The owner is a whole path segment; the
 * repository is the segment's text up to the `#`, and does not end in `-`, so
 * `feature/fix-#1234-crash` is still Issue 1234 of the checkout's own
 * repository rather than one of a repository called `fix-`.
 */
const QUALIFIED_ISSUE = new RegExp(
  `(?:^|/)(${OWNER_PATTERN})/(${REPOSITORY_PATTERN})(?<!-)#(\\d+)`,
  "u",
);

/**
 * The Issue a branch name says it is for, by DevHub's own naming convention.
 *
 * A Workspace is linked to its Issue by this and nothing else (see
 * `Workspace` in `workspace.ts`): a record cannot follow a checkout, and the
 * branch is what is checked out. It is how a branch made outside DevHub — by
 * hand, by an agent, on another machine — is recognised too.
 *
 * Three ways of writing it, because there are three things to tell apart.
 *
 * `acme/tracker#128` names Issue 128 of `acme/tracker` (`issueName`):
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
 * A number with its sigil (`feature/#1234`) names an Issue as plainly as a
 * branch can, so it is a rule of its own and none of the ambiguous way's
 * apply to it.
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

/** Whether two names (an owner's, a repository's, `owner/repo`) are one to GitHub, which reads them in any case. */
export function sameGitHubName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Whether two references are one GitHub repository. */
export function sameRepositoryName(
  left: RepositoryReference,
  right: RepositoryReference,
): boolean {
  return (
    sameGitHubName(left.owner, right.owner) &&
    sameGitHubName(left.repository, right.repository)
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
 * How an item stands. An Issue is `open` or `closed`; a pull request is
 * `draft` only while it is open: GitHub keeps the flag on one closed without
 * ever being marked ready, and that one is closed.
 */
export type ItemState = "open" | "draft" | "closed" | "merged";

/** Why an Issue was closed, when GitHub says. */
export const CLOSE_REASONS = ["completed", "not_planned", "duplicate"] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** Nothing has ended it: a draft is open too. */
export function isItemOpen(state: ItemState): boolean {
  return state === "open" || state === "draft";
}

/** The state where a draft is said apart, or not at all: a draft is `open`. */
export function stateSansDraft(state: ItemState): Exclude<ItemState, "draft"> {
  return state === "draft" ? "open" : state;
}

/** Whether two readings say an item stands the same: a draft is open too. */
export function standsSame(a: ItemState, b: ItemState): boolean {
  return a === b || (isItemOpen(a) && isItemOpen(b));
}

/** What an item is called and how it stands: what every reading of it says. */
export interface ItemSummary {
  /** GitHub's node id: what GraphQL, and a write about it, names it by. */
  readonly nodeId: string;
  readonly title: string;
  readonly state: ItemState;
  readonly stateReason?: CloseReason;
}

/** Closed with its work not done: `not_planned`, or a duplicate of another. */
export function closedUndone(item: ItemSummary): boolean {
  return item.stateReason === "not_planned" || item.stateReason === "duplicate";
}

export const CHECKS_STATES = ["passing", "failing", "pending"] as const;

export const REVIEW_DECISIONS = [
  "approved",
  "changes_requested",
  "review_required",
] as const;

/**
 * What a pull request's CI says about its head commit.
 *
 * `state` is GitHub's own rollup over every check run and commit status,
 * folded into the three verdicts a person acts on. It is GitHub's verdict and
 * not one recomputed from the counts, because the rollup is what the pull
 * request page and branch protection go by. The counts are how many checks
 * are in each of the two verdicts that ask something of you, out of `total`,
 * so the words can say "3 of 12".
 */
export interface Checks {
  readonly state: (typeof CHECKS_STATES)[number];
  readonly total: number;
  readonly failing: number;
  readonly pending: number;
}

/**
 * A pull request's review conversations nobody has resolved yet, of the page
 * of them that was read; `uncounted`: how many were past it. Carried rather
 * than dropped, so that a lower bound is never said as the whole.
 */
export interface Conversations {
  readonly unresolved: number;
  readonly uncounted: number;
}

/** Whether any is, or may be: one not read counts as unresolved. */
export function anyUnresolved({
  unresolved,
  uncounted,
}: Conversations): boolean {
  return unresolved > 0 || uncounted > 0;
}

/** How many are unresolved, in figures: `3+` where some were not read. */
export function unresolvedCount({
  unresolved,
  uncounted,
}: Conversations): string {
  return `${String(unresolved)}${uncounted > 0 ? "+" : ""}`;
}

/**
 * How many are unresolved, in words. A count read from only the first page of
 * threads says so, rather than being said as the whole of it: "2 unresolved
 * conversations" about a pull request with two hundred threads, most of them
 * never looked at, would be a number that is merely what fitted.
 */
export function conversationsText({
  unresolved,
  uncounted,
}: Conversations): string {
  const counted = countedWords("未解決の会話", unresolved);
  return uncounted === 0
    ? counted
    : `${counted}、${countedWords("ほか未集計", uncounted)}`;
}

/**
 * A pull request's review and its head commit's CI: what every reading of
 * its own part says, so an absent one is *none*, never not read.
 */
export interface PullSummary {
  readonly conversations: Conversations;
  /** GitHub's review decision; absent when it has none. */
  readonly review?: (typeof REVIEW_DECISIONS)[number];
  /** Absent when nothing has reported on the head commit. */
  readonly checks?: Checks;
  /** The commit `checks` is about. */
  readonly head?: string;
}

/** A pull request's summary said in a word and a count each: `none`, never nothing. */
export interface PullStands {
  readonly review: NonNullable<PullSummary["review"]> | "none";
  readonly unresolved: number;
  readonly checks: Checks["state"] | "none";
}

export function pullStands(pull: PullSummary): PullStands {
  return {
    review: pull.review ?? "none",
    unresolved: pull.conversations.unresolved,
    checks: pull.checks?.state ?? "none",
  };
}

/**
 * All that is read of a pull request alone. What is here beyond the summary
 * only the Orchestrator's source asks for: absent, not read.
 */
export interface PullState extends PullSummary {
  /** Its unresolved conversations whose last comment is not the viewer's. */
  readonly awaiting?: number;
  /** The bracketed markers its unresolved conversations open with. */
  readonly commentMarkers?: readonly string[];
  readonly authoredByMe?: boolean;
  /** Its diff, in lines. */
  readonly additions?: number;
  readonly deletions?: number;
  /** The branch it is to merge into. */
  readonly base?: string;
  /** `owner/name` of the repository its head is in: a fork's, or its own. */
  readonly headRepo?: string;
  readonly headBranch?: string;
}

/** A Project (`owner/number`), as GitHub names it. */
export interface ProjectSeen {
  readonly ref: string;
  readonly title?: string;
  /**
   * Its page, as GitHub says it: an organisation's and a user's Projects are
   * at different addresses, and a ref does not say which its owner is.
   */
  readonly url?: string;
}

/** A Project an item is on, and its lane there. */
export interface ItemBoard extends Pick<ProjectSeen, "ref" | "title"> {
  /** The Status field's option; null when none is set. */
  readonly lane: string | null;
  /** GitHub's colour name for that option (`GREEN`, `YELLOW`, …). */
  readonly color?: string;
}

/** The lane in words: a card on a Project may have none set. */
export function laneWords({ lane }: ItemBoard): string {
  return lane ?? "Status 未設定";
}

/** The Projects an item is on. */
export interface ItemBoards {
  readonly boards: readonly ItemBoard[];
  /**
   * `boards` is not known to be all of them: `partial` (not read yet, cut
   * short, or one this token may not see), or `unreadable` (the token may not
   * read Projects at all). Its being on no Project named here is then not known.
   */
  readonly boardsUnread?: "partial" | "unreadable";
}

/** An item's conversation comments (not review threads): how many, and the last one. */
export interface ItemComments {
  readonly count: number;
  readonly last?: {
    readonly url?: string;
    readonly author?: string;
    /**
     * Written by DevHub's side (an agent, as the person): it starts with a
     * bracketed marker line (`[devhub]`) — recognisable, so no event.
     */
    readonly devhub: boolean;
    /**
     * Its author is the viewer — the person's own login, whoever typed it
     * (the person, or an agent with their token): no event. Who typed it
     * cannot be told apart, so it is never carried as the person's words.
     */
    readonly mine: boolean;
  };
}

/**
 * An Issue or a pull request, as GitHub last said it: the one picture of one,
 * whoever read it and whoever shows it. What is not read is absent (what is
 * read and is none is said as none), so nothing is claimed of it.
 */
export interface KnownItem extends GitHubItem, ItemSummary, ItemBoards {
  /** A pull request's own; absent: not read yet. */
  readonly pull?: PullState;
  /** Its assignees' logins. */
  readonly assignees?: readonly string[];
  /** Whether the viewer is one of them (assignment is per item). */
  readonly assignedToMe?: boolean;
  /**
   * GitHub's `updatedAt`: moved by a comment, a review, a thread, a label,
   * an assignee, a push (what a `changed:` gate compares).
   */
  readonly updatedAt?: string;
  readonly comments?: ItemComments;
  /**
   * The items GitHub relates it to, by the address it gave: an Issue's closing pull
   * requests, a pull request's closing Issues (`Fixes #n` included), and
   * either side's Development connections still standing.
   */
  readonly related?: readonly GitHubItem[];
  /** Why `related` is not known in full, in words. */
  readonly relatedUnknown?: string;
  /**
   * An Issue's blockers (GitHub's "blocked by"), when GitHub gave the list
   * in full; absent otherwise, so nothing is judged from part of it.
   */
  readonly blockedBy?: readonly (GitHubItem & ItemSummary)[];
  /** A pull request that no longer merges cleanly. */
  readonly conflict?: boolean;
  /**
   * The newest notification mentioning the viewer or asking its review;
   * null: the notifications were read and none does.
   */
  readonly asked?: {
    readonly reason: "mention" | "review_requested";
    /** The thread's `updated_at`: one mark per notification. */
    readonly at: string;
  } | null;
  /**
   * `state` is newer than the reading of the items around it, which said
   * another: what is told from two items' states waits for theirs.
   */
  readonly stateAhead?: true;
}

/** Whether `item` is open and assigned to the person. */
export function isOpenAndMine(
  item: Pick<KnownItem, "state" | "assignedToMe">,
): boolean {
  return isItemOpen(item.state) && item.assignedToMe === true;
}

/** Whether `item` is the person's to have done: open, assigned to them, and on a Project of theirs. */
export function inPopulation(
  item: Pick<KnownItem, "state" | "assignedToMe" | "boards">,
): boolean {
  return isOpenAndMine(item) && item.boards.length > 0;
}

/** Whether a pull request's head is in another repository than its own: a fork's. */
export function fromFork(item: NamedItem): boolean {
  const head = item.pull?.headRepo;
  return head !== undefined && !sameGitHubName(head, repositoryName(item));
}

/** An item somebody names, read or not: without a `state`, nothing of it is read. */
export type NamedItem =
  | KnownItem
  | (GitHubItem & {
      readonly [K in Exclude<keyof KnownItem, keyof GitHubItem>]?: undefined;
    });

/** Whether `value` is a state of an item. */
export function isItemState(value: unknown): value is ItemState {
  return typeof value === "string" && Object.hasOwn(ITEM_STATE_WORDS, value);
}

/** How an item stands, in the person's words. */
export const ITEM_STATE_WORDS: Readonly<Record<ItemState, string>> = {
  open: "オープン",
  draft: "ドラフト",
  closed: "クローズ済み",
  merged: "マージ済み",
};

/** What its head commit's CI says, in words. */
export const CHECK_WORDS: Readonly<Record<Checks["state"], string>> = {
  passing: "成功",
  failing: "失敗",
  pending: "実行中",
};

/** Why an Issue was closed, in the person's words. */
export const CLOSE_REASON_WORDS: Readonly<Record<CloseReason, string>> = {
  completed: "完了",
  not_planned: "対応しない",
  duplicate: "重複",
};

/**
 * Which GitHub account this machine is signed in as, or why DevHub cannot say.
 *
 * Asked so that a repository typed as a bare name means the same thing here as
 * it does to `gh repo clone`. Two answers and no default: a page that guessed
 * an owner would clone somebody else's repository under a name the person did
 * recognise, which is the worst way to be wrong.
 */
export type GitHubLogin =
  | { readonly kind: "login"; readonly login: string }
  /** In the person's words: a sheet draws it. */
  | { readonly kind: "unknown"; readonly reason: string };

/** The one name of an account, however its login is written: GitHub reads a login in any case. */
export function loginKey(login: string): string {
  return login.toLowerCase();
}

/** Whether two logins are one account; undefined (a deleted one) is nobody. */
export function sameLogin(a: string | undefined, b: string): boolean {
  return a !== undefined && loginKey(a) === loginKey(b);
}
