/**
 * Tasks: the orchestrator's pieces of work, as DevHub keeps them.
 *
 * A task is an internal ticket — no thread, no body — that says what the
 * work is (a title), what it is about (0..n links: Issues and pull
 * requests by URL, or anything else), which agents work on it (bound, with
 * the CLI sessions they ran, so `agent resume <task>` brings the same
 * agent back), one memo of what is next, and whether it is done. The
 * orchestrator creates, edits and completes tasks freely (`devhub --tell
 * task …`); the person makes one with the board's +. DevHub's nudges and
 * events are about tasks (`main/orchestrator/`), and the person's
 * decisions are escalations on a task (`model/escalations.ts`). See
 * `docs/orchestrator.md`, "Tasks" and "The plan".
 *
 * **A task is a node of the plan** (`model/plan.ts`): it may come after
 * other tasks and gates (edges, kept in the file beside the tasks), carry
 * an estimate (S/M/L), a scope (the paths it changes), a deadline of its
 * own, and bring other tasks' changes together (`integrates`).
 *
 * **Its status is derived, never set:** `done` once completed; `answer`
 * (回答待ち) while an escalation on it is open; `waiting` (待機) while a
 * predecessor in the plan is not satisfied; else `in_progress` (処理中:
 * runnable). Nothing stores it.
 *
 * **`rev`** counts the changes to what a decision about it rests on — its
 * title, links, estimate, scope, deadline, edges and completion (not its
 * memo, its agents or its request): an escalation's premise records it,
 * and a "yes" is not carried out on a task that moved since
 * (`model/escalationRules.ts`).
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import {
  EscalationError,
  checkLink,
  checkLinks,
  checkMarkdown,
  checkNote,
  checkTitle,
  escalationFrom,
  finiteTime,
  isOpen,
  isRecord,
  labelsFrom,
  strings,
  type Escalation,
} from "./escalations.js";
import {
  ESTIMATES,
  Plan,
  checkEdge,
  isTaskRef,
  refId,
  refWords,
  edgesFrom,
  gateFrom,
  normalizeScope,
  type Deadline,
  type Estimate,
  type Gate,
  type PlanEdge,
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
}

export interface Task {
  /** A small number, shown as `#12` and said `task=12`; never reused. */
  readonly id: number;
  readonly title: string;
  /** What a decision about it rests on, counted (see the module). */
  readonly rev: number;
  /** S, M or L; absent: M (`model/plan.ts`, weights). */
  readonly estimate?: Estimate;
  /** The paths or areas it changes, normalized (`normalizeScope`). */
  readonly scope?: readonly string[];
  /** Its own deadline, with the denominators frozen when it was set. */
  readonly deadline?: Deadline;
  /** An integration task: the tasks whose changes it brings together. */
  readonly integrates?: readonly number[];
  /** Who owns it, when it was made for someone (an integration's agent). */
  readonly owner?: string;
  /** Issues, pull requests, anything: `https://` or `devhub:` links. */
  readonly links: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
  /** Oldest first; the last is the one `agent resume <task>` brings back. */
  readonly agents: readonly TaskAgent[];
  /** The one note: what the orchestrator means to do next with it. */
  readonly memo?: { readonly text: string; readonly at: number };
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
}

export const MEMO_LIMIT = 500;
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

export function checkMemo(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) refuse("the memo is empty.");
  if (trimmed.length > MEMO_LIMIT)
    refuse(
      `the memo is ${String(trimmed.length)} characters; keep it to ${String(MEMO_LIMIT)}: what you will do next with this task, in a line or a few. The details belong to the agent, the Issue or an escalation.`,
    );
  return trimmed;
}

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
    refuse(`task #${String(task.id)} is done: make a new task for new work.`);
}

/** What a decision rests on moved: counted (`rev`). */
export function bumped(task: Task, now: number): Task {
  return { ...task, rev: task.rev + 1, updatedAt: now };
}

// --- what can happen to one ---------------------------------------------------

export interface NewTask {
  readonly title: string;
  readonly links?: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
  readonly memo?: string;
  readonly request?: string;
  readonly estimate?: Estimate;
  readonly scope?: readonly string[];
  readonly integrates?: readonly number[];
  readonly owner?: string;
}

