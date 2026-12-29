/**
 * Tasks: the orchestrator's pieces of work, as DevHub keeps them.
 *
 * A task is an internal ticket — no thread, no body — that says what the
 * work is (a title), what it is about (its controlling Issue, set when it
 * is made and never changed, and the pull requests GitHub relates to that
 * Issue; or nothing), which agents work on it (bound, with
 * the CLI sessions they ran, so `agent resume <task>` brings the same
 * agent back). The
 * orchestrator creates, edits and completes tasks freely (`devhub --tell
 * task …`); the person makes one with the board's +. DevHub's nudges and
 * events are about tasks (`main/orchestrator/`), and the person's
 * decisions are escalations on a task (`model/escalations.ts`). See
 * `docs/orchestrator.md`, "Tasks" and "The plan". Its Agents are
 * `taskAgents.ts` and `taskPresence.ts`; the file that keeps the tasks is
 * `tasksFile.ts`, its reading `tasksStorage/`, and the plan on it
 * `tasksPlan.ts`.
 *
 * **A task is a node of the plan** (`model/plan.ts`): it may come after
 * other tasks and gates (edges, kept in the file beside the tasks), carry
 * an estimate (S/M/L), a scope (the paths it changes) and a deadline of
 * its own. An integration (a merge conflict's fix) is an ordinary task
 * between the two it reconciles.
 *
 * **Its state is derived, never set** (`taskStateOf`, `taskState.ts`).
 * Nothing stores it.
 *
 * **`rev`** counts every change to it a plan edit can race with — its
 * title, its pull requests, estimate, scope, deadline, edges and completion
 * (not its agents or its request): a plan edit names the one it read
 * (`--rev`) and is refused if it moved.
 *
 * **`premiseRev`** counts only the changes to its substance — its title,
 * scope, its pull requests and completion: what shows that the task
 * itself moved (the nag's fingerprint). Plan bookkeeping — the deadline,
 * the estimate, edges, gates, the priority — never moves it.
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
import { type AgentId } from "./ids.js";
import type {
  OtherEscalation,
  PersonWords,
  Escalation,
} from "./escalations.js";
import {
  taskMark,
  type EscalationId,
  type TaskId,
} from "./orchestrationIds.js";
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

/** When a task gets its Issue. */
export const TASK_ISSUE =
  "タスクの Issue は作るときに決めた 1 つだけで、あとから付けたり替えたりしない";

