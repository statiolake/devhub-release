/**
 * Tasks: the orchestrator's pieces of work, as DevHub keeps them
 * (`docs/orchestrator.md`, "Tasks"). Their Agents are `taskAgents.ts` and
 * `taskPresence.ts`; the file that keeps them is `tasksFile.ts`, its reading
 * `tasksStorage/`, and the plan on it `tasksPlan.ts`.
 *
 * A task's state is derived (`taskStateOf`): nothing stores it.
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import { sameJson } from "./jsonValue.js";
import { isOneOf } from "./oneOf.js";
import {
  refuse,
  checkMarkdown,
  checkTitle,
  TITLE_LIMIT,
} from "./escalationChecks.js";
import { cutTo } from "./cutText.js";
import type { AgentId, EscalationId, TaskId } from "./ids.js";
import type {
  OtherEscalation,
  PersonWords,
  Escalation,
} from "./escalations.js";
import {
  taskMark,
  type EscalationNumber,
  type TaskNumber,
} from "./orchestrationNumbers.js";
import type { FailedAct } from "./failedAct.js";
import type { WorkflowPlacement } from "./projectWorkflow.js";
import {
  type GitHubItem,
  distinctItems,
  gitHubItemUrl,
  itemAlone,
  parseGitHubItemUrl,
  sameItem,
  ISSUE_URL_FORM,
  PULL_URL_FORM,
} from "./github.js";
import type { SuppressedEvent } from "./escalationKinds.js";
import {
  ESTIMATES,
  normalizeScope,
  type Deadline,
  type Estimate,
  ESTIMATE_SIZES,
  UNIT_WORDS,
} from "./plan.js";
import type { TaskAgent } from "./taskAgents.js";
import { workspaceAt } from "./location.js";
import type { MachineFolder } from "./machineId.js";

/** The command that makes a task for the Issue `url`. */
export const taskForIssue = (url: string): string =>
  `task new --title "<題>" --issue ${url}`;

export const TASK_ISSUE =
  "タスクの Issue は作るときに決めた 1 つだけで、あとから付けたり替えたりしない";

export interface Task {
  readonly id: TaskId;
  /** Shown as `#12` and said `%12`; never reused. */
  readonly number: TaskNumber;
  readonly title: string;
  /**
   * Every change a plan edit can race with, counted, and so not its agents or
   * its request: a plan edit names the one it read (`--rev`) and is refused if
   * it moved.
   */
  readonly rev: number;
  /** Its substance's changes alone, counted: what a question rests on. */
  readonly premiseRev: number;
  /** S, M or L; absent: M (`model/plan.ts`, weights). */
  readonly estimate?: Estimate;
  /** The paths or areas it changes, normalized (`normalizeScope`). */
  readonly scope?: readonly string[];
  /**
   * A custom timer's scratch work (`task new --ephemeral`): off the person's
   * board, never escalated, closed by the leader itself (`task done`).
   */
  readonly ephemeral?: true;
  /**
   * Made to hold one escalation that names no task, or cannot be shown on its
   * own (`docs/orchestrator.md`, "Tracking tasks").
   */
  readonly tracking?: true;
  readonly deadline?: Deadline;
  /**
   * Its controlling Issue; it and `pulls` are the task's cards
   * (`docs/orchestrator.md`, "One controlling Issue").
   */
  readonly issue?: GitHubItem;
  readonly pulls: readonly GitHubItem[];
  /** Oldest first: its member and the ones that were it before. */
  readonly agents: readonly TaskAgent[];
  /**
   * The `agentId` of one of `agents` (`docs/orchestrator.md`, "The
   * task's member"). Absent: none.
   */
  readonly memberId?: AgentId;
  /** Made from the person's request (the board's +): their words. */
  readonly request?: {
    readonly text: string;
    readonly at: number;
    /** Delivered to the orchestrator; absent while held (off, or none running). */
    readonly sentAt?: number;
  };
  readonly createdAt: number;
  readonly updatedAt: number;
  /**
   * The steps the person let it proceed to (`docs/orchestrator.md`,
   * "Workflows"), by step, each gone once the task has left its state
   * (`approvalsAfterReading`).
   */
  readonly approvals?: Readonly<Record<string, TaskApproval>>;
  /**
   * The state of its workflow it was last read in without breaching a guard
   * (`docs/orchestrator.md`, "Guarded moves").
   */
  readonly placed?: TaskPlacement;
  /**
   * The events the person muted on it (`docs/orchestrator.md`, "Muting an
   * event: `suppress_event`").
   */
  readonly suppressed?: readonly SuppressedEvent[];
  /** Condition descriptions whose gates have been met for this task. */
  readonly metWaits?: readonly string[];
  /**
   * Words for its member waiting to be sent (`docs/orchestrator.md`, "What is
   * on the task").
   */
  readonly instruction?: readonly TaskWords[];
  /**
   * The person's answers to its escalations, for the leader, oldest first
   * (`docs/orchestrator.md`, "What is on the task"). Absent: none waits.
   */
  readonly escalationAnswers?: readonly AnswerDelivery[];
  /**
   * What DevHub failed to do for it and does again (`failedAct.ts`): one
   * per act, gone once the act works or is its no more.
   */
  readonly failedActs?: readonly FailedAct[];
  /**
   * Its close or drop, decided (`docs/orchestrator.md`, "Completion"): the task
   * is ended from the moment it is written, and nothing else remembers the
   * decision. `leftovers` empty: its cleanup runs, or failed and is run again
   * at its time (`failedActs`). Not empty: the cleanup stopped at work left in
   * its worktrees (`cleanupHeld`).
   */
  readonly cleanupHold?: CleanupHold;
  /** Pinned by the person (`docs/orchestrator.md`, "Pinned tasks"). */
  readonly pinned?: true;
  /**
   * Its priority (`docs/orchestrator.md`, "Priority: the one order"). Every
   * open task has one; a done task drops it.
   */
  readonly priority?: number;
}

