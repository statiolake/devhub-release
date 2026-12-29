/**
 * A task's cards: its controlling Issue and the pull requests under it
 * (`docs/orchestrator.md`, "One controlling Issue").
 *
 * - **The tree.** A task has exactly the Issue it was made for, or none,
 *   and the only other cards it has are its pull requests — the ones on
 *   its record (`Task.pulls`: `task link`, and the ones GitHub relates to
 *   the Issue, attached by DevHub). A task
 *   with no Issue has no cards and reads nothing from GitHub.
 * - **The cards** are the Issue and its pull requests: the one set every
 *   rule reads (the workflow's facts, completion, the events, what is read
 *   from GitHub by URL).
 * - **The judged card** is the Issue: a pull request under it is only
 *   linked to it, its lane, state and assignees take no part in the
 *   task's state. Per-PR checks on the work itself (`ci_failing`,
 *   `unresolved_comments`) still read it.
 * - **Card classes.** Each card is exactly one of: closed (closed or
 *   merged) or workable (open). Nothing else of a card decides: not its
 *   lane, its assignees, its labels. What those mean is its Project
 *   workflow's to say, in a state's conditions (`work = "waiting"` reads
 *   blocked, `"paused"` held, under the state's own name;
 *   `cardsStateIn`).
 * - **The task's standing from its cards** (`cardsStateOf`; blocked and
 *   held come only from a workflow state): workable when one
 *   is workable; unknown when none is workable and one is not read from
 *   GitHub (waiting, never nudged: DevHub says why it is unread, as a
 *   DevHub problem); none with no card (a plain task); closed when every
 *   card is closed (not a hold: the completion evaluator's).
 * - **An open pull request under a closed Issue** (`openPrsUnderClosedIssues`)
 *   is an inconsistency the Issue alone does not show: it is said
 *   (`pr_under_closed_issue`).
 *
 * Pure.
 */

import type { MarksOf } from "./condition.js";
import type { WorkflowReading } from "./projectWorkflow.js";
import {
  itemId,
  type GitHubItemId,
  type IssueReference,
  isItemOpen,
  type ItemState,
  type NamedItem,
} from "./github.js";
import type { Task } from "./tasks.js";

/** A task's cards: its controlling Issue and its pull requests, by key. */
export interface CardTree {
  /** The controlling Issue; absent: a task with no Issue, and no cards. */
  readonly issue?: GitHubItemId;
  /** The pull requests under it. */
  readonly prs: readonly GitHubItemId[];
  /** Every card: the Issue, then its pull requests. */
  readonly cards: readonly GitHubItemId[];
  /**
   * The cards that are judged: the Issue alone. A pull request under it is
   * only linked to it: it takes no part in the task's state, the start
   * refusal or ownership.
   */
  readonly roots: readonly GitHubItemId[];
}

/**
 * A task's pull requests, by id: the ones on its record (`Task.pulls`), in
 * their order. The one answer to which are its own. A task with no Issue has
 * none: its record takes none (`syncPulls`).
 */
export function pullKeysOf(task: Task): readonly GitHubItemId[] {
  return task.pulls.map(itemId);
}

/** A task's controlling Issue, by id; undefined: a task with no Issue. */
export function controllingIssue(
  task: Pick<Task, "issue">,
): GitHubItemId | undefined {
  return task.issue && itemId(task.issue);
}

/** The tree of a task's Issue (`Task.issue`) and pull requests (`pullKeysOf`). */
export function cardTreeOf(task: Task): CardTree {
  const key = controllingIssue(task);
  if (key === undefined) return { prs: [], cards: [], roots: [] };
  const prs = pullKeysOf(task);
  return { issue: key, prs, cards: [key, ...prs], roots: [key] };
}

/** Every card that is one of `tasks`': an Issue or a pull request of theirs. */
export function cardsOf(tasks: readonly Task[]): ReadonlySet<GitHubItemId> {
  return new Set(tasks.flatMap((one) => cardTreeOf(one).cards));
}

/** Whether `item` is one of what `task` is for: its Issue (set when it is made), or a pull request of it. */
export function isCardOf(task: Task, item: IssueReference): boolean {
  return cardTreeOf(task).cards.includes(itemId(item));
}

export type CardClass = "closed" | "workable";

/** A card's class, exactly one; undefined: not read. */
export function cardClassOf(
  item: NamedItem | undefined,
): CardClass | undefined {
  if (item?.state === undefined) return undefined;
  return isItemOpen(item.state) ? "workable" : "closed";
}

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
   * Its workflow state not decided — several states matching, or none
   * (「ステップ未確定」, docs/orchestrator.md "Reading and entering"):
   * never a hold, the task is not kept waiting for it. A state not read
   * (a fact missing) is `unknown`, as a card not read.
   */
  | { readonly kind: "undecided" }
  /**
   * Its workflow state is `work = "paused"`: waiting, nobody nudged. What
   * it waits for is the workflow's to say, so the hold is said by the
   * state's own name (`state`): 「担当が他の人」, 「レビュー中」.
   */
  | { readonly kind: "held"; readonly state: string };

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
  return { kind: "closed" };
}

/**
 * A task's standing from its workflow state: the state's `work` and `done`,
 * nothing else. What an Issue's facts mean (its assignees, its lane) is said
 * by the states' conditions, never here.
 */
export function cardsStateIn(reading: WorkflowReading): CardsState {
  // A fact not read is a card not read (its item, its pull request's
  // details): 未読, read through at once — never a verdict.
  if (reading.kind === "notRead") return { kind: "unknown" };
  // 「ステップ未確定」: shown as such, never a hold of another kind.
  if (reading.kind !== "matched") return { kind: "undecided" };
  const { done, work, name } = reading.state;
  if (done === "auto") return { kind: "closed" };
  if (work === "paused") return { kind: "held", state: name };
  return { kind: work === "active" ? "workable" : "blocked" };
}

/**
 * The tree's open pull requests (neither closed nor merged)
 * under its Issue closed, by each card's state as read (`stateOf`;
 * undefined: not read, never said).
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