export interface Task {
  /** A small number, shown as `#12` and said `%12`; never reused. */
  readonly id: TaskId;
  readonly title: string;
  /** Every change a plan edit can race with, counted (see the module). */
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
   * Made to hold one escalation that names no task, or cannot be shown on
   * its own (docs/orchestrator.md, "Tracking tasks"): not the person's
   * work item. Like an ephemeral task it follows the default workflow
   * without the approval step; it closes at once when its escalation
   * closes, or on `task done`.
   */
  readonly tracking?: true;
  /** Its own deadline, with the denominators frozen when it was set. */
  readonly deadline?: Deadline;
  /**
   * Its controlling Issue (`docs/orchestrator.md`, "One controlling
   * Issue"): set when it is made (`task new --issue`, `issue assign`,
   * adoption, a GitHub blocker's task) and never changed. Absent: a task
   * with no Issue, which has no cards and reads nothing from GitHub.
   */
  readonly issue?: GitHubItem;
  /**
   * Its pull requests: the task's own record, and the one fact for
   * "this pull request is this task's". Attached by `task link T <pr>`, or
   * by DevHub for one GitHub relates to the Issue (a closing reference, a
   * Development connection: `#syncPulls`); taken off by `task unlink`.
   */
  readonly pulls: readonly GitHubItem[];
  /** Oldest first: its member and the ones that were it before. */
  readonly agents: readonly TaskAgent[];
  /**
   * Its member (担当, `docs/orchestrator.md`, "The task's
   * member"): the `agentId` of one of `agents`, the one fact for "this
   * task's member". Its card and GitHub events, the master's words, the
   * leader's `agent send %T` and an extension's message to the task's agent
   * go to it. Set by the bind (`bindAgent`) and by the resume of one of
   * `agents` (`succeedAgent`: it takes the entry's place). Absent: none —
   * the leader is told to start one or have an earlier one go on
   * (`start_member`), and what is for the member waits.
   */
  readonly member?: AgentId;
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
   * The steps the person let it proceed to (docs/orchestrator.md,
   * "Workflows": `approval = "<step>"`), by step: recorded on 「すすめてよい」
   * on an `approval`. It lets the task enter a state of
   * the step; once entered (`entered`) it holds while the task stays in a
   * state of the step, and leaving consumes it.
   */
  readonly approvals?: Readonly<Record<string, TaskApproval>>;
  /**
   * The state of its workflow it was last read in without breaching a
   * guard (docs/orchestrator.md, "Guarded moves"), with its Project
   * placement then: what a move on GitHub that a guard forbids is judged
   * against, and where its member is told to move the card back to. Kept
   * across a restart; dropped when the task is done.
   */
  readonly placed?: TaskPlacement;
  /**
   * The events the person muted on it (docs/orchestrator.md, "Muting an
   * event: `suppress_event`"): 「通知を止めてよい」 on a `suppress_event`, by
   * event and subject (a `ci_failing` by its pull request). Kept across a
   * restart; dropped when the subject is read closed or merged, and with
   * the task.
   */
  readonly suppressed?: readonly SuppressedEvent[];
  /** Condition descriptions whose gates have been met for this task. */
  readonly metWaits?: readonly string[];
  /**
   * Words for its member waiting to be sent (`docs/orchestrator.md`, "What
   * is on the task"): the person's (the task popover's composer) and the
   * leader's (`agent send` to the member). The loop sends them into the
   * member's conversation even while it works, and they are cleared when
   * the member's CLI took them — never on a hand-off that might drop them.
   * With no member the person's go to the leader, and are cleared when its
   * turn on them is over.
   */
  readonly instruction?: readonly TaskWords[];
  /**
   * The person's answers to its escalations and board rows, for the
   * leader, oldest first: the loop gives the first to a leader turn about
   * the task and drops it when that turn took it, then the next — none is
   * ever overwritten by a later one. Each escalation closed with its
   * answer. Absent: none waits.
   */
  readonly escalationAnswers?: readonly AnswerDelivery[];
  /**
   * What DevHub failed to do for it and does again (`failedAct.ts`): one
   * per act, gone once the act works or is its no more.
   */
  readonly failedActs?: readonly FailedAct[];
  /**
   * Its close or drop, decided (docs/orchestrator.md, "Completion"): the
   * task is ended from the moment it is written — by the master's 「完了」,
   * its workflow's `done = "auto"` state, a drop — and every pass closes
   * an ended task (level), whatever stopped its cleanup before (a restart,
   * a step that failed and was tried again): nothing else remembers the
   * decision. `leftovers` empty: its cleanup runs, or failed and is run
   * again at its time (`failedActs`). Not empty: the cleanup stopped at work left in one
   * of its worktrees (the cleanup's hold): uncommitted or untracked
   * files, or commits not pushed; the task is 待機 (後片付け待ち) and the
   * leader is given `cleanup_leftovers` until it settles it: `task cleanup
   * T --discard`, or the work committed and pushed and `task cleanup T`
   * (`cleanupHeld`); nobody settling it, the master gets DevHub's report
   * for the hold, standing while it reads. Level: its worktrees are
   * read again, and once nothing is left there it holds nothing and the
   * task closes as decided. Kept across a restart; it goes with the task,
   * once the cleanup has run.
   */
  readonly cleanupHold?: CleanupHold;
  /**
   * Pinned by the person (`docs/orchestrator.md`, "Pinned tasks"): its
   * deliveries and its start go as in full whatever the mode — past off's
   * hold, saving's interval and every cap — and still count toward the
   * caps. `task done` drops it.
   */
  readonly pinned?: true;
  /**
   * Its priority (`model/priority.ts`): a real number, unique among the
   * open tasks, higher first — the run queue, the checks and every list
   * read the tasks by it. Every open task has one; a done task drops it.
   */
  readonly priority?: number;
}

/** Where a task was last read legitimately (`Task.placed`). */
export interface TaskPlacement extends WorkflowPlacement {
  /** The workflow's Project, `OWNER/N`. */
  readonly project: string;
  /** The state's name. */
  readonly state: string;
  readonly at: number;
}

/** One proceeded step (`Task.approvals`). */
export interface TaskApproval {
  /** The `approval` the person answered 「すすめてよい」. */
  readonly escalation: EscalationId;
  readonly at: number;
  /**
   * The task was read in a state of the step since: the approval is in
   * use, and leaving every state of the step consumes it.
   */
  readonly entered?: true;
}