export function createTask(id: number, request: NewTask, now: number): Task {
  const scope = checkScopes(request.scope ?? []);
  const integrates = [...new Set(request.integrates ?? [])];
  return {
    id,
    title: checkTitle(request.title, "a task"),
    rev: 1,
    ...(request.estimate === undefined ? {} : { estimate: request.estimate }),
    ...(scope.length === 0 ? {} : { scope }),
    ...(integrates.length === 0 ? {} : { integrates }),
    ...(request.owner === undefined ? {} : { owner: request.owner }),
    ...checkLinks(request.links ?? [], request.linkLabels),
    agents: [],
    createdAt: now,
    updatedAt: now,
    ...(request.memo === undefined
      ? {}
      : { memo: { text: checkMemo(request.memo), at: now } }),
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
  /** `""` takes the memo away. */
  readonly memo?: string;
  readonly estimate?: Estimate;
  /** Replaces the scope; `[]` clears it. */
  readonly scope?: readonly string[];
}

export function editTask(task: Task, edit: TaskEdit, now: number): Task {
  if (
    edit.title === undefined &&
    edit.memo === undefined &&
    edit.estimate === undefined &&
    edit.scope === undefined
  )
    refuse(
      "task edit gives --title, --memo, --estimate or --scope (a deadline is task deadline; edges are task after / task before).",
    );
  let next: Task = task;
  let moved = false;
  if (edit.title !== undefined) {
    const title = checkTitle(edit.title, "a task");
    moved ||= title !== task.title;
    next = { ...next, title };
  }
  if (edit.estimate !== undefined) {
    moved ||= edit.estimate !== task.estimate;
    next = { ...next, estimate: edit.estimate };
  }
  if (edit.scope !== undefined) {
    const scope = checkScopes(edit.scope);
    moved ||= JSON.stringify(scope) !== JSON.stringify(task.scope ?? []);
    const { scope: _scope, ...rest } = next;
    next = scope.length === 0 ? rest : { ...rest, scope };
  }
  if (edit.memo !== undefined) {
    const { memo: _memo, ...rest } = next;
    next =
      edit.memo.trim() === ""
        ? rest
        : { ...rest, memo: { text: checkMemo(edit.memo), at: now } };
  }
  return moved ? bumped(next, now) : { ...next, updatedAt: now };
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

export function linkTask(
  task: Task,
  links: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  now: number,
): Task {
  if (links.length === 0) refuse("task link names at least one URL.");
  return bumped({ ...task, ...checkLinks(links, labels, task) }, now);
}

export function unlinkTask(
  task: Task,
  links: readonly string[],
  now: number,
): Task {
  const gone = new Set(links.map(checkLink));
  for (const one of gone)
    if (!task.links.includes(one))
      refuse(`task #${String(task.id)} has no link ${one}.`);
  const kept = task.links.filter((one) => !gone.has(one));
  const labels = Object.fromEntries(
    Object.entries(task.linkLabels ?? {}).filter(([link]) => !gone.has(link)),
  );
  const { linkLabels: _labels, ...rest } = task;
  return bumped(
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
  return {
    ...task,
    agents: [
      ...task.agents.filter((one) => one.agentId !== agent.agentId),
      live,
    ].slice(-TASK_AGENTS_MAX),
    updatedAt: now,
  };
}

export function unbindAgent(task: Task, agentId: string, now: number): Task {
  if (!task.agents.some((one) => one.agentId === agentId))
    refuse(`agent ${agentId} is not bound to task #${String(task.id)}.`);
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
  return bumped(
    {
      ...task,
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
  /**
   * When the last review (`triage`) went to the orchestrator, epoch ms:
   * `[orchestrator] review_interval` counts from it, across launches.
   */
  readonly reviewedAt?: number;
  /**
   * The `task.obsolete` notices told, per open task id: each a linked item's
   * URL key and the closed state it was told in (`<key> closed`, `<key>
   * merged`). Kept across launches so a restart does not tell one again;
   * the item seen open again is forgotten, so its next closing is told.
   */
  readonly obsoleteTold?: Readonly<Record<string, readonly string[]>>;
  readonly tasks: readonly Task[];
  readonly escalations: readonly Escalation[];
  /** The plan's gates (`model/plan.ts`), numbered apart from the tasks. */
  readonly gates: readonly Gate[];
  readonly nextGate: number;
  /** The plan's edges: `to` after `from`. */
  readonly edges: readonly PlanEdge[];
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
  const memo = value["memo"];
  const request = value["request"];
  const done = value["done"];
  const rev = value["rev"];
  const estimate = value["estimate"];
  const deadline = value["deadline"];
  const integrates = Array.isArray(value["integrates"])
    ? value["integrates"].filter(
        (one): one is number =>
          typeof one === "number" && Number.isInteger(one),
      )
    : [];
  const scope = strings(value["scope"], `${where}'s scope`);
  return {
    id,
    title: checkTitle(value["title"], "a task"),
    rev: typeof rev === "number" && Number.isInteger(rev) && rev >= 1 ? rev : 1,
    ...((ESTIMATES as readonly unknown[]).includes(estimate)
      ? { estimate: estimate as Estimate }
      : {}),
    ...(scope.length === 0 ? {} : { scope: checkScopes(scope) }),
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
    ...(integrates.length === 0 ? {} : { integrates }),
    ...(typeof value["owner"] === "string" ? { owner: value["owner"] } : {}),
    ...checkLinks(
      strings(value["links"], `${where}'s links`),
      labelsFrom(value["linkLabels"], where),
    ),
    agents: agents.map((one: unknown, at: number) =>
      agentFrom(one, `${where}'s agent ${String(at + 1)}`),
    ),
    ...(isRecord(memo) && typeof memo["text"] === "string"
      ? {
          memo: {
            text: memo["text"],
            at: finiteTime(memo["at"], `${where}'s memo time`),
          },
        }
      : {}),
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
  };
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
  const tasks = value["tasks"].map(taskFrom);
  const escalations = value["escalations"].map((one: unknown, at: number) =>
    escalationFrom(one, `escalation ${String(at + 1)}`),
  );
  const taskIds = new Set(tasks.map((one) => one.id));
  if (taskIds.size !== tasks.length)
    refuse("the tasks file has two tasks with one id.");
  const escalationIds = new Set(escalations.map((one) => one.id));
  if (escalationIds.size !== escalations.length)
    refuse("the tasks file has two escalations with one id.");
  for (const one of escalations)
    if (!taskIds.has(one.taskId))
      refuse(
        `escalation #${String(one.id)} belongs to task #${String(one.taskId)}, which is not there.`,
      );
  const orchestrator = value["orchestratorAgentId"];
  if (orchestrator !== undefined && typeof orchestrator !== "string")
    refuse("the tasks file's orchestrator is not an agent id.");
  const reviewedAt = value["reviewedAt"];
  const told = value["obsoleteTold"];
  const obsoleteTold = isRecord(told)
    ? Object.fromEntries(
        Object.entries(told).flatMap(([id, entries]) =>
          Array.isArray(entries) &&
          entries.every((one): one is string => typeof one === "string") &&
          entries.length > 0
            ? [[id, [...entries]]]
            : [],
        ),
      )
    : {};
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
  return {
    version: TASKS_FILE_VERSION,
    nextTask: nextNumber(value["nextTask"], Math.max(0, ...taskIds)),
    nextEscalation: nextNumber(
      value["nextEscalation"],
      Math.max(0, ...escalationIds),
    ),
    ...(orchestrator === undefined
      ? {}
      : { orchestratorAgentId: orchestrator }),
    // A time that is not one is left out: the next review is due.
    ...(typeof reviewedAt === "number" && Number.isFinite(reviewedAt)
      ? { reviewedAt }
      : {}),
    // What is not a list of notices is left out: at worst told once more.
    ...(Object.keys(obsoleteTold).length === 0 ? {} : { obsoleteTold }),
    tasks,
    escalations,
    gates,
    nextGate: nextNumber(value["nextGate"], Math.max(0, ...gateIds)),
    edges,
  };
}

/** `#12`, `12`, `T12` or `task=12`: the id it names, or undefined. */
export function parseTaskId(text: string): number | undefined {
  const match = /^(?:#|t|T|task=)?(\d{1,9})$/u.exec(text.trim());
  if (match === null) return undefined;
  const id = Number(match[1]);
  return id >= 1 ? id : undefined;
}

// --- the plan, on the file ------------------------------------------------------

/** The plan the file holds (`model/plan.ts`). */
export function planOf(file: TasksFile): Plan {
  return new Plan({ tasks: file.tasks, gates: file.gates, edges: file.edges });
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
