/**
 * Tasks: the orchestrator's pieces of work, as DevHub keeps them.
 *
 * A task is an internal ticket — no thread, no body — that says what the
 * work is (a title), what it is about (0..n links: Issues and pull
 * requests by URL, or anything else), which agents work on it (bound, with
 * the CLI sessions they ran, so `agent resume <task>` brings the same
 * agent back), and whether it is done. The
 * orchestrator creates, edits and completes tasks freely (`devhub --tell
 * task …`); the person makes one with the board's +. DevHub's nudges and
 * events are about tasks (`main/orchestrator/`), and the person's
 * decisions are escalations on a task (`model/escalations.ts`). See
 * `docs/orchestrator.md`, "Tasks" and "The plan".
 *
 * **A task is a node of the plan** (`model/plan.ts`): it may come after
 * other tasks and gates (edges, kept in the file beside the tasks), carry
 * an estimate (S/M/L), a scope (the paths it changes) and a deadline of
 * its own. An integration (a merge conflict's fix) is an ordinary task
 * between the two it reconciles.
 *
 * **Its status is derived, never set:** `done` once completed; `answer`
 * (回答待ち) while an escalation on it is open; `waiting` (待機) while a
 * predecessor in the plan is not satisfied; else `in_progress` (処理中:
 * runnable). Nothing stores it.
 *
 * **`rev`** counts every change to it a plan edit can race with — its
 * title, links, estimate, scope, deadline, edges and completion (not its
 * its agents or its request): a plan edit names the one it read
 * (`--rev`) and is refused if it moved.
 *
 * **`premiseRev`** counts only the changes to its substance — its title,
 * scope, links and completion: an escalation's premise records it, and a
 * question is withdrawn (a "yes" not carried out) on a task whose
 * substance moved since (`model/escalationRules.ts`). Plan bookkeeping —
 * the deadline, the estimate, edges, gates, the priority — never
 * moves it: a question about what the task is does not change when its
 * schedule does.
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import type { IssuePair } from "./issueDependencies.js";
import {
  cardKey,
  isPullKey,
  NO_RELATIONS,
  type CardRelation,
  type ManualRelations,
} from "./cardTree.js";
import {
  EscalationError,
  checkLink,
  checkLinks,
  checkMarkdown,
  checkNote,
  checkTitle,
  escalationFrom,
  latestAgentOf,
  finiteTime,
  isOpen,
  isRecord,
  labelsFrom,
  strings,
  type Escalation,
} from "./escalations.js";
import { conditionShort } from "./gateConditions.js";
import { withPriorities } from "./priority.js";
import {
  ESTIMATES,
  Plan,
  checkEdge,
  isTaskRef,
  refId,
  refWords,
  edgesFrom,
  gateFrom,
  gateRef,
  normalizeScope,
  type Deadline,
  type Estimate,
  type Gate,
  type PlanEdge,
  type Ownership,
} from "./plan.js";

/** What the board and the CLI say a task is. */
export type TaskStatus = "answer" | "in_progress" | "waiting" | "done";

export const TASK_STATUSES: readonly TaskStatus[] = [
  "answer",
  "in_progress",
  "waiting",
  "done",
];

/** The board's word for each. */
export const TASK_STATUS_WORDS: Readonly<Record<TaskStatus, string>> = {
  answer: "回答待ち",
  in_progress: "処理中",
  waiting: "待機",
  done: "完了",
};
/**
 * An agent bound to the task, and what it takes to bring it back: kept
 * after it stops and across restarts. The same conversation is the same
 * agent: one that goes on with a recorded session takes its entry's place.
 */
export interface TaskAgent {
  readonly agentId: string;
  readonly name: string;
  /** The name was given by a person or the orchestrator (`--name`). */
  readonly named?: boolean;
  readonly profileId?: string;
  /** The CLI: only Claude's and Codex's sessions are resumed. */
  readonly kind?: string;
  /** The model it ran on over its profile's own (`agentModel.ts`). */
  readonly model?: string;
  readonly presentation?: "gui" | "tui";
  /** `local`, or `ssh:<host>`. */
  readonly machine?: string;
  /** The Workspace's folder it ran in. */
  readonly folder?: string;
  readonly branch?: string;
  /** The CLI sessions it ran, oldest first: the last is the one to resume. */
  readonly sessions: readonly string[];
  readonly boundAt: number;
  readonly seenAt?: number;
  /** Gone from the window (stopped, closed, its CLI ended) since. */
  readonly stoppedAt?: number;
  /**
   * When it last started or ended a turn of work (not upkeep): what
   * `pickTaskAgent` reads as who did the work most recently.
   */
  readonly workedAt?: number;
}

/**
 * A gate deleted (`withoutEmptyGates`, `withGateMet`): the file's own
 * record, so a later reference to its id is told what became of it.
 */
export interface EmptiedGate {
  readonly gate: number;
  readonly words: string;
  readonly at: number;
  /** Met, and what met it (`issue-closed acme/web#1`); absent: emptied. */
  readonly how?: string;
}

/** How many deleted gates the file keeps on record. */
export const EMPTIED_GATES_MAX = 30;

