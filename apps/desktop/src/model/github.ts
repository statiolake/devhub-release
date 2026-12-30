/**
 * What DevHub reads out of GitHub, as rules about strings.
 *
 * They are rules rather than requests because both sides of the IPC seam ask
 * them: the page validates an Issue URL as it is typed, and main parses the
 * same URL to know what to clone. Two implementations would disagree on the
 * first URL neither author thought about.
 *
 * Nothing here talks to the network.
 */

import type { Brand } from "./brand.js";
import { countedWords } from "./amounts.js";

export interface RepositoryReference {
  readonly owner: string;
  readonly repository: string;
}

export interface IssueReference extends RepositoryReference {
  readonly number: number;
}

export function repositoryName({
  owner,
  repository,
}: RepositoryReference): string {
  return `${owner}/${repository}`;
}

/**
 * Undefined: the checkout's own (`own`, its page). Else an upstream's in a
 * fork, a tracker's.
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

export function repositoryUrl(repository: RepositoryReference): string {
  return `https://github.com/${repositoryName(repository)}`;
}

/**
 * How GitHub spells one: `_` is a managed account's. Every pattern that reads
 * an owner is made of this.
 */
export const OWNER_PATTERN = "[A-Za-z0-9][A-Za-z0-9_-]*";

/** Spelled as an owner is, with `.`, but neither `.` nor `..`. */
export const REPOSITORY_PATTERN =
  "(?!\\.{1,2}(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+";

const OWNER_NAME = new RegExp(`^${OWNER_PATTERN}$`, "u");
const REPOSITORY_NAME = new RegExp(`^${REPOSITORY_PATTERN}$`, "u");

export function isRepositorySpelled({
  owner,
  repository,
}: RepositoryReference): boolean {
  return OWNER_NAME.test(owner) && REPOSITORY_NAME.test(repository);
}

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
 * Which of GitHub's two numbered things a reference names: they share one
 * sequence per repository, so the number alone cannot say, and every reference
 * that travels has to carry which it was.
 */
export const GITHUB_ITEM_KINDS = ["issue", "pull"] as const;
export type GitHubItemKind = (typeof GITHUB_ITEM_KINDS)[number];

export const ITEM_KIND_WORDS: Readonly<Record<GitHubItemKind, string>> = {
  issue: "Issue",
  pull: "PR",
};

/**
 * What the flow that assigns work takes. The two differ in one way that matters
 * to it, which is what `kind` is for: an Issue has no branch yet, and a pull
 * request is a branch that already exists.
 */
export interface GitHubItem extends IssueReference {
  readonly kind: GitHubItemKind;
}

/** Nothing but the path tells the two apart. */
export function parseGitHubItemUrl(url: string): GitHubItem | undefined {
  const read = itemPage(url);
  return read?.host.toLowerCase() === "github.com" ? read.item : undefined;
}

const ITEM_PAGE = new RegExp(
  `^https?://(?:www\\.)?([^/\\s]+)/(${OWNER_PATTERN})/(${REPOSITORY_PATTERN})/(issues|pull)/(\\d+)(?:[/?#].*)?$`,
  "iu",
);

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

/** The addresses as a refusal spells them. */
export const REPOSITORY_URL_FORM = "https://github.com/OWNER/NAME";
export const ISSUE_URL_FORM = `${REPOSITORY_URL_FORM}/issues/N`;
export const PULL_URL_FORM = `${REPOSITORY_URL_FORM}/pull/N`;
export const ITEM_URL_FORMS = `${ISSUE_URL_FORM} か ${PULL_URL_FORM}`;

export const NOT_AN_ITEM_URL =
  "GitHub の Issue またはプルリクエストの URL ではありません。";

