/**
 * A task's cards: its controlling Issue and the pull requests under it
 * (`docs/orchestrator.md`, "One controlling Issue").
 *
 * - **The tree.** A task has exactly the Issue it was made for, or none,
 *   and the only other cards it has are that Issue's pull requests — the
 *   ones GitHub relates to it, attached by DevHub (`syncPulls`). A task
 *   with no Issue has no cards and reads nothing from GitHub.
 * - **The cards** are the Issue and its pull requests: the one set every
 *   rule reads (the workflow's facts, completion, the events, what is read
 *   from GitHub by URL).
 * - **The judged card** is the Issue: a pull request under it is only
 *   linked to it, its lane, state and assignees take no part in the
 *   task's state. Per-PR checks on the work itself (`ci_failing`,
 *   `unresolved_comments`) still read it.
 * - **Card classes.** Each card is exactly one of: closed (closed or
 *   merged), not mine (open, not assigned to the person) or workable (open,
 *   assigned). No lane makes a card blocked or parked: a task is held by
 *   its lane only through its Project workflow (`work = "waiting"` reads
 *   blocked, `"paused"` parked; `OrchestratorService.#workflowCardsState`).
 * - **The task's standing from its cards** (`cardsStateOf`; blocked and
 *   parked come only from a workflow state): workable when one
 *   is workable; unknown when none is workable and one is not read from
 *   GitHub (waiting, never nudged: DevHub says why it is unread, as a
 *   DevHub problem); none with no card (a plain task); closed when every
 *   card is closed (not a hold: the completion evaluator's); otherwise
 *   held (only not-mine or closed cards, one not mine): waiting, never
 *   nudged.
 * - **An open pull request under a closed Issue** (`openPrsUnderClosedIssues`)
 *   is an inconsistency the Issue alone does not show: it is said
 *   (`pr_under_closed_issue`).
 *
 * Pure.
 */

import { gitHubItemUrl, parseGitHubItemUrl } from "./github.js";

/** The canonical key of a GitHub Issue or pull request. */
export function cardKey(link: string): string | undefined {
  const item = parseGitHubItemUrl(link.toLowerCase());
  return item === undefined ? undefined : gitHubItemUrl(item).toLowerCase();
}

/** Whether a card key is a pull request's. */
export function isPullKey(key: string): boolean {
  return /\/pull\/\d+$/u.test(key);
}

/** A task's cards: its controlling Issue and its pull requests, by key. */
export interface CardTree {
  /** The controlling Issue; absent: a task with no Issue, and no cards. */
  readonly issue?: string;
  /** The pull requests under it. */
  readonly prs: readonly string[];
  /** Every card: the Issue, then its pull requests. */
  readonly cards: readonly string[];
  /**
   * The cards that are judged: the Issue alone. A pull request under it is
   * only linked to it: it takes no part in the task's state, the start
   * refusal or ownership.
   */
  readonly roots: readonly string[];
}

/** The tree of a task's Issue (`Task.issue`) and pull requests (`Task.pulls`). */
export function cardTreeOf(
  issue: string | undefined,
  pulls: readonly string[],
): CardTree {
  const key = issue === undefined ? undefined : cardKey(issue);
  if (key === undefined || isPullKey(key))
    return { prs: [], cards: [], roots: [] };
  const prs = [
    ...new Set(pulls.flatMap((one) => cardKey(one) ?? []).filter(isPullKey)),
  ];
  return { issue: key, prs, cards: [key, ...prs], roots: [key] };
}

/** A card's facts as read, for its class. */
export interface CardFacts {
  readonly state: "open" | "closed" | "merged";
  /** Assigned to the person, itself (its assignees only, never its author). */
  readonly assignedToMe: boolean;
  readonly projects: readonly {
    readonly project: string;
    readonly lane: string | null;
  }[];
}

export type CardClass = "closed" | "not_mine" | "workable";

/** A card's class, exactly one; undefined: not read. */
export function cardClassOf(
  facts: CardFacts | undefined,
): CardClass | undefined {
  if (facts === undefined) return undefined;
  if (facts.state !== "open") return "closed";
  if (!facts.assignedToMe) return "not_mine";
  return "workable";
}

/** Why a held task waits: its cards are only these (not blocked, none workable). */
export type HeldWhy = "parked" | "not_mine";

/** A task's standing from its cards (`cardsStateOf`). */
export type CardsState =
  | { readonly kind: "none" }
  | { readonly kind: "workable" }
  | { readonly kind: "blocked" }
  /** No workable card, and one not read from GitHub: not known, never nudged. */
  | { readonly kind: "unknown" }
  /**
   * Every card closed, or its workflow state has `done = "auto"` (the
   * completion evaluator closes it there): not a hold.
   */
  | { readonly kind: "closed" }
  /**
   * Its workflow state not decided — unread, several states matching, or
   * none (「ステップ未確定」, docs/orchestrator.md "Reading and entering"):
   * never a hold, the task is not kept waiting for it.
   */
  | { readonly kind: "undecided" }
  | { readonly kind: "held"; readonly why: readonly HeldWhy[] };

/**
 * A task's standing from its cards' classes. A card not read
 * (`undefined`) counts as workable: nothing is known to hold it, so the
 * task is driven as one with no lane rule.
 */
export function cardsStateOf(
  classes: readonly (CardClass | undefined)[],
): CardsState {
  if (classes.length === 0) return { kind: "none" };
  if (classes.some((one) => one === "workable")) return { kind: "workable" };
  // A card not read (DevHub's own limits: not yet, the cap, the rate limit)
  // is neither workable nor blocked: the task's standing is not known.
  if (classes.some((one) => one === undefined)) return { kind: "unknown" };
  if (classes.every((one) => one === "closed")) return { kind: "closed" };
  return { kind: "held", why: ["not_mine"] };
}

/** An open pull request `pr` under the closed Issue `issue`, by key. */
export interface PrUnderClosedIssue {
  readonly pr: string;
  readonly issue: string;
}

/**
 * The tree's open pull requests (neither closed nor merged)
 * under its Issue closed, by each card's state as read (`stateOf`;
 * undefined: not read, never said).
 */
export function openPrsUnderClosedIssues(
  tree: Pick<CardTree, "issue" | "prs">,
  stateOf: (key: string) => CardFacts["state"] | undefined,
): PrUnderClosedIssue[] {
  const issue = tree.issue;
  if (issue === undefined) return [];
  const state = stateOf(issue);
  return state === "open" || state === undefined
    ? []
    : tree.prs
        .filter((pr) => stateOf(pr) === "open")
        .map((pr) => ({ pr, issue }));
}

/** `owner/repo#N`: a card key the short way. */
export function cardRef(key: string): string {
  const parts = /\/([^/]+)\/([^/]+)\/(?:pull|issues)\/(\d+)$/u.exec(key);
  return parts === null ? key : `${parts[1]!}/${parts[2]!}#${parts[3]!}`;
}

/** The words of a held task's reason, as the state says it. */
export const HELD_WORDS: Readonly<Record<HeldWhy, string>> = {
  parked: "寝かせ中",
  not_mine: "担当が他の人",
};

/** `寝かせ中・担当が他の人`: a held task's reasons, for its state. */
export function heldWords(why: readonly HeldWhy[]): string {
  return why.map((one) => HELD_WORDS[one]).join("・");
}

/** The words of each class, as a tree row says it. */
export const CARD_CLASS_WORDS: Readonly<Record<CardClass, string>> = {
  closed: "closed",
  not_mine: "not mine",
  workable: "workable",
};