export interface Task {
  /** A small number, shown as `#12` and said `%12`; never reused. */
  readonly id: number;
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
  /** Its own deadline, with the denominators frozen when it was set. */
  readonly deadline?: Deadline;
  /** Issues, pull requests, anything: `https://` or `devhub:` links. */
  readonly links: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
  /**
   * Its cards' relations set by hand (`task link --under` / `--not-under`):
   * they win over what GitHub says (`model/cardTree.ts`).
   */
  readonly relations?: ManualRelations;
  /** Oldest first; the last is the one `agent resume <task>` brings back. */
  readonly agents: readonly TaskAgent[];
  /** Made from the person's request (the board's +): their words. */
  readonly request?: {
    readonly text: string;
    readonly at: number;
    /** Delivered to the orchestrator; absent while held (off, or none running). */
    readonly sentAt?: number;
  };
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly done?: { readonly at: number; readonly note?: string };
  /**
   * Its latest completion report the master answered
   * (`escalation new --review`): whether they accepted it (完了). What
   * `task done` reads; the escalation itself leaves the store as it closes.
   */
  readonly lastReview?: {
    readonly escalation: number;
    readonly accepted: boolean;
    readonly approvedByButton?: true;
    readonly premiseRev?: number;
    readonly heads?: readonly string[];
  };
  /** Condition descriptions whose gates have been met for this task. */
  readonly metWaits?: readonly string[];
  /**
   * A start the orchestrator asked for while every running slot was taken
   * (`agent new --task`, `issue assign --task`, `agent resume task=`):
   * DevHub carries it out itself when a slot frees and it is the task's
   * turn (`OrchestratorService`, the run queue). One per task; a new one
   * replaces it, `task unqueue` and `task done` drop it.
   */
  readonly queuedStart?: QueuedStart;
  /**
   * The last unresolved task condition DevHub reminded its member of, and
   * the member's last turn then (`workedAt`): the next reminder waits for a
   * turn of the member in between — one wake outstanding at a time. Absent
   * `workedAt`: DevHub's own rule escalation for a failed start.
   */
  readonly lastNeedsHandling?: {
    readonly fingerprint: string;
    readonly workedAt?: number;
  };
  /**
   * The start held for it failed when it was carried out (`QueuedStart`):
   * the reason, kept until the task's next start is held, an agent is
   * bound to it or it is done. It is the cause of the task's
   * `task.needs_handling` (`start_failed`), told to the handler with the
   * reason; it is no bug of DevHub's.
   */
  readonly startFailure?: StartFailure;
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

/** A held start that failed to launch, and why. */
export interface StartFailure {
  readonly at: number;
  readonly verb: QueuedStart["verb"];
  readonly reason: string;
}

/** A start held for a slot: the command as asked, whole. */
export interface QueuedStart {
  readonly at: number;
  readonly verb: "agent-new" | "issue-assign" | "agent-resume" | "agent-send";
  /** The `devhub --tell` command, parsed, every flag in it. */
  readonly command: Readonly<Record<string, unknown>>;
  /** A reminder submitted by DevHub for a specific task revision. */
  readonly needsHandling?: {
    readonly fingerprint: string;
    readonly revision: number;
    readonly workedAt: number;
  };
  /**
   * What the command settled when it was typed — the folder of an Issue's
   * branch, the Workspace of a new agent — so that only the agent's start
   * waits for a slot (`TellService`).
   */
  readonly prepared?: Readonly<Record<string, unknown>>;
  /** Who asked (`TellCaller`): the command runs as theirs. */
  readonly caller?: Readonly<Record<string, unknown>>;
  /** For the board: its profile, and the start of its prompt. */
  readonly profile?: string;
  readonly prompt?: string;
}

const QUEUED_VERBS = [
  "agent-new",
  "issue-assign",
  "agent-resume",
  "agent-send",
] as const;

function lastNeedsHandlingFrom(
  value: unknown,
): Pick<Task, "lastNeedsHandling"> {
  if (!isRecord(value)) return {};
  const { fingerprint, workedAt } = value;
  if (typeof fingerprint !== "string") return {};
  return {
    lastNeedsHandling: {
      fingerprint,
      ...(typeof workedAt === "number" ? { workedAt } : {}),
    },
  };
}

/** A start failure read back; undefined when it does not read. */
function startFailureFrom(value: unknown): { startFailure?: StartFailure } {
  if (!isRecord(value)) return {};
  const verb = value["verb"];
  const at = value["at"];
  const reason = value["reason"];
  if (
    !(QUEUED_VERBS as readonly unknown[]).includes(verb) ||
    typeof at !== "number" ||
    typeof reason !== "string"
  )
    return {};
  return {
    startFailure: { at, verb: verb as QueuedStart["verb"], reason },
  };
}

/** A queued start read back; undefined when it does not read. */
function queuedStartFrom(value: unknown): { queuedStart?: QueuedStart } {
  if (!isRecord(value)) return {};
  const verb = value["verb"];
  const command = value["command"];
  const at = value["at"];
  if (
    !(QUEUED_VERBS as readonly unknown[]).includes(verb) ||
    !isRecord(command) ||
    command["verb"] !== verb ||
    typeof at !== "number"
  )
    return {};
  const handling = value["needsHandling"];
  let needsHandling: QueuedStart["needsHandling"];
  if (handling !== undefined) {
    if (!isRecord(handling) || verb !== "agent-send") return {};
    const { fingerprint, revision, workedAt } = handling;
    if (
      typeof fingerprint !== "string" ||
      typeof revision !== "number" ||
      typeof workedAt !== "number"
    )
      return {};
    needsHandling = { fingerprint, revision, workedAt };
  }

  return {
    queuedStart: {
      at,
      ...(needsHandling === undefined ? {} : { needsHandling }),
      verb: verb as QueuedStart["verb"],
      command,
      ...(isRecord(value["prepared"]) ? { prepared: value["prepared"] } : {}),
      ...(isRecord(value["caller"]) ? { caller: value["caller"] } : {}),
      ...(typeof value["profile"] === "string"
        ? { profile: value["profile"] }
        : {}),
      ...(typeof value["prompt"] === "string"
        ? { prompt: value["prompt"] }
        : {}),
    },
  };
}

/**
 * The deadline a task gets when it is made with no place in the plan (no
 * deadline of its own nor a task after it that has one): the person's
 * request from the board's +, a task `issue assign` makes for an item. No
 * task is ever unplaced; the orchestrator moves this one to the real time
 * (`task deadline`) once it knows it.
 */
export const DEFAULT_DEADLINE_MS = 7 * 24 * 3_600_000;

export const REQUEST_LIMIT = 20_000;
export const TASK_AGENTS_MAX = 8;
export const TASK_SESSIONS_MAX = 10;
export const SCOPES_MAX = 16;

function refuse(message: string): never {
  throw new EscalationError(message);
}

/**
 * The status the board files it under (see the module's doc): `waiting`
 * is the plan's (`Plan.taskState`), handed in.
 */
/**
 * Escalations by their task, each list in the order given (oldest first):
 * made once by a pass that asks of every task (the book, the invariant's
 * reading, the board), so the pass is linear rather than every task times
 * every escalation. Made and dropped with the pass; never kept.
 */
export function escalationsByTask(
  escalations: readonly Escalation[],
): ReadonlyMap<number, readonly Escalation[]> {
  const byTask = new Map<number, Escalation[]>();
  for (const one of escalations) {
    const list = byTask.get(one.taskId);
    if (list === undefined) byTask.set(one.taskId, [one]);
    else list.push(one);
  }
  return byTask;
}

export function taskStatus(
  task: Task,
  escalations: readonly Escalation[],
  waiting: boolean,
): TaskStatus {
  if (task.done !== undefined) return "done";
  if (escalations.some((one) => one.taskId === task.id && isOpen(one)))
    return "answer";
  return waiting ? "waiting" : "in_progress";
}

// --- checking ---------------------------------------------------------------

export function checkEstimate(text: string): Estimate {
  const upper = text.trim().toUpperCase();
  if (!(ESTIMATES as readonly string[]).includes(upper))
    refuse(
      `--estimate is S, M or L (half a unit, one, two: a unit is about two hours of an agent's work), not ${JSON.stringify(text)}.`,
    );
  return upper as Estimate;
}

/** Each once, normalized, at most `SCOPES_MAX`. */
export function checkScopes(scopes: readonly string[]): readonly string[] {
  const kept: string[] = [];
  for (const one of scopes.map(normalizeScope))
    if (!kept.includes(one)) kept.push(one);
  if (kept.length > SCOPES_MAX)
    refuse(`a task takes at most ${String(SCOPES_MAX)} --scope.`);
  return kept;
}

function openOnly(task: Task): void {
  if (task.done !== undefined)
    refuse(`%${String(task.id)} is done: make a new task for new work.`);
}

/** What a decision rests on moved: counted (`rev`). */
export function bumped(task: Task, now: number): Task {
  return { ...task, rev: task.rev + 1, updatedAt: now };
}

/** Its substance moved: a plan edit and a question's premise both count it. */
export function substantive(task: Task, now: number): Task {
  return { ...bumped(task, now), premiseRev: task.premiseRev + 1 };
}

// --- what can happen to one ---------------------------------------------------

export interface NewTask {
  readonly title: string;
  readonly links?: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
  readonly request?: string;
  readonly estimate?: Estimate;
  readonly scope?: readonly string[];
  readonly ephemeral?: true;
}

/**
 * A task links one GitHub Issue at most (its pull requests under it, as
 * many as there are): the work of two Issues is two tasks, ordered in the
 * plan. Refused with what to do instead; `id` names the task when it is
 * there already.
 */
export function checkOneIssue(links: readonly string[], id?: number): void {
  const issues = [
    ...new Set(
      links.flatMap((one) => {
        const key = cardKey(one);
        return key === undefined || isPullKey(key) ? [] : [key];
      }),
    ),
  ];
  if (issues.length < 2) return;
  const [first, ...more] = issues;
  const said =
    id === undefined
      ? `a task links one Issue, and this one would link ${first!} and also ${more.join(", ")}`
      : `%${String(id)} already links the Issue ${first!}, and a task links one Issue: ${more.join(", ")} would be a second`;
  refuse(
    `${said}. Its pull requests go under that Issue, as many as there are. Split the work: one task per Issue (task new --title … --link <Issue>), ordered with task deps set / task after when one waits on the other.`,
  );
}

/**
 * A pull request is linked to a task that has its controlling Issue
 * (`checkOneIssue`'s one Issue): a task with no Issue is not tracked (no
 * workflow, lane or review rules), so work to be tracked or reviewed names
 * its Issue first. `id`: the task, when it exists.
 */
export function checkControllingIssue(
  links: readonly string[],
  id?: number,
): void {
  const keys = links.flatMap((one) => cardKey(one) ?? []);
  if (!keys.some(isPullKey) || keys.some((one) => !isPullKey(one))) return;
  refuse(
    id === undefined
      ? "a pull request is tracked under its controlling Issue: link the Issue too (task new --link <Issue> --link <pull request>), or make the task with the Issue first."
      : `%${String(id)} has no controlling Issue, and a pull request is tracked under one: link the Issue first (task link ${String(id)} <Issue>). A task with no Issue is not tracked (no workflow, lane or review rules).`,
  );
}

export function createTask(id: number, request: NewTask, now: number): Task {
  const scope = checkScopes(request.scope ?? []);
  checkOneIssue(request.links ?? []);
  checkControllingIssue(request.links ?? []);
  return {
    id,
    title: checkTitle(request.title, "a task"),
    rev: 1,
    premiseRev: 1,
    ...(request.estimate === undefined ? {} : { estimate: request.estimate }),
    ...(scope.length === 0 ? {} : { scope }),
    ...(request.ephemeral === true ? { ephemeral: true as const } : {}),
    ...checkLinks(request.links ?? [], request.linkLabels),
    agents: [],
    createdAt: now,
    updatedAt: now,
    ...(request.request === undefined
      ? {}
      : {
          request: {
            text: checkMarkdown(request.request, "the request").slice(
              0,
              REQUEST_LIMIT,
            ),
            at: now,
          },
        }),
  };
}

export interface TaskEdit {
  readonly title?: string;
  readonly estimate?: Estimate;
  /** Replaces the scope; `[]` clears it. */
  readonly scope?: readonly string[];
}

export function editTask(task: Task, edit: TaskEdit, now: number): Task {
  if (
    edit.title === undefined &&
    edit.estimate === undefined &&
    edit.scope === undefined
  )
    refuse(
      "task edit gives --title, --estimate or --scope (a deadline is task deadline; edges are task after / task before).",
    );
  let next: Task = task;
  let moved = false;
  // The title and the scope are its substance; the estimate is the plan's.
  let substance = false;
  if (edit.title !== undefined) {
    const title = checkTitle(edit.title, "a task");
    substance ||= title !== task.title;
    next = { ...next, title };
  }
  if (edit.estimate !== undefined) {
    moved ||= edit.estimate !== task.estimate;
    next = { ...next, estimate: edit.estimate };
  }
  if (edit.scope !== undefined) {
    const scope = checkScopes(edit.scope);
    substance ||= JSON.stringify(scope) !== JSON.stringify(task.scope ?? []);
    const { scope: _scope, ...rest } = next;
    next = scope.length === 0 ? rest : { ...rest, scope };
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
  openOnly(task);
  const { deadline: _old, ...rest } = task;
  return bumped(deadline === undefined ? rest : { ...rest, deadline }, now);
}

/** Where `task link` puts a pull request in the task's tree. */
export interface LinkPlace {
  /** `--under <issue>`: under this Issue, and only it. */
  readonly under?: string;
  /** `--not-under <issue>`: a detected relation to this Issue taken off. */
  readonly notUnder?: string;
}

function relationKey(link: string, want: "pr" | "issue"): string {
  const key = cardKey(link);
  if (key === undefined || isPullKey(key) !== (want === "pr"))
    refuse(
      `${JSON.stringify(link)} is not ${want === "pr" ? "a pull request" : "an Issue"} URL: --under and --not-under place a pull request under an Issue.`,
    );
  return key;
}

function withRelations(task: Task, relations: ManualRelations): Task {
  const { relations: _old, ...rest } = task;
  return relations.under.length === 0 && relations.notUnder.length === 0
    ? rest
    : { ...rest, relations };
}

export function linkTask(
  task: Task,
  links: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  now: number,
  place: LinkPlace = {},
): Task {
  if (links.length === 0) refuse("task link names at least one URL.");
  let next: Task = task;
  const relations = task.relations ?? NO_RELATIONS;
  if (place.under !== undefined || place.notUnder !== undefined) {
    if (links.length !== 1)
      refuse("--under and --not-under place one pull request: name one.");
    const pr = relationKey(links[0]!, "pr");
    if (place.under !== undefined) {
      const issue = relationKey(place.under, "issue");
      next = withRelations(next, {
        under: [
          ...relations.under.filter((one) => one.pr !== pr),
          { pr, issue },
        ],
        notUnder: relations.notUnder.filter((one) => one.pr !== pr),
      });
      // The Issue is the task's too: the pull request is under it.
      next = { ...next, ...checkLinks([links[0]!, place.under], labels, next) };
      checkOneIssue(next.links, task.id);
      return substantive(next, now);
    }
    const issue = relationKey(place.notUnder!, "issue");
    next = withRelations(next, {
      under: relations.under.filter(
        (one) => !(one.pr === pr && one.issue === issue),
      ),
      notUnder: [
        ...relations.notUnder.filter(
          (one) => !(one.pr === pr && one.issue === issue),
        ),
        { pr, issue },
      ],
    });
  } else {
    // A plain link of a pull request puts it at the top, as GitHub says.
    const keys = new Set(links.flatMap((one) => cardKey(one) ?? []));
    next = withRelations(next, {
      under: relations.under.filter((one) => !keys.has(one.pr)),
      notUnder: relations.notUnder,
    });
  }
  next = { ...next, ...checkLinks(links, labels, next) };
  checkOneIssue(next.links, task.id);
  checkControllingIssue(next.links, task.id);
  return substantive(next, now);
}

/**
 * DevHub links what is plainly the task's — the pull request out of one of
 * its agents' branches, the one that closes an Issue it links — without
 * counting it as a change a decision rests on (no `rev`): it is the same
 * work, found, not new work.
 */
export function autoLinkTask(task: Task, links: readonly string[]): Task {
  const added = links.filter((one) => !task.links.includes(one));
  if (added.length === 0 || task.done !== undefined) return task;
  // Untracked without its Issue: DevHub links no pull request to such a task.
  if (
    !task.links.some(
      (one) => cardKey(one) !== undefined && !isPullKey(cardKey(one)!),
    )
  )
    return task;
  return { ...task, ...checkLinks(added, undefined, task) };
}

export function unlinkTask(
  task: Task,
  links: readonly string[],
  now: number,
): Task {
  const gone = new Set(links.map(checkLink));
  const keys = new Set([...gone].flatMap((one) => cardKey(one) ?? []));
  const relations = task.relations ?? NO_RELATIONS;
  const related = (one: CardRelation) =>
    keys.has(one.pr) || keys.has(one.issue);
  for (const one of gone)
    if (
      !task.links.includes(one) &&
      !task.links.some((link) => cardKey(link) === cardKey(one)) &&
      ![...relations.under, ...relations.notUnder].some(related)
    )
      refuse(`%${String(task.id)} has no link ${one}.`);
  const kept = task.links.filter(
    (one) => !gone.has(one) && !keys.has(cardKey(one) ?? ""),
  );
  const labels = Object.fromEntries(
    Object.entries(task.linkLabels ?? {}).filter(([link]) => !gone.has(link)),
  );
  const { linkLabels: _labels, ...rest } = withRelations(task, {
    under: relations.under.filter((one) => !related(one)),
    notUnder: relations.notUnder,
  });
  return substantive(
    {
      ...rest,
      links: kept,
      ...(Object.keys(labels).length === 0 ? {} : { linkLabels: labels }),
    },
    now,
  );
}

/** An agent bound (or bound again: its entry is brought to the end). */
export function bindAgent(
  task: Task,
  agent: { readonly agentId: string; readonly name: string },
  now: number,
): Task {
  openOnly(task);
  const earlier = task.agents.find((one) => one.agentId === agent.agentId);
  const entry: TaskAgent = earlier ?? {
    agentId: agent.agentId,
    name: agent.name,
    sessions: [],
    boundAt: now,
  };
  const { stoppedAt: _stopped, ...live } = entry;
  // An agent on the task: the start that failed is answered.
  const { startFailure: _failure, ...open } = task;
  return {
    ...open,
    agents: [
      ...task.agents.filter((one) => one.agentId !== agent.agentId),
      live,
    ].slice(-TASK_AGENTS_MAX),
    updatedAt: now,
  };
}

/**
 * Why `pickTaskAgent` chose an agent: the contact of the task's latest
 * question; the one that worked most recently; the one bound last.
 */
export type TaskAgentPickReason = "contact" | "worked" | "bound";

export interface TaskAgentPick {
  readonly agent: TaskAgent;
  readonly why: TaskAgentPickReason;
  /** The question whose contact it is (`why` contact). */
  readonly escalationId?: number;
  /** The task's other agents among those it chose from, latest first. */
  readonly others: readonly TaskAgent[];
}

/**
 * The one agent a task names when an agent is wanted for it (`agent resume
 * %T`, `agent send %T`, a stall's nudge): in this order, never by
 * the order of the list —
 *
 * 1. the contact agent (`escalation new --agent`) of the task's most
 *    recent question that names one, open or answered (a withdrawn one
 *    is no longer asked);
 * 2. else the one that worked most recently (`workedAt`, its last turn);
 * 3. else the one bound most recently (the list's last: binding again
 *    brings an entry to the end).
 *
 * `among` narrows the candidates (the ones open now, for a message).
 * Undefined: no candidate.
 */
export function pickTaskAgent(
  task: Task,
  escalations: readonly Escalation[],
  among: (agent: TaskAgent) => boolean = () => true,
): TaskAgentPick | undefined {
  const candidates = task.agents.filter(among);
  if (candidates.length === 0) return undefined;
  const others = (chosen: TaskAgent) =>
    [...candidates].reverse().filter((one) => one !== chosen);
  const latest = escalations
    .filter(
      (one) =>
        one.taskId === task.id &&
        one.agentId !== undefined &&
        one.withdrawn === undefined,
    )
    .reduce<
      Escalation | undefined
    >((best, one) => (best === undefined || one.createdAt > best.createdAt || (one.createdAt === best.createdAt && one.id > best.id) ? one : best), undefined);
  const contact = candidates.find((one) => one.agentId === latest?.agentId);
  if (contact !== undefined && latest !== undefined)
    return {
      agent: contact,
      why: "contact",
      escalationId: latest.id,
      others: others(contact),
    };
  let worked: TaskAgent | undefined;
  for (const one of candidates)
    if (
      one.workedAt !== undefined &&
      (worked === undefined || one.workedAt >= worked.workedAt!)
    )
      worked = one;
  if (worked !== undefined)
    return { agent: worked, why: "worked", others: others(worked) };
  const bound = candidates.at(-1)!;
  return { agent: bound, why: "bound", others: others(bound) };
}

/** Why it was chosen, as a reply says it. */
export function pickWords(pick: TaskAgentPick): string {
  switch (pick.why) {
    case "contact":
      return `直近のエスカレーション (!${String(pick.escalationId)}) の連絡先`;
    case "worked":
      return "最後に作業した";
    case "bound":
      return "最後に紐づけた (作業の記録がない)";
  }
}

/** The entry of `agentId`, with a turn of its work started or ended at `now`. */
export function markWorked(task: Task, agentId: string, now: number): Task {
  if (!task.agents.some((one) => one.agentId === agentId)) return task;
  return {
    ...task,
    agents: task.agents.map((one) =>
      one.agentId === agentId ? { ...one, workedAt: now } : one,
    ),
  };
}

export function unbindAgent(task: Task, agentId: string, now: number): Task {
  if (!task.agents.some((one) => one.agentId === agentId))
    refuse(`agent ${agentId} is not bound to %${String(task.id)}.`);
  return {
    ...task,
    agents: task.agents.filter((one) => one.agentId !== agentId),
    updatedAt: now,
  };
}

export function completeTask(
  task: Task,
  note: string | undefined,
  now: number,
): Task {
  openOnly(task);
  const checked = checkNote(note);
  // A start held for it is dropped with it: a done task starts nothing.
  // Nor is it pinned: there is nothing left to push through.
  // Its priority goes too: only open tasks hold one.
  const {
    queuedStart: _dropped,
    startFailure: _failure,
    pinned: _pinned,
    priority: _priority,
    ...rest
  } = task;
  return substantive(
    {
      ...rest,
      done: { at: now, ...(checked === undefined ? {} : { note: checked }) },
    },
    now,
  );
}

/** A managed agent open now, as the store's `observe` reads it. */
export interface LiveTaskAgent {
  readonly agentId: string;
  readonly name: string;
  readonly named: boolean;
  readonly profileId: string;
  readonly kind: string;
  /** The model it was given over its profile's own (`agentModel.ts`). */
  readonly model?: string;
  readonly presentation: "gui" | "tui";
  readonly machine: string;
  readonly folder: string;
  readonly branch?: string;
  /** The session its CLI runs, when known. */
  readonly session?: string;
}

/**
 * `entry` brought up to date with what is seen of it now (`live`, under its
 * id or continuing one of its sessions), or marked stopped when it is not
 * seen; the same entry when nothing moved.
 */
export function observedAgent(
  entry: TaskAgent,
  live: LiveTaskAgent | undefined,
  now: number,
): TaskAgent {
  if (live === undefined)
    return entry.stoppedAt !== undefined ? entry : { ...entry, stoppedAt: now };
  const sessions =
    live.session === undefined
      ? entry.sessions
      : [
          ...entry.sessions.filter((one) => one !== live.session),
          live.session,
        ].slice(-TASK_SESSIONS_MAX);
  const next: TaskAgent = {
    agentId: live.agentId,
    name: live.name,
    ...(live.named ? { named: true } : {}),
    profileId: live.profileId,
    kind: live.kind,
    ...(live.model === undefined ? {} : { model: live.model }),
    presentation: live.presentation,
    machine: live.machine,
    folder: live.folder,
    ...(live.branch === undefined ? {} : { branch: live.branch }),
    sessions,
    boundAt: entry.boundAt,
    seenAt: entry.seenAt ?? now,
    ...(entry.workedAt === undefined ? {} : { workedAt: entry.workedAt }),
  };
  const same =
    JSON.stringify({ ...entry, seenAt: 0 }) ===
      JSON.stringify({ ...next, seenAt: 0 }) &&
    entry.seenAt !== undefined &&
    now - entry.seenAt < 60 * 60_000;
  return same ? entry : { ...next, seenAt: now };
}

// --- on disk ------------------------------------------------------------------

/**
 * 2: the plan — no stored status, gates and edges beside the tasks. A
 * version-1 file is converted once on load (`model/taskMigration.ts`,
 * `migrateTasksV1`).
 */
export const TASKS_FILE_VERSION = 2;

export interface TasksFile {
  readonly version: typeof TASKS_FILE_VERSION;
  /** The numbers the next task and the next escalation get. */
  readonly nextTask: number;
  readonly nextEscalation: number;
  /** The agent assigned to the Orchestrator row, when one is. */
  readonly orchestratorAgentId?: string;
  /** The DevHub version the leader last started on: a change is told to it. */
  readonly devhubVersion?: string;
  /**
   * When the last plan review (`timer.review_plan`) went to the orchestrator, epoch ms:
   * The plan review (`PLAN_REVIEW_EVERY_MS`, 30m) counts the next one from it, across launches.
   */
  readonly reviewedAt?: number;
  readonly tasks: readonly Task[];
  readonly escalations: readonly Escalation[];
  /** The plan's gates (`model/plan.ts`), numbered apart from the tasks. */
  readonly gates: readonly Gate[];
  readonly nextGate: number;
  /** The plan's edges: `to` after `from`. */
  readonly edges: readonly PlanEdge[];
  /** The gates deleted as empty, newest last (`withoutEmptyGates`). */
  readonly emptiedGates?: readonly EmptiedGate[];
  /** Gates DevHub removed that the orchestrator has not been told of yet. */
  readonly gateNotices?: readonly string[];
  /**
   * The tasks split into one per Issue on load (`withOneIssuePerTask`), a
   * line each, until the main leader is told (`issues_split`).
   */
  readonly issueSplits?: readonly string[];
  /**
   * The provenance of the sync with GitHub's "blocked by": the pairs of
   * Issues (blocked, blocker) last seen on both sides
   * (`model/issueDependencies.ts`). Only these cross a removal.
   */
  readonly issueDependencies?: readonly IssuePair[];
}

export const EMPTY_TASKS: TasksFile = {
  version: TASKS_FILE_VERSION,
  nextTask: 1,
  nextEscalation: 1,
  tasks: [],
  escalations: [],
  gates: [],
  nextGate: 1,
  edges: [],
};

function agentFrom(value: unknown, where: string): TaskAgent {
  if (!isRecord(value)) refuse(`${where} is not an agent.`);
  const agentId = value["agentId"];
  const name = value["name"];
  if (typeof agentId !== "string" || agentId === "")
    refuse(`${where} has no agent id.`);
  const text = (key: string) =>
    typeof value[key] === "string" ? { [key]: value[key] } : {};
  const presentation = value["presentation"];
  return {
    agentId,
    name: typeof name === "string" ? name : agentId,
    ...(value["named"] === true ? { named: true } : {}),
    ...text("profileId"),
    ...text("kind"),
    ...text("model"),
    ...(presentation === "gui" || presentation === "tui"
      ? { presentation }
      : {}),
    ...text("machine"),
    ...text("folder"),
    ...text("branch"),
    sessions: strings(value["sessions"], `${where}'s sessions`).slice(
      -TASK_SESSIONS_MAX,
    ),
    boundAt: finiteTime(value["boundAt"], `${where}'s binding`),
    ...(typeof value["seenAt"] === "number" ? { seenAt: value["seenAt"] } : {}),
    ...(typeof value["stoppedAt"] === "number"
      ? { stoppedAt: value["stoppedAt"] }
      : {}),
    ...(typeof value["workedAt"] === "number"
      ? { workedAt: value["workedAt"] }
      : {}),
  } as TaskAgent;
}

function taskFrom(value: unknown, index: number): Task {
  const where = `task ${String(index + 1)}`;
  if (!isRecord(value)) refuse(`${where} is not a task.`);
  const id = value["id"];
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1)
    refuse(`${where}'s id is not a positive whole number.`);
  if (typeof value["title"] !== "string") refuse(`${where} has no title.`);
  const agents = Array.isArray(value["agents"]) ? value["agents"] : [];
  const request = value["request"];
  const done = value["done"];
  const rev = value["rev"];
  const premiseRev = value["premiseRev"];
  const estimate = value["estimate"];
  const deadline = value["deadline"];
  const scope = strings(value["scope"], `${where}'s scope`);
  return {
    id,
    title: checkTitle(value["title"], "a task"),
    rev: typeof rev === "number" && Number.isInteger(rev) && rev >= 1 ? rev : 1,
    // Kept before the split: its rev, so the premises recorded then hold.
    premiseRev:
      typeof premiseRev === "number" &&
      Number.isInteger(premiseRev) &&
      premiseRev >= 1
        ? premiseRev
        : typeof rev === "number" && Number.isInteger(rev) && rev >= 1
          ? rev
          : 1,
    ...((ESTIMATES as readonly unknown[]).includes(estimate)
      ? { estimate: estimate as Estimate }
      : {}),
    ...(scope.length === 0 ? {} : { scope: checkScopes(scope) }),
    ...(value["ephemeral"] === true ? { ephemeral: true as const } : {}),
    ...(isRecord(deadline) &&
    typeof deadline["at"] === "number" &&
    typeof deadline["setAt"] === "number" &&
    typeof deadline["weight0"] === "number"
      ? {
          deadline: {
            at: deadline["at"],
            setAt: deadline["setAt"],
            weight0: deadline["weight0"],
            ...(typeof deadline["escalated"] === "number"
              ? { escalated: deadline["escalated"] }
              : {}),
          },
        }
      : {}),
    ...checkLinks(
      strings(value["links"], `${where}'s links`),
      labelsFrom(value["linkLabels"], where),
    ),
    ...relationsFrom(value["relations"]),
    agents: agents.map((one: unknown, at: number) =>
      agentFrom(one, `${where}'s agent ${String(at + 1)}`),
    ),
    ...(isRecord(request) && typeof request["text"] === "string"
      ? {
          request: {
            text: request["text"],
            at: finiteTime(request["at"], `${where}'s request time`),
            ...(typeof request["sentAt"] === "number"
              ? { sentAt: request["sentAt"] }
              : {}),
          },
        }
      : {}),
    createdAt: finiteTime(value["createdAt"], `${where}'s creation`),
    updatedAt: finiteTime(value["updatedAt"], `${where}'s update`),
    ...(isRecord(done)
      ? {
          done: {
            at: finiteTime(done["at"], `${where}'s completion`),
            ...(typeof done["note"] === "string" && done["note"] !== ""
              ? { note: done["note"] }
              : {}),
          },
        }
      : {}),
    ...lastReviewFrom(value["lastReview"]),
    ...(Array.isArray(value["metWaits"])
      ? {
          metWaits: value["metWaits"].filter(
            (one): one is string => typeof one === "string",
          ),
        }
      : {}),
    ...(isRecord(done) ? {} : queuedStartFrom(value["queuedStart"])),
    ...(isRecord(done) ? {} : startFailureFrom(value["startFailure"])),
    ...(isRecord(done)
      ? {}
      : lastNeedsHandlingFrom(value["lastNeedsHandling"])),
    ...(!isRecord(done) && value["pinned"] === true
      ? { pinned: true as const }
      : {}),
    ...(!isRecord(done) &&
    typeof value["priority"] === "number" &&
    Number.isFinite(value["priority"])
      ? { priority: value["priority"] }
      : {}),
  };
}

/** A task's `lastReview`, read back; one that does not read is left out. */
function lastReviewFrom(value: unknown): {
  lastReview?: Task["lastReview"];
} {
  return isRecord(value) &&
    typeof value["escalation"] === "number" &&
    typeof value["accepted"] === "boolean"
    ? {
        lastReview: {
          escalation: value["escalation"],
          accepted: value["accepted"],
          ...(value["approvedByButton"] === true
            ? { approvedByButton: true as const }
            : {}),
          ...(typeof value["premiseRev"] === "number"
            ? { premiseRev: value["premiseRev"] }
            : {}),
          ...(Array.isArray(value["heads"])
            ? {
                heads: value["heads"].filter(
                  (head): head is string => typeof head === "string",
                ),
              }
            : {}),
        },
      }
    : {};
}

function nextNumber(value: unknown, highest: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > highest
    ? value
    : highest + 1;
}

/** A file read back: refused whole, as the corrupt file it is, or accepted whole. */
export function tasksFromJson(value: unknown): TasksFile {
  if (!isRecord(value)) refuse("the tasks file is not a JSON object.");
  if (value["version"] !== TASKS_FILE_VERSION)
    refuse(
      `the tasks file is version ${String(value["version"])}, and this DevHub reads ${String(TASKS_FILE_VERSION)}.`,
    );
  if (!Array.isArray(value["tasks"]) || !Array.isArray(value["escalations"]))
    refuse("the tasks file has no list of tasks and escalations.");
  const read = value["tasks"].map(taskFrom);
  // An old file's order (the run-queue list, then by id) becomes the
  // priorities of the open tasks that have none; the list is not kept.
  const legacy = Array.isArray(value["queue"])
    ? value["queue"].filter((one): one is number => typeof one === "number")
    : [];
  const tasks = withPriorities(read, legacy);
  const seen = new Map<number, number>();
  for (const one of tasks) {
    if (one.done !== undefined || one.priority === undefined) continue;
    const other = seen.get(one.priority);
    if (other !== undefined)
      refuse(
        `tasks #${String(other)} and #${String(one.id)} are open with one priority, ${String(one.priority)}.`,
      );
    seen.set(one.priority, one.id);
  }
  const agentsOf = new Map(tasks.map((one) => [one.id, one.agents]));
  const escalations = value["escalations"].map((one: unknown, at: number) => {
    const read = escalationFrom(one, `escalation ${String(at + 1)}`);
    if (read.agentId !== undefined) return read;
    // Kept from before the contact agent: the task's most recently active.
    const agent = latestAgentOf(agentsOf.get(read.taskId) ?? []);
    return agent === undefined ? read : { ...read, agentId: agent };
  });
  const taskIds = new Set(tasks.map((one) => one.id));
  if (taskIds.size !== tasks.length)
    refuse("the tasks file has two tasks with one id.");
  const escalationIds = new Set(escalations.map((one) => one.id));
  if (escalationIds.size !== escalations.length)
    refuse("the tasks file has two escalations with one id.");
  for (const one of escalations)
    if (!taskIds.has(one.taskId))
      refuse(
        `!${String(one.id)} belongs to %${String(one.taskId)}, which is not there.`,
      );
  const orchestrator = value["orchestratorAgentId"];
  if (orchestrator !== undefined && typeof orchestrator !== "string")
    refuse("the tasks file's orchestrator is not an agent id.");
  const reviewedAt = value["reviewedAt"];
  const devhubVersion = value["devhubVersion"];
  const gates = Array.isArray(value["gates"])
    ? value["gates"].flatMap((one: unknown) => {
        const gate = gateFrom(one);
        return gate === undefined ? [] : [gate];
      })
    : [];
  const gateIds = new Set(gates.map((one) => one.id));
  if (gateIds.size !== gates.length)
    refuse("the tasks file has two gates with one id.");
  // An edge to a node not there is left out: it says nothing.
  const edges = edgesFrom(value["edges"]).filter((edge) =>
    [edge.from, edge.to].every((ref) =>
      ref.startsWith("t")
        ? taskIds.has(Number(ref.slice(1)))
        : gateIds.has(Number(ref.slice(1))),
    ),
  );
  let file: TasksFile = {
    version: TASKS_FILE_VERSION,
    nextTask: nextNumber(value["nextTask"], Math.max(0, ...taskIds)),
    nextEscalation: nextNumber(
      value["nextEscalation"],
      Math.max(0, ...escalationIds),
    ),
    ...(orchestrator === undefined
      ? {}
      : { orchestratorAgentId: orchestrator }),
    ...(typeof devhubVersion === "string" ? { devhubVersion } : {}),
    // A time that is not one is left out: the next review is due.
    ...(typeof reviewedAt === "number" && Number.isFinite(reviewedAt)
      ? { reviewedAt }
      : {}),
    tasks,
    escalations,
    gates,
    nextGate: nextNumber(value["nextGate"], Math.max(0, ...gateIds)),
    edges,
    ...(() => {
      const emptied = emptiedFrom(value["emptiedGates"]);
      return emptied.length === 0 ? {} : { emptiedGates: emptied };
    })(),
    ...(() => {
      const raw = value["gateNotices"];
      const notices = Array.isArray(raw)
        ? raw.filter((one): one is string => typeof one === "string")
        : [];
      return notices.length === 0 ? {} : { gateNotices: notices };
    })(),
    ...(() => {
      const raw = value["issueSplits"];
      const lines = Array.isArray(raw)
        ? raw.filter((one): one is string => typeof one === "string")
        : [];
      return lines.length === 0 ? {} : { issueSplits: lines };
    })(),
    ...(() => {
      const raw = value["issueDependencies"];
      const pairs = Array.isArray(raw)
        ? raw.flatMap((one: unknown): IssuePair[] =>
            isRecord(one) &&
            typeof one["blocked"] === "string" &&
            typeof one["blocker"] === "string"
              ? [
                  {
                    blocked: one["blocked"],
                    blocker: one["blocker"],
                    ...(one["left"] === true ? { left: true as const } : {}),
                  },
                ]
              : [],
          )
        : [];
      return pairs.length === 0 ? {} : { issueDependencies: pairs };
    })(),
  };
  // Kept from when a met gate stayed in the plan: deleted now, its record
  // on the tasks after it (`withGateMet`).
  for (const gate of gates)
    if (gate.satisfied !== undefined)
      file = withGateMet(
        file,
        gate.id,
        gate.satisfied.how,
        gate.satisfied.at,
        false,
      );
  // Kept from before empty gates were deleted: deleted now, on load.
  return withoutEmptyGates(file, latestMoment(file));
}

/**
 * The latest moment the file records (a task's last change, a gate's
 * making): when an emptied gate's record says it went, for a change that
 * names no time of its own (the store's commit, a load).
 */
export function latestMoment(file: TasksFile): number {
  return Math.max(
    0,
    ...file.tasks.map((one) => Math.max(one.updatedAt, one.done?.at ?? 0)),
    ...file.gates.map((one) => one.createdAt),
  );
}

/**
 * The file with every **empty** gate deleted: one that holds nothing — no
 * open task after it, and no gate after it that holds something (its tasks
 * done, its edges out removed, an escalation releasing it, its successors
 * gone) — or one with no condition left. Repeated until none is: a gate
 * whose only successor was an empty gate is empty in turn. Each one goes
 * with its edges and its record on the file (`emptiedGates`). Plan
 * bookkeeping and nothing more: no task's `rev` moves, and nothing is
 * said of it — it held nothing.
 */
export function withoutEmptyGates(
  file: TasksFile,
  now: number,
  _before?: TasksFile,
): TasksFile {
  let next = file;
  for (;;) {
    const open = new Set(
      next.tasks.filter((one) => one.done === undefined).map((one) => one.id),
    );
    const gateIds = new Set(next.gates.map((one) => one.id));
    const empty = next.gates.find((gate) => {
      if (gate.conditions.length === 0) return true;
      const ref = gateRef(gate.id);
      return !next.edges.some(
        (edge) =>
          edge.from === ref &&
          (isTaskRef(edge.to)
            ? open.has(refId(edge.to))
            : gateIds.has(refId(edge.to))),
      );
    });
    if (empty === undefined) return next;
    const ref = gateRef(empty.id);
    const words = empty.conditions.map(conditionShort).join(" / ");
    next = {
      ...next,
      gates: next.gates.filter((one) => one.id !== empty.id),
      edges: next.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
      emptiedGates: [
        ...(next.emptiedGates ?? []),
        { gate: empty.id, words, at: now },
      ].slice(-EMPTIED_GATES_MAX),
    };
  }
}

/** `emptiedGates`, read back; an entry that does not read is left out. */
function emptiedFrom(value: unknown): EmptiedGate[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[])
    .flatMap((one): EmptiedGate[] =>
      isRecord(one) &&
      typeof one["gate"] === "number" &&
      typeof one["at"] === "number"
        ? [
            {
              gate: one["gate"],
              words: typeof one["words"] === "string" ? one["words"] : "",
              at: one["at"],
              ...(typeof one["how"] === "string" ? { how: one["how"] } : {}),
            },
          ]
        : [],
    )
    .slice(-EMPTIED_GATES_MAX);
}