/** Up to its path, an address is one in any case. */
const SCHEME_AND_HOST = /^[a-z]+:\/\/[^/?#]*/iu;

/** `rest`: what follows its name (a pattern). */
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

export const shortCommit = (commit: string): string => commit.slice(0, 7);

/**
 * A repository's own page (a trailing `/` or `.git` allowed), not one of its
 * Issues or files.
 */
export function parseGitHubRepositoryUrl(
  url: string,
): RepositoryReference | undefined {
  return repositoryAt(url, "/?");
}

/**
 * The repository of any page under it (`/issues/128`, `/pull/7/files`, `/blob/main/x.ts`).
 * GitHub's own top-level sections (`/orgs/…`, `/settings/…`) are pages of no
 * repository, but read here as one that no checkout is of.
 */
export function parseGitHubRepositoryOfPage(
  url: string,
): RepositoryReference | undefined {
  return repositoryAt(url, "(?:[/?#].*)?");
}

/**
 * A pull request's URL is deliberately none: this is what the poller and the
 * sidebar read, and both ask Issue questions of what they get.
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

export function issueUrl(issue: IssueReference): string {
  return gitHubItemUrl({ ...issue, kind: "issue" });
}

export function gitHubItemUrl(item: GitHubItem): string {
  const section = item.kind === "pull" ? "pull" : "issues";
  return `${repositoryUrl(item)}/${section}/${String(item.number)}`;
}

/**
 * Which Issue or pull request an item is: the one thing every lookup, link and
 * task compares it by (`docs/orchestrator.md`, "One item, one id"). Which of
 * the two it is, is asked of the item (`GitHubItem.kind`), never of its id.
 */
export type GitHubItemId = Brand<string, "GitHubItemId">;

function idAt(host: string, item: IssueReference): GitHubItemId {
  return `https://${host}/${repositoryName(item)}/issues/${String(item.number)}`.toLowerCase() as GitHubItemId;
}

export function itemId(item: IssueReference): GitHubItemId {
  return idAt("github.com", item);
}

/**
 * `/files`, a comment's anchor, `www.` and letter case are the same item;
 * undefined for any other link.
 */
export function linkedItem(url: string): GitHubItemId | undefined {
  const item = parseGitHubItemUrl(url);
  return item === undefined ? undefined : itemId(item);
}

/**
 * Its item, on whichever host (a GitHub Enterprise's too), or for any other
 * link the address itself.
 */
export function linkId(url: string): GitHubItemId {
  const read = itemPage(url);
  return read === undefined
    ? (url.trim() as GitHubItemId)
    : idAt(read.host, read.item);
}

/**
 * By its Issue's page: its kind is not known until it is read. Undefined for a
 * link that is no item's.
 */
export const itemOfId = (id: GitHubItemId): GitHubItem | undefined =>
  parseGitHubItemUrl(id);

/** Where it is to be read or given back as a pull request. */
export function pullPage(id: GitHubItemId): string {
  return id.replace("/issues/", "/pull/");
}

export const sameItem = (a: IssueReference, b: IssueReference): boolean =>
  itemId(a) === itemId(b);

/** Each item once, by the first said of it. */
export const distinctItems = <T extends IssueReference>(
  items: Iterable<T>,
): readonly T[] => [...itemsById(items).values()];

/** Nothing that was read of it: what a record of DevHub's keeps. */
export const itemAlone = ({
  owner,
  repository,
  number,
  kind,
}: GitHubItem): GitHubItem => ({ owner, repository, number, kind });

/** The first of two that are one stands. */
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
 * `in`: another repository's, a tracker's, as the branch names it. Absent, the
 * number is numbered where the checkout numbers its Issues (`issueRepositoryOf`
 * in `shell/repositoryStatus.ts`).
 */
export interface BranchIssue {
  readonly number: number;
  readonly in?: RepositoryReference;
}

/**
 * How GitHub writes a reference across repositories, how DevHub names one on
 * screen, and how a branch names an Issue of another repository. The one
 * definition of that form — what `issueFromBranch` reads, and what DevHub asks
 * a tracker's Issue's branch to carry (`devhub --tell issue assign`) — so the
 * two cannot disagree.
 */
export function issueName(issue: IssueReference): string {
  return `${repositoryName(issue)}#${String(issue.number)}`;
}

export function parseIssueName(name: string): IssueReference | undefined {
  const match = /^([^#]*)#(\d+)$/u.exec(name.trim());
  const repository = parseRepositoryName(match?.[1] ?? "");
  return match === null || repository === undefined
    ? undefined
    : { ...repository, number: Number(match[2]) };
}

/** Any other link as it is. */
export function linkName(url: string): string {
  const item = parseGitHubItemUrl(url);
  return item === undefined ? url : issueName(item);
}

/**
 * `issueName`'s form in a branch's name. The owner is a whole path segment; the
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
 * A Workspace is linked to its Issue by this and nothing else: a record cannot
 * follow a checkout, and the branch is what is checked out. It is how a branch
 * made outside DevHub — by hand, by an agent, on another machine — is
 * recognised too.
 * - `acme/tracker#128` (`issueName`) says in the code repository that the
 *   branch is for a tracker's Issue, which a bare number would misattribute to
 *   the code repository's own #128.
 * - `#128` is read wherever it appears: no other convention puts a `#` in a
 *   branch name, so nothing about the surroundings has to agree with anything.
 * - A bare `128` has to look like the name DevHub itself would have made:
 *   `feature/128-…`, the number first in its path segment and a dash after it.
 *   Both halves are load-bearing, because a bare number in a branch name is
 *   usually not an Issue — dropping the slash makes `v2-rewrite` an Issue, and
 *   dropping the dash makes `release/2024` one. The prefix stays deliberately
 *   loose: several segments deep (`alice/fix/128-…`) is how a shared remote is
 *   usually laid out, and a segment may be empty.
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
 * `own`: where the checkout's Issues are numbered, and so a branch's bare
 * number.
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

/** Whether two names of an owner, a repository or `owner/repo` are one: GitHub reads them in any case. */
export function sameGitHubName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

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
 * The flow does not ask for a branch name, because the good name is the one you
 * have *after* reading the Issue: asking gets a placeholder typed to get past
 * the question. So DevHub types the placeholder, work starts immediately, and
 * the agent is asked to rename it — which is a sentence in a template the
 * person owns, not a rule in here.
 *
 * `issueFromBranch` reads it, so a workspace on it is linked to its Issue from
 * the first second, and stays linked through the rename as long as the new name
 * keeps the number.
 */
export function wipBranchForIssue(issueNumber: number): string {
  return `feature/${String(issueNumber)}-wip`;
}

/**
 * An Issue is `open` or `closed`; a pull request is `draft` only while it is
 * open: GitHub keeps the flag on one closed without ever being marked ready,
 * and that one is closed.
 */
export type ItemState = "open" | "draft" | "closed" | "merged";

/** Why an Issue was closed, when GitHub says. */
export const CLOSE_REASONS = ["completed", "not_planned", "duplicate"] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

export function isItemOpen(state: ItemState): boolean {
  return state === "open" || state === "draft";
}

/** Where a draft is not said apart. */
export function stateSansDraft(state: ItemState): Exclude<ItemState, "draft"> {
  return state === "draft" ? "open" : state;
}

/** A draft is open too. */
export function standsSame(a: ItemState, b: ItemState): boolean {
  return a === b || (isItemOpen(a) && isItemOpen(b));
}

export interface ItemSummary {
  /** What GraphQL, and a write about it, names it by. */
  readonly nodeId: string;
  readonly title: string;
  readonly state: ItemState;
  readonly stateReason?: CloseReason;
}

/** Closed with its work not done. */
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
 * What the CI says of a pull request's head commit.
 *
 * `state` is GitHub's own rollup over every check run and commit status, folded
 * into the three verdicts a person acts on, and not one recomputed from the
 * counts, because the rollup is what the pull request page and branch
 * protection go by.
 */
export interface Checks {
  readonly state: (typeof CHECKS_STATES)[number];
  readonly total: number;
  readonly failing: number;
  readonly pending: number;
}

/**
 * A pull request's unresolved conversations, of the page of them that was read; `uncounted`: how many were past it.
 * Carried rather than dropped, so that a lower bound is never said as the
 * whole.
 */
export interface Conversations {
  readonly unresolved: number;
  readonly uncounted: number;
}

/** Whether any is or may be: one past the page read counts as unresolved. */
export function anyUnresolved({
  unresolved,
  uncounted,
}: Conversations): boolean {
  return unresolved > 0 || uncounted > 0;
}

export function unresolvedCount({
  unresolved,
  uncounted,
}: Conversations): string {
  return `${String(unresolved)}${uncounted > 0 ? "+" : ""}`;
}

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
 * What every reading of a pull request's own part says, so an absent one is
 * *none*, never not read.
 */
export interface PullSummary {
  readonly conversations: Conversations;
  readonly review?: (typeof REVIEW_DECISIONS)[number];
  readonly checks?: Checks;
  /** The commit `checks` is about. */
  readonly head?: string;
}

/** In a word and a count each: `none`, never nothing. */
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
 * What is here beyond the summary only the Orchestrator's source asks for:
 * absent, not read.
 */
export interface PullState extends PullSummary {
  readonly awaiting?: number;
  readonly commentMarkers?: readonly string[];
  readonly authoredByMe?: boolean;
  readonly additions?: number;
  readonly deletions?: number;
  /** The branch it is to merge into. */
  readonly base?: string;
  /** `owner/name`: a fork's, or its own. */
  readonly headRepo?: string;
  readonly headBranch?: string;
}

/** `owner/number`, as GitHub names it. */
export interface ProjectSeen {
  readonly ref: string;
  readonly title?: string;
  /**
   * As GitHub says it: an organisation's and a user's Projects are at different
   * addresses, and a ref does not say which its owner is.
   */
  readonly url?: string;
}

export interface ItemBoard extends Pick<ProjectSeen, "ref" | "title"> {
  /** The Status field's option; null when none is set. */
  readonly lane: string | null;
  /** GitHub's colour name for that option (`GREEN`, `YELLOW`, …). */
  readonly color?: string;
}

/** A card on a Project may have none set. */
export function laneWords({ lane }: ItemBoard): string {
  return lane ?? "Status 未設定";
}

export interface ItemBoards {
  readonly boards: readonly ItemBoard[];
  /**
   * `boards` is not known to be all of them: `partial` (not read yet, cut
   * short, or one this token may not see), or `unreadable` (the token may not
   * read Projects at all). Its being on no Project named here is then not known.
   */
  readonly boardsUnread?: "partial" | "unreadable";
}

/** An item's conversation comments, not its review threads. */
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
 * An item as GitHub last said it: the one picture of it, whoever read it and
 * whoever shows it. What is not read is absent (what is read and is none is
 * said as none), so nothing is claimed of it.
 */
export interface KnownItem extends GitHubItem, ItemSummary, ItemBoards {
  readonly pull?: PullState;
  readonly assignees?: readonly string[];
  readonly assignedToMe?: boolean;
  /** Moved by a comment, a review, a thread, a label, an assignee, a push. */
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
  /** It no longer merges cleanly. */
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

export function isOpenAndMine(
  item: Pick<KnownItem, "state" | "assignedToMe">,
): boolean {
  return isItemOpen(item.state) && item.assignedToMe === true;
}

/** Whether it is the person's to have done. */
export function inPopulation(
  item: Pick<KnownItem, "state" | "assignedToMe" | "boards">,
): boolean {
  return isOpenAndMine(item) && item.boards.length > 0;
}

export function fromFork(item: NamedItem): boolean {
  const head = item.pull?.headRepo;
  return head !== undefined && !sameGitHubName(head, repositoryName(item));
}

/** Without a `state`, nothing of it is read. */
export type NamedItem =
  | KnownItem
  | (GitHubItem & {
      readonly [K in Exclude<keyof KnownItem, keyof GitHubItem>]?: undefined;
    });

/** One that was not is a name alone, of which nothing is said. */
export function isItemRead(item: NamedItem | undefined): item is KnownItem {
  return item?.state !== undefined;
}

/** A pull request's own (its reviews, its checks) comes after the item. */
export function isPullRead(
  item: KnownItem | undefined,
): item is KnownItem & Required<Pick<KnownItem, "pull">> {
  return item?.pull !== undefined;
}

export function isItemState(value: unknown): value is ItemState {
  return typeof value === "string" && Object.hasOwn(ITEM_STATE_WORDS, value);
}

export const ITEM_STATE_WORDS: Readonly<Record<ItemState, string>> = {
  open: "オープン",
  draft: "ドラフト",
  closed: "クローズ済み",
  merged: "マージ済み",
};

export const CHECK_WORDS: Readonly<Record<Checks["state"], string>> = {
  passing: "成功",
  failing: "失敗",
  pending: "実行中",
};

export const CLOSE_REASON_WORDS: Readonly<Record<CloseReason, string>> = {
  completed: "完了",
  not_planned: "対応しない",
  duplicate: "重複",
};

/**
 * Which GitHub account this machine is signed in as, or why DevHub cannot say.
 *
 * Asked for a repository typed as a bare name (`ipc/workspaceOpening.ts`). Two
 * answers and no default: a page that guessed an owner would clone somebody
 * else's repository under a name the person did recognise, which is the worst
 * way to be wrong.
 */
export type GitHubLogin =
  | { readonly kind: "login"; readonly login: string }
  /** In the person's words: a sheet draws it. */
  | { readonly kind: "unknown"; readonly reason: string };

/** However it is written: GitHub reads a login in any case. */
export function loginKey(login: string): string {
  return login.toLowerCase();
}

/** Undefined (a deleted one) is nobody. */
export function sameLogin(a: string | undefined, b: string): boolean {
  return a !== undefined && loginKey(a) === loginKey(b);
}
