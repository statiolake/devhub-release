/**
 * A task's cards, its controlling Issue and the pull requests under it
 * (`docs/orchestrator.md`, "One controlling Issue"), and where the task stands
 * by them.
 *
 * The Issue alone is judged: the lane, state and assignees of a pull request
 * under it take no part in the task's state, the start refusal or ownership.
 * Per-PR checks on the work itself (`ci_failing`, `unresolved_comments`) still
 * read it.
 */

import type { MarksOf } from "./condition.js";
import type { WorkflowReading } from "./projectWorkflow.js";
import {
  itemId,
  type GitHubItemId,
  type IssueReference,
  isItemOpen,
  isItemRead,
  type ItemState,
  type NamedItem,
} from "./github.js";
import type { Task } from "./tasks.js";

export interface CardTree {
  readonly issue?: GitHubItemId;
  readonly prs: readonly GitHubItemId[];
  readonly cards: readonly GitHubItemId[];
  /** The cards that are judged: the Issue alone. */
  readonly roots: readonly GitHubItemId[];
}

export function pullKeysOf(task: Task): readonly GitHubItemId[] {
  return task.pulls.map(itemId);
}

export function controllingIssue(
  task: Pick<Task, "issue">,
): GitHubItemId | undefined {
  return task.issue && itemId(task.issue);
}

export function cardTreeOf(task: Task): CardTree {
  const key = controllingIssue(task);
  if (key === undefined) return { prs: [], cards: [], roots: [] };
  const prs = pullKeysOf(task);
  return { issue: key, prs, cards: [key, ...prs], roots: [key] };
}

export function cardsOf(tasks: readonly Task[]): ReadonlySet<GitHubItemId> {
  return new Set(tasks.flatMap((one) => cardTreeOf(one).cards));
}

export function isCardOf(task: Task, item: IssueReference): boolean {
  return cardTreeOf(task).cards.includes(itemId(item));
}

export type CardClass = "closed" | "workable";

/** A card's class, by its state alone; undefined: not read. */
export function cardClassOf(
  item: NamedItem | undefined,
): CardClass | undefined {
  if (!isItemRead(item)) return undefined;
  return isItemOpen(item.state) ? "workable" : "closed";
}

/**
 * A task's standing from its cards. Blocked and held come only from a workflow
 * state (`cardsStateIn`).
 */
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
   * Its workflow state not decided — several states matching, or none
   * (`STEP_UNDECIDED`, docs/orchestrator.md "Reading and entering"): never a
   * hold, the task is not kept waiting for it.
   */
  | { readonly kind: "undecided" }
  /**
   * Its workflow state is `work = "paused"`: waiting, nobody nudged. What
   * it waits for is the workflow's to say, so the hold is said by the
   * state's own name (`state`): 「担当が他の人」, 「レビュー中」.
   */
  | { readonly kind: "held"; readonly state: string };

/** A task's standing from its cards' classes; `undefined`: a card not read. */
export function cardsStateOf(
  classes: readonly (CardClass | undefined)[],
): CardsState {
  if (classes.length === 0) return { kind: "none" };
  if (classes.some((one) => one === "workable")) return { kind: "workable" };
  // A card is not read for DevHub's own limits: not yet, the cap, the rate
  // limit.
  if (classes.some((one) => one === undefined)) return { kind: "unknown" };
  return { kind: "closed" };
}

/**
 * A task's standing from its workflow state: the state's `work` and `done`,
 * nothing else.
 */
export function cardsStateIn(reading: WorkflowReading): CardsState {
  // A fact not read is a card not read (its item, its pull request's
  // details): 未読, read through at once — never a verdict.
  if (reading.kind === "notRead") return { kind: "unknown" };
  if (reading.kind !== "matched") return { kind: "undecided" };
  const { done, work, name } = reading.state;
  if (done === "auto") return { kind: "closed" };
  if (work === "paused") return { kind: "held", state: name };
  return { kind: work === "active" ? "workable" : "blocked" };
}

/**
 * The tree's open pull requests under its closed Issue, an inconsistency the
 * Issue alone does not show. `stateOf`: a card's state as read; undefined: not
 * read, never said.
 */
export function openPrsUnderClosedIssues(
  tree: Pick<CardTree, "issue" | "prs">,
  stateOf: (key: GitHubItemId) => ItemState | undefined,
): MarksOf["pr_under_closed_issue"][] {
  const issue = tree.issue;
  if (issue === undefined) return [];
  const state = stateOf(issue);
  const open = (one: ItemState | undefined) =>
    one !== undefined && isItemOpen(one);
  return state === undefined || isItemOpen(state)
    ? []
    : tree.prs
        .filter((pr) => open(stateOf(pr)))
        .map((card) => ({ card, issue }));
}