export interface TaskPlacement extends WorkflowPlacement {
  /** The workflow's Project, `OWNER/N`. */
  readonly project: string;
  readonly state: string;
  readonly at: number;
}

export interface TaskApproval {
  /** The `approval` the person answered 「すすめてよい」. */
  readonly escalationId: EscalationId;
  readonly at: number;
  /** The task was read in a state of the step since (`Task.approvals`). */
  readonly entered?: true;
}

/**
 * The approvals after a reading of the task's workflow: a step whose state the
 * task is in now is `entered`; one entered before and whose state it is no
 * longer in is consumed (gone). `steps`: the steps of the state the task is in
 * now (its `approval`), or empty; undefined: the reading did not decide.
 */
export function approvalsAfterReading(
  approvals: Task["approvals"],
  steps: readonly string[] | undefined,
): Task["approvals"] {
  if (approvals === undefined || steps === undefined) return approvals;
  const out: Record<string, TaskApproval> = {};
  for (const [step, one] of Object.entries(approvals)) {
    if (steps.includes(step)) out[step] = { ...one, entered: true };
    else if (one.entered !== true) out[step] = one;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/**
 * Who gave a task's member its words: the person (the task popover's composer),
 * the leader (`agent send`, its answers), or DevHub, its own notices (an
 * escalation withdrawn at the re-check, direct talk over, waiting stopped).
 */
const WORDS_FROM = ["person", "leader", "devhub"] as const;
export type WordsFrom = (typeof WORDS_FROM)[number];

export function isWordsFrom(value: unknown): value is WordsFrom {
  return isOneOf(WORDS_FROM, value);
}

export function hasPersonWords(words: readonly TaskWords[]): boolean {
  return words.some((one) => one.from === "person");
}

export interface TaskWords {
  readonly from: WordsFrom;
  readonly text: string;
  readonly at: number;
  /**
   * The person's pictures with the words: the paths of their copies in the
   * task's folder (`main/orchestrator/personPictures.ts`), sent as the
   * message's image blocks. Absent: none.
   */
  readonly pictures?: readonly string[];
}

/**
 * The person's answer to a task's escalation, owed to the leader: what they
 * said and what stood when they said it, kept as facts, which the leader turn's
 * event is made of when it is sent (`answeredEvent`).
 */
export interface AnswerDelivery {
  readonly escalationId: EscalationId;
  /** As it was when it was answered: it may be in the archive by now. */
  readonly number: EscalationNumber;
  readonly at: number;
  /** The escalation's title (a row's first line), as it was answered. */
  readonly title: string;
  /** Its contact agent (`escalation new --agent`): the answer is for it. */
  readonly contactId?: AgentId;
  readonly answers: readonly PersonWords[];
  /** "Yes": the recommendation taken — what to carry out. */
  readonly accepted?: { readonly recommendation: string };
  /** The button pressed on a CLI's permission prompt, given to the CLI already: what is left is the words and pictures beside it. */
  readonly passed?: string;
  readonly others?: readonly OtherEscalation[];
  /** Too many to list: the related ones follow in a message of their own. */
  readonly othersFollow?: true;
  /**
   * Whether a leader is to read it is being judged (`AnswerSifting`): no
   * leader turn takes it until that is said.
   */
  readonly sifting?: true;
}

/** How a task ends: closed, or dropped. */
const TASK_ENDS = ["完了", "外す"] as const;
export type TaskEnd = (typeof TASK_ENDS)[number];

export function isTaskEnd(value: unknown): value is TaskEnd {
  return isOneOf(TASK_ENDS, value);
}

/** A worktree a task's cleanup removes (`CleanupHold.worktrees`), on the machine its agents record (`TaskAgent.machine`). */
export interface TaskWorktree extends MachineFolder {
  /** The clone it is a worktree of, whose git removes it. */
  readonly mainWorktree: string;
  /**
   * How many commits no branch has the person, deleting the task with it, was
   * told go with it (`main/orchestrator/taskDeletion.ts`). More than that in it, and
   * it stays. Absent: they were told of none.
   */
  readonly looseTold?: number;
}

export interface CleanupHold {
  readonly what: TaskEnd;
  /** Why it was decided, in words (`マスターの「完了」`, `ワークフローが完了`). */
  readonly why: string;
  readonly note?: string;
  /**
   * What was left, one per worktree and per thing: what `task cleanup
   * --discard` would discard, and the commits no branch has, which it does not
   * (`TaskWorktree.looseTold`: those the person was told of are not left).
   * Empty: nothing held it (yet): the cleanup runs.
   */
  readonly leftovers: readonly Leftover[];
  /** When it was decided, or when the cleanup last stopped at its leftovers. */
  readonly at: number;
  /**
   * The person deleted only the task (`docs/orchestrator.md`, "Deleting a
   * task"): its worktrees are kept, never read for leftovers nor removed, by
   * this cleanup and by every one run again for the decision (a retry, the next
   * pass).
   */
  readonly keepWorktrees?: true;
  /**
   * The worktrees its cleanup removes, decided once (`docs/orchestrator.md`,
   * "Completion"). Absent: none found yet.
   */
  readonly worktrees?: readonly TaskWorktree[];
}

/**
 * The close or drop `decided`, as a task holds it. `was`: the hold it goes on
 * from, whose worktrees, and whether they are kept, are what they were; one
 * that replaces what was decided before is made without.
 */
export function cleanupHoldOf(
  decided: Omit<CleanupHold, "leftovers" | "keepWorktrees"> &
    Partial<Pick<CleanupHold, "leftovers">> & {
      readonly keepWorktrees?: boolean;
    },
  was?: CleanupHold,
): CleanupHold {
  const { what, why, at, note, leftovers = [] } = decided;
  const worktrees = decided.worktrees ?? was?.worktrees;
  const keep = decided.keepWorktrees ?? was?.keepWorktrees ?? false;
  return {
    what,
    why,
    ...(note === undefined ? {} : { note }),
    leftovers,
    at,
    ...(keep ? { keepWorktrees: true as const } : {}),
    ...(worktrees === undefined ? {} : { worktrees }),
  };
}

export interface Leftover {
  readonly root: string;
  /** What is left in it: a `git status` line, or commits in words. */
  readonly reason: string;
}

export function leftoverLine({ root, reason }: Leftover): string {
  return `${root}: ${reason}`;
}

export function leftoversText(leftovers: readonly Leftover[]): string {
  return leftovers.map(leftoverLine).join("; ");
}

/** `a` and what of `b` it lacks: one per folder on a machine. */
export function withWorktrees(
  a: readonly TaskWorktree[],
  b: readonly TaskWorktree[],
): readonly TaskWorktree[] {
  return [...a, ...b.filter((one) => workspaceAt(a, one) === undefined)];
}

/**
 * The cleanup held at work left in the task's worktrees, the leader's to settle
 * (`task cleanup`). Undefined: not decided, or decided and running.
 */
export function cleanupHeld(task: {
  readonly cleanupHold?: CleanupHold;
}): CleanupHold | undefined {
  const hold = task.cleanupHold;
  return hold !== undefined && hold.leftovers.length > 0 ? hold : undefined;
}

/**
 * Who asks for a start: the leader (the main one or a fork of it), an agent
 * under the Orchestrator's management, or the person (their window, their
 * terminal or an agent of their own).
 */
export type StartAsker = "leader" | "managed" | "person";

export const REQUEST_LIMIT = 20_000;

const SCOPES_MAX = 16;

/**
 * Escalations by their task, each list in the order given (oldest first):
 * made once by a pass that asks of every task (the book, the invariant's
 * reading, the board), so the pass is linear rather than every task times
 * every escalation. Made and dropped with the pass; never kept.
 */
export function escalationsByTask(
  escalations: readonly Escalation[],
): ReadonlyMap<TaskId, readonly Escalation[]> {
  const byTask = new Map<TaskId, Escalation[]>();
  for (const one of escalations) {
    const list = byTask.get(one.taskId);
    if (list === undefined) byTask.set(one.taskId, [one]);
    else list.push(one);
  }
  return byTask;
}

// --- checking ---------------------------------------------------------------

export function checkEstimate(text: string): Estimate {
  const upper = text.trim().toUpperCase();
  if (!isOneOf(ESTIMATES, upper))
    refuse(
      `--estimate には ${ESTIMATES.join("、")} を渡してください (${ESTIMATE_SIZES}。${UNIT_WORDS})。${JSON.stringify(text)} は使えません。`,
    );
  return upper;
}

export function checkScopes(scopes: readonly string[]): readonly string[] {
  const kept: string[] = [];
  for (const one of scopes.map(normalizeScope))
    if (!kept.includes(one)) kept.push(one);
  if (kept.length > SCOPES_MAX)
    refuse(`--scope はタスクに ${String(SCOPES_MAX)} 個までです。`);
  return kept;
}

export function bumped(task: Task, now: number): Task {
  return { ...task, rev: task.rev + 1, updatedAt: now };
}

function substantive(task: Task, now: number): Task {
  return { ...bumped(task, now), premiseRev: task.premiseRev + 1 };
}

// --- what can happen to one ---------------------------------------------------

export type NewTask = Pick<
  Task,
  "title" | "issue" | "estimate" | "scope" | "ephemeral" | "tracking"
> & {
  readonly request?: string;
};

export const PULLS_ARE_ITS_ISSUES =
  "タスクの pull request はその 1 つの Issue のもの";
export const PULLS_ARE_LINKED =
  "pull request は task link で付けます (GitHub がその Issue に関連付けたものは DevHub も付けます)";

export function checkIssueUrl(url: string): GitHubItem {
  const item = parseGitHubItemUrl(url);
  if (item === undefined)
    refuse(
      `${JSON.stringify(url)} は GitHub の Issue の URL ではありません。タスクの Issue は ${ISSUE_URL_FORM} です。タスクがリンクするのは、その Issue とその Issue の pull request だけです。`,
    );
  if (item.kind === "pull")
    refuse(
      `${url} は pull request で、Issue ではありません。タスクは Issue のために作り (task new --title "<題>" --issue <Issue の URL>)、${PULLS_ARE_LINKED}。Issue のない pull request なら、先に Issue を作り (gh issue create)、pull request でそれを閉じてください (Fixes #n)。`,
    );
  return item;
}

export function checkPullUrl(url: string): GitHubItem {
  const item = parseGitHubItemUrl(url);
  if (item === undefined || item.kind !== "pull")
    refuse(
      `${JSON.stringify(url)} は GitHub の pull request の URL ではありません。タスクの pull request は ${PULL_URL_FORM} です。`,
    );
  return item;
}

export function trackingTitle(title: string): string {
  const tail = " を追跡";
  return `${cutTo(title.trim(), TITLE_LIMIT - [...tail].length)}${tail}`;
}

/**
 * Whether a task is the person's to see: a timer's scratch task
 * (`Task.ephemeral`) is the leader's own, never on the board, nor told of,
 * nor what keeps a Workspace open.
 */
export function onBoard(task: Pick<Task, "ephemeral">): boolean {
  return task.ephemeral !== true;
}

const taskTitle = (title: string): string => checkTitle(title, "タスク");

export function createTask(
  id: TaskId,
  number: TaskNumber,
  request: NewTask,
  now: number,
): Task {
  const scope = checkScopes(request.scope ?? []);
  return {
    id,
    number,
    title: taskTitle(request.title),
    rev: 1,
    premiseRev: 1,
    ...(request.estimate === undefined ? {} : { estimate: request.estimate }),
    ...(scope.length === 0 ? {} : { scope }),
    ...(request.ephemeral === true ? { ephemeral: true as const } : {}),
    ...(request.tracking === true ? { tracking: true as const } : {}),
    ...(request.issue === undefined ? {} : { issue: itemAlone(request.issue) }),
    pulls: [],
    agents: [],
    createdAt: now,
    updatedAt: now,
    ...(request.request === undefined
      ? {}
      : {
          request: {
            text: checkMarkdown(request.request, "依頼").slice(
              0,
              REQUEST_LIMIT,
            ),
            at: now,
          },
        }),
  };
}

/** `task` over `scope`; an empty one is none. */
export function withScope<T extends { readonly scope?: readonly string[] }>(
  task: T,
  scope: readonly string[],
): T {
  const { scope: _old, ...rest } = task;
  return (scope.length === 0 ? rest : { ...rest, scope }) as T;
}

export type TaskEdit = Partial<Pick<Task, "title" | "estimate" | "scope">>;

export function editTask(task: Task, edit: TaskEdit, now: number): Task {
  let next: Task = task;
  let moved = false;
  let substance = false;
  if (edit.title !== undefined) {
    const title = taskTitle(edit.title);
    substance ||= title !== task.title;
    next = { ...next, title };
  }
  if (edit.estimate !== undefined) {
    moved ||= edit.estimate !== task.estimate;
    next = { ...next, estimate: edit.estimate };
  }
  if (edit.scope !== undefined) {
    const scope = checkScopes(edit.scope);
    substance ||= !sameJson(scope, task.scope ?? []);
    next = withScope(next, scope);
  }
  return substance
    ? substantive(next, now)
    : moved
      ? bumped(next, now)
      : { ...next, updatedAt: now };
}

export function setDeadline(
  task: Task,
  deadline: Deadline | undefined,
  now: number,
): Task {
  const { deadline: _old, ...rest } = task;
  return bumped(deadline === undefined ? rest : { ...rest, deadline }, now);
}

const hasPull = (task: Task, pull: GitHubItem): boolean =>
  task.pulls.some((one) => sameItem(one, pull));

/**
 * `task` with `pulls` as its pull requests; the same task when it has those
 * already.
 */
export function syncPulls(
  task: Task,
  pulls: readonly GitHubItem[],
  now: number,
): Task {
  if (task.issue === undefined && pulls.length > 0)
    refuse(
      `${taskMark(task.number)} には Issue がないので、pull request もありません。タスクの pull request はその Issue の作業のもので、Issue はタスクを作るときに渡します (${taskForIssue("<Issue の URL>")})。この pull request の Issue のタスクを作るか、先に Issue を作ってください (gh issue create)。`,
    );
  const next = distinctItems(pulls).map(itemAlone);
  const same =
    next.length === task.pulls.length &&
    next.every((one) => hasPull(task, one));
  return same ? task : substantive({ ...task, pulls: next }, now);
}

export function linkPull(task: Task, pull: GitHubItem, now: number): Task {
  if (hasPull(task, pull)) return task;
  return syncPulls(task, [...task.pulls, pull], now);
}

export function unlinkPull(task: Task, pull: GitHubItem, now: number): Task {
  if (!hasPull(task, pull))
    refuse(
      `${gitHubItemUrl(pull)} は ${taskMark(task.number)} の pull request ではありません。何も変えていません。`,
    );
  return syncPulls(
    task,
    task.pulls.filter((one) => !sameItem(one, pull)),
    now,
  );
}

/** The person's request of `task` the orchestrator has not been given yet; undefined: none waits. */
export function unsentRequest(task: Pick<Task, "request">): Task["request"] {
  return task.request?.sentAt === undefined ? task.request : undefined;
}

/** A task's cards: its Issue, then its pull requests; as the board has the task, too. */
export function cardItemsOf<I extends GitHubItem, P extends GitHubItem>(task: {
  readonly issue?: I;
  readonly pulls?: readonly P[];
}): readonly (I | P)[] {
  return [
    ...(task.issue === undefined ? [] : [task.issue]),
    ...(task.pulls ?? []),
  ];
}