/** `#12`, `12`, `T12` or `%12`: the id it names, or undefined. */
export function parseTaskId(text: string): number | undefined {
  const match = /^(?:%|#|t|T|task=)?(\d{1,9})$/u.exec(text.trim());
  if (match === null) return undefined;
  const id = Number(match[1]);
  return id >= 1 ? id : undefined;
}

// --- the plan, on the file ------------------------------------------------------

/** The plan the file holds (`model/plan.ts`). */
export function planOf(file: TasksFile, ownership?: Ownership): Plan {
  return new Plan({
    tasks: file.tasks,
    gates: file.gates,
    edges: file.edges,
    ...ownership,
  });
}

/** Whether open task `task` is waiting in the file's plan. */
export function waitingIn(file: TasksFile, task: Task): boolean {
  return planOf(file).taskState(task.id) === "waiting";
}

/**
 * The file with edges `from → to` added (each refused when it names a
 * node not there or closes a cycle, the earlier ones of the call
 * included), and every task an edge touches counted as moved (`rev`).
 */
export function withEdges(
  file: TasksFile,
  edges: readonly PlanEdge[],
  now: number,
): TasksFile {
  let next = file;
  for (const edge of edges) {
    if (next.edges.some((one) => one.from === edge.from && one.to === edge.to))
      continue;
    checkEdge(planOf(next), edge.from, edge.to);
    next = touch({ ...next, edges: [...next.edges, edge] }, edge, now);
  }
  return next;
}

/**
 * The file with gate `id` met and deleted (a met gate holds nothing):
 * the gate and its edges out of the plan, its record on the file
 * (`emptiedGates`, with what met it), each task after it counted as moved
 * for a plan edit (`rev`, not `premiseRev`: plan bookkeeping), so a task
 * it alone held is a root. If
 * the orchestrator needs to wait again, it adds a new gate.
 */
export function withGateMet(
  file: TasksFile,
  id: number,
  how: string,
  now: number,
  /** False on load: a record moved, nothing changed since it was read. */
  count = true,
): TasksFile {
  const gate = file.gates.find((one) => one.id === id);
  if (gate === undefined) return file;
  const ref = gateRef(id);
  const after = new Set(
    file.edges
      .filter((edge) => edge.from === ref && isTaskRef(edge.to))
      .map((edge) => refId(edge.to)),
  );
  const record: EmptiedGate = {
    gate: id,
    words: gate.conditions.map(conditionShort).join(" / "),
    at: now,
    how,
  };
  return {
    ...file,
    gates: file.gates.filter((one) => one.id !== id),
    edges: file.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
    tasks: file.tasks.map((one) => {
      if (!after.has(one.id)) return one;
      const task = count ? bumped(one, now) : one;
      return {
        ...task,
        metWaits: [...new Set([...(one.metWaits ?? []), record.words])],
      };
    }),
    emptiedGates: [...(file.emptiedGates ?? []), record].slice(
      -EMPTIED_GATES_MAX,
    ),
  };
}

/** The file without edges `edges` (refused for one not there). */
export function withoutEdges(
  file: TasksFile,
  edges: readonly PlanEdge[],
  now: number,
): TasksFile {
  let next = file;
  for (const edge of edges) {
    if (!next.edges.some((one) => one.from === edge.from && one.to === edge.to))
      refuse(
        `${refWords(edge.to)} is not after ${refWords(edge.from)} in the plan.`,
      );
    next = touch(
      {
        ...next,
        edges: next.edges.filter(
          (one) => one.from !== edge.from || one.to !== edge.to,
        ),
      },
      edge,
      now,
    );
  }
  return next;
}

function touch(file: TasksFile, edge: PlanEdge, now: number): TasksFile {
  const ids = new Set(
    [edge.from, edge.to].filter(isTaskRef).map((ref) => refId(ref)),
  );
  return {
    ...file,
    tasks: file.tasks.map((one) => (ids.has(one.id) ? bumped(one, now) : one)),
  };
}

/** A task's manual relations read back; what does not read is left out. */
function relationsFrom(value: unknown): { relations?: ManualRelations } {
  if (!isRecord(value)) return {};
  const list = (one: unknown): CardRelation[] =>
    Array.isArray(one)
      ? one.flatMap((each: unknown) =>
          isRecord(each) &&
          typeof each["pr"] === "string" &&
          typeof each["issue"] === "string" &&
          isPullKey(each["pr"]) &&
          !isPullKey(each["issue"])
            ? [{ pr: each["pr"], issue: each["issue"] }]
            : [],
        )
      : [];
  const relations = {
    under: list(value["under"]),
    notUnder: list(value["notUnder"]),
  };
  return relations.under.length === 0 && relations.notUnder.length === 0
    ? {}
    : { relations };
}