/**
 * The approvals after a reading of `task`'s workflow (docs/orchestrator.md,
 * "Workflows"): a step whose state the task is in now is `entered`; one
 * entered before and whose state it is no longer in is consumed (gone).
 * `steps`: the steps of the state the task is in now (its `approval`), or
 * empty; undefined: the reading did not decide, nothing changes.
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

/** Who gave a task's member its words: DevHub's are its own notices. */
const WORDS_FROM = ["person", "leader", "devhub"] as const;
export type WordsFrom = (typeof WORDS_FROM)[number];

export function isWordsFrom(value: unknown): value is WordsFrom {
  return isOneOf(WORDS_FROM, value);
}

/** Whether any of `words` are the person's own. */
export function hasPersonWords(words: readonly TaskWords[]): boolean {
  return words.some((one) => one.from === "person");
}

/** Words for a task's member (`Task.instruction`). */
export interface TaskWords {
  /**
   * The person's (the task popover's composer), the leader's (`agent send`, its answers), or
   * DevHub's own notice (an escalation withdrawn at the re-check, direct talk
   * over, waiting stopped).
   */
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
 * The person's answer to a task's escalation, owed to the leader
 * (`Task.escalationAnswers`): what they said and what stood when they
 * said it, kept as facts. The leader turn's event (`person.answered`) is
 * made of it when it is sent (`answeredEvent`), with the task's title and
 * agents as they are then.
 */
export interface AnswerDelivery {
  /** The escalation's number, or the board row's (`!N`). */
  readonly escalation: EscalationId;
  readonly at: number;
  /** The escalation's title (a row's first line), as it was answered. */
  readonly title: string;
  /** Its contact agent (`escalation new --agent`): the answer is for it. */
  readonly contact?: AgentId;
  /** What they said: their words, the option they pressed, their pictures. */
  readonly answers: readonly PersonWords[];
  /** "Yes": the recommendation taken — what to carry out. */
  readonly accepted?: { readonly recommendation: string };
  /** The button pressed on a CLI's permission prompt, given to the CLI already: what is left is the words and pictures beside it. */
  readonly passed?: string;
  /** The other open escalations the answer may settle. */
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

/**
 * A close or drop decided (`Task.cleanupHold`), and what its cleanup
 * stopped at, if anything.
 */
export interface CleanupHold {
  /** What it was for: the close (完了), or the drop (外す). */
  readonly what: TaskEnd;
  /** Why it was decided, in words (`マスターの「完了」`, `ワークフローが完了`). */
  readonly why: string;
  /** The note the close was decided with. */
  readonly note?: string;
  /**
   * What was left, one per worktree and per thing: `git status` lines,
   * commits not pushed. What `task cleanup --discard` would discard, and
   * the commits no branch has, which it does not (`TaskWorktree.looseTold`:
   * those the person was told of are not left).
   * Empty: nothing held it (yet): the cleanup runs.
   */
  readonly leftovers: readonly Leftover[];
  /** When it was decided, or when the cleanup last stopped at its leftovers. */
  readonly at: number;
  /**
   * The person deleted only the task (「タスクを削除」,
   * `main/orchestrator/taskDeletion.ts`): its agents are stopped and its
   * worktrees kept, never read for leftovers nor removed — by this
   * cleanup and by every one run again for the decision (a retry, the
   * next pass).
   */
  readonly keepWorktrees?: true;
  /**
   * The worktrees its cleanup removes, written before anything is stopped.
   * They are found by the task's agents and their Workspaces, which the
   * cleanup itself ends: one that failed half way is run again for these,
   * never for what is still open. Absent: none found yet.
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

/** One thing left in a task's worktree. */
export interface Leftover {
  /** The worktree's folder. */
  readonly root: string;
  /** What is left in it: a `git status` line, or commits in words. */
  readonly reason: string;
}

/** A leftover as a line of a log or of words. */
export function leftoverLine({ root, reason }: Leftover): string {
  return `${root}: ${reason}`;
}

/** Leftovers in one line of words. */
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
 * Task `task`'s cleanup held at work left in its worktrees (the leader's
 * to settle: `task cleanup`); undefined: none — not decided, or decided and
 * running (`Task.cleanupHold`).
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

/** Each once, normalized, at most `SCOPES_MAX`. */
export function checkScopes(scopes: readonly string[]): readonly string[] {
  const kept: string[] = [];
  for (const one of scopes.map(normalizeScope))
    if (!kept.includes(one)) kept.push(one);
  if (kept.length > SCOPES_MAX)
    refuse(`--scope はタスクに ${String(SCOPES_MAX)} 個までです。`);
  return kept;
}

/** What a decision rests on moved: counted (`rev`). */
export function bumped(task: Task, now: number): Task {
  return { ...task, rev: task.rev + 1, updatedAt: now };
}

/** Its substance moved: a plan edit and the nag's fingerprint both count it. */
function substantive(task: Task, now: number): Task {
  return { ...bumped(task, now), premiseRev: task.premiseRev + 1 };
}

// --- what can happen to one ---------------------------------------------------

export type NewTask = Pick<
  Task,
  "title" | "issue" | "estimate" | "scope" | "ephemeral" | "tracking"
> & {
  /** What the person asked, as they wrote it. */
  readonly request?: string;
};

/** How a task comes to its pull requests. */
export const PULLS_ARE_LINKED =
  "pull request は task link で付けます (GitHub がその Issue に関連付けたものは DevHub も付けます)";

/**
 * The Issue `url` is the page of (`https://github.com/o/r/issues/n`);
 * anything else is refused, naming what it is.
 */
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

/** The pull request `url` is a page of; anything else refused. */
export function checkPullUrl(url: string): GitHubItem {
  const item = parseGitHubItemUrl(url);
  if (item === undefined || item.kind !== "pull")
    refuse(
      `${JSON.stringify(url)} は GitHub の pull request の URL ではありません。タスクの pull request は ${PULL_URL_FORM} です。`,
    );
  return item;
}

/**
 * The title of the tracking task made for escalation `title`
 * (`Task.tracking`): 「… を追跡」, at most a title long.
 */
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

/** `title` as a task's, checked as an escalation's and a trouble's are. */
const taskTitle = (title: string): string => checkTitle(title, "タスク");

export function createTask(id: TaskId, request: NewTask, now: number): Task {
  const scope = checkScopes(request.scope ?? []);
  return {
    id,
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
  if (
    edit.title === undefined &&
    edit.estimate === undefined &&
    edit.scope === undefined
  )
    refuse(
      "task edit には --title、--estimate、--scope のどれかを付けてください (期限は task deadline、辺は task after / task before)。",
    );
  let next: Task = task;
  let moved = false;
  // The title and the scope are its substance; the estimate is the plan's.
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

/** Its own deadline set (with its frozen denominators), or taken away. */
export function setDeadline(
  task: Task,
  deadline: Deadline | undefined,
  now: number,
): Task {
  const { deadline: _old, ...rest } = task;
  return bumped(deadline === undefined ? rest : { ...rest, deadline }, now);
}

/**
 * Its pull requests, as DevHub read them related to its Issue (`pulls`):
 * attached and detached to match. Its substance when they moved;
 * the same task when they did not. A task with no Issue has none.
 */
export function syncPulls(
  task: Task,
  pulls: readonly GitHubItem[],
  now: number,
): Task {
  if (task.issue === undefined && pulls.length > 0)
    refuse(
      `${taskMark(task.id)} には Issue がありません。タスクの pull request はその Issue のものです。`,
    );
  const next = distinctItems(pulls).map(itemAlone);
  const same =
    next.length === task.pulls.length &&
    next.every((one) => task.pulls.some((each) => sameItem(each, one)));
  return same ? task : substantive({ ...task, pulls: next }, now);
}

/**
 * `task link T <pr>`: a pull request of T's work, attached to its record.
 * The record is the fact: nothing asks whether GitHub relates the pull
 * request to the Issue (GitHub has no API to make that relation).
 */
export function linkPull(task: Task, pull: GitHubItem, now: number): Task {
  if (task.issue === undefined)
    refuse(
      `${taskMark(task.id)} には Issue がないので、pull request もありません。タスクの pull request はその Issue の作業のもので、Issue はタスクを作るときに渡します (task new --title "<題>" --issue <Issue の URL>)。この pull request の Issue のタスクを作るか、先に Issue を作ってください (gh issue create)。`,
    );
  if (task.pulls.some((one) => sameItem(one, pull))) return task;
  return syncPulls(task, [...task.pulls, pull], now);
}

/** `task unlink T <pr>`: a pull request taken off T's record; refused for one not on it. */
export function unlinkPull(task: Task, pull: GitHubItem, now: number): Task {
  if (!task.pulls.some((one) => sameItem(one, pull)))
    refuse(
      `${gitHubItemUrl(pull)} は ${taskMark(task.id)} の pull request ではありません。何も変えていません。`,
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
