/**
 * The one-time conversion of the orchestrator's files from before tasks
 * (described in `docs/orchestrator.md` before its rewrite): the escalations
 * (threads with lanes), the work records and the person's
 * requests become tasks and escalations (`model/tasks.ts`).
 *
 * - **Each escalation** becomes task #(its id), keeping its title, links,
 *   labels and agents (its rank is dropped):
 *   - 要回答 → 処理中 with one open escalation (#same id): its latest question;
 *   - 対応中 → 処理中; 待機中 → 待機, its trigger the wait's note and its
 *     `--at` the task's check-back time; closed → done, with the close note;
 *   - for those, the latest question and the person's answer after it are
 *     an answered escalation; a question nobody answered, a withdrawn one;
 *   - an earlier question in the thread (asked again later) is a past
 *     escalation of its own on the task, numbered after every old one:
 *     answered when the person answered it before the next was asked, else
 *     withdrawn. A follow-up is a new escalation, and that is what it was.
 * - **The person's requests**: an open one is a 待機 task holding their
 *   words; a filed one a done task, its note where it was filed.
 * - **The work records**: an item's agents join the task linking that
 *   item (else a new task, linked to it, titled with its ref); an agent's
 *   (`issue=pending` work) join the task it is bound to, else a new one.
 * - **The memos** are not read (tasks have none any more).
 * - **The priorities** (`orchestrator-priorities.json`) are not read: the
 *   file is moved aside with the rest (`main/orchestrator/taskStore.ts`).
 *
 * An agent ends up bound to one open task at most: the newest of those it
 * was about. Done tasks keep theirs, as the work's history.
 *
 * Lenient where the files were: an entry that does not read is left out,
 * never the whole file. Pure: the files' JSON in, the new file out.
 */

import { join } from "node:path";
import {
  checkLinks,
  isRecord,
  latestAgentOf,
  RETIRED_STOP_CONDITIONS,
  RETIRED_STOP_NOTE,
  screenedKind,
  escalationState,
  OUTSIDE_RAISER,
  isDraft,
  isPending,
  withdrawEscalation,
  type Escalation,
  type EscalationKind,
  checkOptions,
  escalationFrom,
  TASK_CLOSED_NOTE,
  TITLE_LIMIT,
} from "./escalations.js";
import {
  answerFrom,
  createTask,
  latestMoment,
  tasksFromJson,
  trackingTitle,
  unparsedStandings,
  unparsedMemory,
  withDirectTalk,
  withGateMet,
  withoutEmptyGates,
  type EscalationAnswer,
  type Task,
  type TaskAgent,
  type TasksFile,
} from "./tasks.js";
import { defaultPriority, type Prioritized } from "./priority.js";
import { STANDING_KINDS, isStandingKind, withOneOffs } from "./standing.js";
import { parseSubject } from "./subject.js";
import {
  conditionFrom,
  OLD_ITEM_KINDS,
  itemRef as gateItemRef,
  type GateCondition,
  type Satisfier,
} from "./gateConditions.js";
import {
  edgeFrom,
  gateFrom,
  type Gate,
  type NodeRef,
  type PlanEdge,
} from "./plan.js";
import { withOneIssuePerTask } from "./oneIssuePerTask.js";
import { applyPrecedence } from "./forMaster.js";
import { onTheBoard } from "./escalationRules.js";

/**
 * A task as version 1 kept it: a stored status, and a 待機 one's wait —
 * its note, a time to look again, what woke it (`--until`, any of) and the
 * condition met.
 */
export type V1Task = Omit<Task, "rev" | "premiseRev" | "issue" | "pulls"> & {
  /** Its links the old way: converted by `withOneIssuePerTask`. */
  readonly links: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
  readonly status: "waiting" | "in_progress";
  readonly waitNote?: string;
  readonly checkAt?: number;
  readonly until?: readonly unknown[];
  readonly wakeMet?: unknown;
};

export interface OldFiles {
  /** `escalations.json`, version 1. */
  readonly escalations?: unknown;
  /** `orchestrator-work.json`, version 1. */
  readonly work?: unknown;
  /** `orchestrator-memos.json`, version 1 or 2. */
  readonly memos?: unknown;
  /** `orchestrator-requests.json`, version 1. */
  readonly requests?: unknown;
}

interface OldEntry {
  readonly role: string;
  readonly markdown: string;
  readonly at: number;
  readonly options?: readonly string[];
  readonly kind?: string;
  readonly dueAt?: number;
}

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

/** `acme/app#12` of an Issue's or pull request's URL, lower-cased. */
function itemRef(url: string): string | undefined {
  const match =
    /^https?:\/\/[^/]+\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/iu.exec(
      url.trim(),
    );
  return match === null ? undefined : `${match[1]!}#${match[2]!}`.toLowerCase();
}

function safeLinks(
  links: readonly unknown[],
  labels: unknown,
): Pick<V1Task, "links" | "linkLabels"> {
  const kept: string[] = [];
  for (const one of links)
    if (typeof one === "string")
      try {
        kept.push(...checkLinks([one], undefined).links);
      } catch {
        // A link this DevHub does not take: left out.
      }
  const labelled: Record<string, string> = {};
  if (isRecord(labels))
    for (const [link, label] of Object.entries(labels))
      if (typeof label === "string")
        try {
          Object.assign(
            labelled,
            checkLinks([], { [link]: label }, { links: kept }).linkLabels,
          );
        } catch {
          // Not one of its links any more: left out.
        }
  return Object.keys(labelled).length === 0
    ? { links: kept }
    : { links: kept, linkLabels: labelled };
}

function oldEntries(value: unknown): OldEntry[] {
  return list(value).flatMap((one) => {
    if (!isRecord(one)) return [];
    const at = num(one["at"]);
    const role = str(one["role"]);
    if (at === undefined || role === undefined) return [];
    const options = list(one["options"]).filter(
      (option): option is string => typeof option === "string",
    );
    return [
      {
        role,
        markdown: str(one["markdown"]) ?? "",
        at,
        ...(options.length === 0 ? {} : { options }),
        ...(str(one["kind"]) === undefined ? {} : { kind: str(one["kind"])! }),
        ...(num(one["dueAt"]) === undefined
          ? {}
          : { dueAt: num(one["dueAt"])! }),
      },
    ];
  });
}

const isQuestion = (entry: OldEntry) =>
  entry.role === "orchestrator" && entry.kind === undefined;
const isAnswer = (entry: OldEntry) =>
  entry.role === "human" && entry.kind === undefined;

function workAgent(value: unknown): TaskAgent | undefined {
  if (!isRecord(value)) return undefined;
  const agentId = str(value["agentId"]);
  if (agentId === undefined || agentId === "") return undefined;
  const presentation = value["presentation"];
  const text = (key: string) =>
    str(value[key]) === undefined ? {} : { [key]: str(value[key])! };
  return {
    agentId,
    name: str(value["name"]) ?? agentId.slice(0, 8),
    ...(value["named"] === true ? { named: true } : {}),
    ...text("profileId"),
    ...text("kind"),
    ...(presentation === "gui" || presentation === "tui"
      ? { presentation }
      : {}),
    ...text("machine"),
    ...text("folder"),
    ...text("branch"),
    sessions: list(value["sessions"]).filter(
      (one): one is string => typeof one === "string",
    ),
    boundAt: num(value["startedAt"]) ?? num(value["seenAt"]) ?? 0,
    ...(num(value["seenAt"]) === undefined
      ? {}
      : { seenAt: num(value["seenAt"])! }),
    ...(num(value["stoppedAt"]) === undefined
      ? {}
      : { stoppedAt: num(value["stoppedAt"])! }),
  } as TaskAgent;
}

/**
 * The kind an orchestrator's question had when these files were written:
 * the file is written at its version then and converted on from there,
 * so it carries that version's kind (read as what it is now on load,
 * `retiredKind`: a stepless `question`).
 */
const OLD_ASK = "proceed" as unknown as EscalationKind;

/** The new file, from whichever of the old ones there were. */
export function migrateOldFiles(
  old: OldFiles,
  now: number,
): {
  readonly file: TasksFile;
  /** A line for the log per thing converted or dropped (`migrateTasksV1`). */
  readonly said: readonly string[];
} {
  const tasks = new Map<number, V1Task>();
  const escalations: Escalation[] = [];
  const oldEscalations = isRecord(old.escalations)
    ? list(old.escalations["escalations"])
    : [];
  const orchestrator = isRecord(old.escalations)
    ? str(old.escalations["orchestratorAgentId"])
    : undefined;
  let nextEscalation = isRecord(old.escalations)
    ? (num(old.escalations["next"]) ?? 1)
    : 1;
  // What the work records say of each agent: its name, sessions, folder.
  const recorded = new Map<string, TaskAgent>();
  const records = isRecord(old.work) ? list(old.work["work"]) : [];
  for (const record of records)
    if (isRecord(record))
      for (const one of list(record["agents"])) {
        const agent = workAgent(one);
        if (agent !== undefined) recorded.set(agent.agentId, agent);
      }
  const agentEntry = (agentId: string, at: number): TaskAgent =>
    recorded.get(agentId) ?? {
      agentId,
      name: agentId.slice(0, 8),
      sessions: [],
      boundAt: at,
    };

  // The earlier questions of a thread, numbered once every old id is known.
  const earlier: Omit<Escalation, "id">[] = [];
  // 1. The escalations: a task each, under the same number.
  for (const value of oldEscalations) {
    if (!isRecord(value)) continue;
    const id = num(value["id"]);
    const title = str(value["title"])?.trim();
    const entries = oldEntries(value["entries"]);
    if (id === undefined || id < 1 || !title || entries.length === 0) continue;
    const createdAt = num(value["createdAt"]) ?? entries[0]!.at;
    const updatedAt = num(value["updatedAt"]) ?? entries.at(-1)!.at;
    const closed = isRecord(value["closed"]) ? value["closed"] : undefined;
    const last = entries.at(-1)!;
    const state =
      closed !== undefined
        ? "closed"
        : isQuestion(last)
          ? "needs_answer"
          : last.kind === "wait"
            ? "waiting"
            : "in_progress";
    const linked = safeLinks(list(value["links"]), value["linkLabels"]);
    const agents = list(value["agents"])
      .filter((one): one is string => typeof one === "string" && one !== "")
      .map((agentId) => agentEntry(agentId, createdAt));
    tasks.set(id, {
      id,
      title: title.slice(0, 200),
      status: state === "waiting" ? "waiting" : "in_progress",
      ...(state === "waiting" && last.markdown.trim() !== ""
        ? { waitNote: last.markdown.trim().slice(0, 500) }
        : {}),
      ...(state === "waiting" && last.dueAt !== undefined
        ? { checkAt: last.dueAt }
        : {}),
      ...linked,
      agents,
      createdAt,
      updatedAt,
      ...(closed === undefined
        ? {}
        : {
            done: {
              at: num(closed["at"]) ?? updatedAt,
              ...(str(closed["note"]) ? { note: str(closed["note"])! } : {}),
            },
          }),
    });
    // Its latest question, and the person's answer after it.
    const asked = entries.findLastIndex(isQuestion);
    if (asked < 0) continue;
    const question = entries[asked]!;
    const answer = entries.slice(asked + 1).findLast(isAnswer);
    const optionsOf = (one: OldEntry) => {
      try {
        return checkOptions(one.options);
      } catch {
        return undefined;
      }
    };
    const options = optionsOf(question);
    const option = options?.find((one) => one === answer?.markdown.trim());
    // The earlier questions, each with the answer given before the next.
    entries.slice(0, asked).forEach((one, index) => {
      if (!isQuestion(one) || one.markdown.trim() === "") return;
      const next = entries.findIndex(
        (later, at) => at > index && isQuestion(later),
      );
      const reply = entries.slice(index + 1, next).find(isAnswer);
      const choices = optionsOf(one);
      const chosen = choices?.find((pick) => pick === reply?.markdown.trim());
      earlier.push({
        taskId: id,
        title: title.slice(0, 200),
        question: {
          markdown: one.markdown,
          at: one.at,
          ...(choices === undefined ? {} : { options: choices }),
        },
        ...linked,
        createdAt: one.at,
        // The orchestrator asked them, before members raised reports.
        origin: "leader" as const,
        kind: OLD_ASK,
        ...(reply !== undefined && reply.markdown.trim() !== ""
          ? {
              answer: {
                markdown: reply.markdown,
                at: reply.at,
                ...(chosen === undefined ? {} : { option: chosen }),
              },
            }
          : {
              withdrawn: {
                at: entries[next]!.at,
                note: "移行: 回答なしで先に進んだ質問",
              },
            }),
      });
    });
    escalations.push({
      id,
      taskId: id,
      title: title.slice(0, 200),
      question: {
        markdown: question.markdown.trim() === "" ? title : question.markdown,
        at: question.at,
        ...(options === undefined ? {} : { options }),
      },
      ...linked,
      createdAt,
      origin: "leader" as const,
      kind: OLD_ASK,
      ...(answer !== undefined && answer.markdown.trim() !== ""
        ? {
            answer: {
              markdown: answer.markdown,
              at: answer.at,
              ...(option === undefined ? {} : { option }),
            },
          }
        : state === "needs_answer"
          ? {}
          : {
              withdrawn: {
                at:
                  closed === undefined
                    ? (entries.slice(asked + 1)[0]?.at ?? updatedAt)
                    : (num(closed["at"]) ?? updatedAt),
                note: "移行: 回答なしで先に進んだ質問",
              },
            }),
    });
    nextEscalation = Math.max(nextEscalation, id + 1);
  }
  for (const one of earlier.sort((a, b) => a.question.at - b.question.at))
    escalations.push({ id: nextEscalation++, ...one });

  let nextTask = Math.max(0, ...tasks.keys()) + 1;
  const made = (task: Omit<V1Task, "id">): V1Task => {
    const one = { id: nextTask, ...task } as V1Task;
    tasks.set(one.id, one);
    nextTask += 1;
    return one;
  };

  // 2. The person's requests.
  const requestTask = new Map<number, number>();
  const requests = isRecord(old.requests) ? list(old.requests["requests"]) : [];
  for (const value of requests) {
    if (!isRecord(value)) continue;
    const id = num(value["id"]);
    const text = str(value["text"])?.trim();
    const at = num(value["at"]);
    if (id === undefined || !text || at === undefined) continue;
    const filed = isRecord(value["filed"]) ? value["filed"] : undefined;
    const sentAt = num(value["sentAt"]);
    const firstLine = text.split("\n")[0]!.trim().slice(0, 200) || "依頼";
    const task = made({
      title: firstLine,
      status: "waiting",
      links: [],
      agents: [],
      request: {
        text: text.slice(0, 20_000),
        at,
        // One still held (sent while off) goes once an orchestrator is on.
        ...(value["state"] === "held" ? {} : { sentAt: sentAt ?? at }),
      },
      createdAt: at,
      updatedAt: num(filed?.["at"]) ?? at,
      ...(value["state"] === "filed"
        ? {
            done: {
              at: num(filed?.["at"]) ?? at,
              ...(str(filed?.["note"]) ? { note: str(filed?.["note"])! } : {}),
            },
          }
        : {}),
    });
    requestTask.set(id, task.id);
  }

  const openFirst = (all: V1Task[]) =>
    all.sort(
      (a, b) =>
        Number(a.done !== undefined) - Number(b.done !== undefined) ||
        b.id - a.id,
    );
  const taskLinking = (ref: string): V1Task | undefined =>
    openFirst(
      [...tasks.values()].filter((task) =>
        task.links.some((link) => itemRef(link) === ref),
      ),
    )[0];
  const taskBinding = (agentId: string): V1Task | undefined =>
    openFirst(
      [...tasks.values()].filter((task) =>
        task.agents.some((agent) => agent.agentId === agentId),
      ),
    )[0];
  const put = (task: V1Task) => tasks.set(task.id, task);
  const withAgents = (task: V1Task, agents: readonly TaskAgent[]): V1Task => ({
    ...task,
    agents: [
      ...task.agents.map(
        (one) => agents.find((agent) => agent.agentId === one.agentId) ?? one,
      ),
      ...agents.filter(
        (agent) => !task.agents.some((one) => one.agentId === agent.agentId),
      ),
    ].slice(-8),
  });

  // 3. The work records.
  for (const record of records) {
    if (!isRecord(record)) continue;
    const subject = str(record["subject"]);
    if (subject === undefined) continue;
    const agents = list(record["agents"]).flatMap((one) => {
      const agent = workAgent(one);
      return agent === undefined ? [] : [agent];
    });
    if (agents.length === 0) continue;
    const seen = Math.max(...agents.map((one) => one.seenAt ?? one.boundAt));
    const live = agents.some((one) => one.stoppedAt === undefined);
    if (subject.startsWith("item ")) {
      const ref = subject.slice(5).toLowerCase();
      const there =
        taskLinking(ref) ??
        agents.map((agent) => taskBinding(agent.agentId)).find(Boolean);
      if (there !== undefined) {
        put(withAgents(there, agents));
        continue;
      }
      const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/u.exec(ref);
      const url =
        str(record["url"]) ??
        (match === null
          ? undefined
          : `https://github.com/${match[1]!}/${record["itemKind"] === "pr" ? "pull" : "issues"}/${match[2]!}`);
      const doneSince = num(record["doneSince"]);
      made({
        title: subject.slice(5),
        status: live ? "in_progress" : "waiting",
        ...(url === undefined ? { links: [] } : safeLinks([url], undefined)),
        agents,
        createdAt: Math.min(...agents.map((one) => one.boundAt)),
        updatedAt: seen,
        ...(doneSince === undefined ? {} : { done: { at: doneSince } }),
      });
      continue;
    }
    if (!subject.startsWith("agent ")) continue;
    const there = agents
      .map((agent) => taskBinding(agent.agentId))
      .find(Boolean);
    if (there !== undefined) {
      put(withAgents(there, agents));
      continue;
    }
    made({
      title: agents.at(-1)!.name,
      status: live ? "in_progress" : "waiting",
      links: [],
      agents,
      createdAt: Math.min(...agents.map((one) => one.boundAt)),
      updatedAt: seen,
    });
  }

  // 4. One open task per agent: the newest it is on.
  const claimed = new Set<string>();
  for (const task of [...tasks.values()].sort((a, b) => b.id - a.id)) {
    if (task.done !== undefined) continue;
    const agents = task.agents.filter((one) => !claimed.has(one.agentId));
    for (const one of agents) claimed.add(one.agentId);
    if (agents.length !== task.agents.length) put({ ...task, agents });
  }

  const converted = migrateTasksV1(
    {
      version: 1,
      nextTask,
      nextEscalation,
      ...(orchestrator === undefined
        ? {}
        : { orchestratorAgentId: orchestrator }),
      tasks: [...tasks.values()].sort((a, b) => a.id - b.id),
      // In the order they were asked: a task's past questions read in order.
      escalations: escalations.sort(
        (a, b) => a.question.at - b.question.at || a.id - b.id,
      ),
    },
    now,
  );
  return {
    file: converted.file,
    said: converted.said,
  };
}

/** The files of the design before tasks, by what `migrateOldFiles` calls them. */
export const OLD_FILES: Readonly<Record<keyof OldFiles, string>> = {
  escalations: "escalations.json",
  work: "orchestrator-work.json",
  memos: "orchestrator-memos.json",
  requests: "orchestrator-requests.json",
};

/**
 * `agent keep`'s file and the priorities': nothing reads them now; moved
 * aside with the rest, each said.
 */
const RETIRED_FILES = [
  "orchestrator-kept.json",
  "orchestrator-priorities.json",
];

/** How `convertOldFiles` reaches the files: the store's own I/O. */
export interface OldFilesIo {
  readonly exists: (path: string) => boolean;
  readonly read: (path: string) => string;
  readonly moveAside: (from: string, to: string) => void;
}

/**
 * The files of the design before tasks in `folder` (`OLD_FILES`),
 * converted once (`migrateOldFiles`) when there is no tasks file:
 * `write` has the converted file written, and only then is each old file
 * (and each retired one, `RETIRED_FILES`) moved aside as
 * `<name>.migrated`. Undefined: there is none of them.
 */
export function convertOldFiles(
  folder: string,
  io: OldFilesIo,
  now: number,
  write: (file: TasksFile) => void,
):
  | {
      readonly file: TasksFile;
      /** What could not be read, for the person. */
      readonly refused?: string;
      /** A line for the log per thing converted or dropped. */
      readonly said: readonly string[];
    }
  | undefined {
  const old: Record<string, unknown> = {};
  const found: string[] = [];
  const unread: string[] = [];
  for (const [key, name] of Object.entries(OLD_FILES)) {
    const at = join(folder, name);
    if (!io.exists(at)) continue;
    found.push(at);
    try {
      old[key] = JSON.parse(io.read(at));
    } catch {
      unread.push(name);
    }
  }
  if (found.length === 0) return undefined;
  const { file, said } = migrateOldFiles(old as OldFiles, now);
  write(file);
  const retired = RETIRED_FILES.map((name) => join(folder, name)).filter((at) =>
    io.exists(at),
  );
  for (const at of [...found, ...retired]) io.moveAside(at, `${at}.migrated`);
  const open = file.tasks.filter((one) => one.done === undefined).length;
  return {
    file,
    ...(unread.length === 0
      ? {}
      : {
          refused: `${unread.join(", ")} could not be read and was left out of the conversion to tasks (moved aside as .migrated).`,
        }),
    said: [
      `the orchestrator's escalations, work records, memos and requests were converted to ${String(file.tasks.length)} tasks (${String(open)} open) and ${String(file.escalations.length)} escalations; the old files were moved aside as .migrated.`,
      ...retired.map(
        (at) =>
          `${at} was not read (nothing reads it now) and was moved aside as ${at}.migrated.`,
      ),
      ...said,
    ],
  };
}

/**
 * Version 1 to 2 (the plan's first version): the
 * stored status is dropped — status is derived from the plan — and each
 * open 待機 task's wait becomes nodes before it:
 *
 * - each `task-done:T` an edge `T → it` (one that would close a cycle, or
 *   names no task, is left out);
 * - the rest of the wait — its item and `cmd:` conditions, its time
 *   (`--check-at`), or, with neither, its note as `external:` — one gate
 *   before it, any of, as the wait was. Its satisfier is the clock for a
 *   time alone; for an item, the open task that links it when there is
 *   one, else the item's owner; otherwise `unknown`. A gate whose
 *   satisfier is such a party says so in its note
 *   (`withGuessedSatisfier`), so the real one is named.
 * - A wait already met (`wakeMet`), and a 処理中 or done task, get none:
 *   nothing holds them now. A 待機 task with nothing to wait on becomes
 *   runnable.
 *
 * Every task starts at `rev` 1; escalations are kept as they were (one
 * from before recommendations has none: its answer goes to the
 * orchestrator as words).
 */
export function migrateTasksV1(
  value: unknown,
  now: number,
): {
  readonly file: TasksFile;
  readonly gates: number;
  readonly edges: number;
  /** What version 5 to 6 converted that was not as kept (`migrateTasksV5`). */
  readonly said: readonly string[];
} {
  // Not a file at all: refused as one, by the reader.
  if (!isRecord(value))
    return {
      file: tasksFromJson(value),
      gates: 0,
      edges: 0,
      said: [],
    };
  const raw = list(value["tasks"]).filter(isRecord);
  const ids = new Set(
    raw.flatMap((one) =>
      num(one["id"]) === undefined ? [] : [num(one["id"])!],
    ),
  );
  const gates: Gate[] = [];
  const edges: PlanEdge[] = [];
  /** What it left out that did not read: said with version 5 to 6's. */
  const said: string[] = [];
  const linking = (item: string, self: number) =>
    raw.find(
      (one) =>
        num(one["id"]) !== self &&
        !isRecord(one["done"]) &&
        list(one["links"]).some(
          (link) =>
            typeof link === "string" &&
            gateItemRef(link).toLowerCase() === gateItemRef(item).toLowerCase(),
        ),
    );
  const tasks = raw.map((one) => {
    const { status, waitNote, checkAt, until, wakeMet, ...rest } =
      one as Record<string, unknown>;
    const id = num(one["id"]);
    const open = !isRecord(one["done"]);
    if (
      id === undefined ||
      !open ||
      status !== "waiting" ||
      wakeMet !== undefined
    )
      return { ...rest, rev: 1 };
    const conditions: GateCondition[] = [];
    for (const condition of list(until)) {
      if (isRecord(condition) && condition["kind"] === "task-done") {
        const after = num(condition["task"]);
        if (after === undefined || !ids.has(after) || after === id) continue;
        const edge: PlanEdge = {
          from: `t${String(after)}` as NodeRef,
          to: `t${String(id)}` as NodeRef,
        };
        if (closesCycle(edges, edge)) continue;
        edges.push(edge);
        continue;
      }
      // A one-outcome kind is `changed:` now, as version 5 to 6 has it.
      const read = conditionFrom(
        isRecord(condition) &&
          (OLD_ITEM_KINDS as readonly unknown[]).includes(condition["kind"])
          ? { kind: "changed", item: condition["item"] }
          : condition,
      );
      if (read !== undefined) conditions.push(read);
      else
        said.push(
          `%${String(id)}'s wait condition that did not read was left out: ${JSON.stringify(condition)}.`,
        );
    }
    const at = num(checkAt);
    if (at !== undefined) conditions.push({ kind: "time", at });
    const note = str(waitNote)?.trim();
    if (conditions.length === 0 && note !== undefined && note !== "")
      conditions.push({ kind: "external", what: note.slice(0, 500) });
    if (conditions.length === 0) return { ...rest, rev: 1 };
    const item = conditions.find(
      (condition): condition is GateCondition & { item: string } =>
        "item" in condition,
    );
    const by: Satisfier = conditions.every(
      (condition) => condition.kind === "time",
    )
      ? { kind: "clock" }
      : item !== undefined
        ? (() => {
            const task = linking(item.item, id);
            return task === undefined
              ? {
                  kind: "party" as const,
                  name: `owner of ${gateItemRef(item.item)}`,
                }
              : { kind: "task" as const, task: num(task["id"])! };
          })()
        : { kind: "party", name: "unknown" };
    // A party satisfier is a guess, and its note says so
    // (`withGuessedSatisfier`): the clock and a linking task are not.
    const gate: Gate = {
      id: gates.length + 1,
      conditions: conditions.slice(0, 8),
      by,
      ...(by.kind === "party"
        ? { note: withGuessedSatisfier(note) }
        : note === undefined || note === ""
          ? {}
          : { note: note.slice(0, 500) }),
      createdAt: num(one["updatedAt"]) ?? num(one["createdAt"]) ?? 0,
    };
    gates.push(gate);
    edges.push({
      from: `g${String(gate.id)}` as NodeRef,
      to: `t${String(id)}` as NodeRef,
    });
    return { ...rest, rev: 1 };
  });
  // Then version 2 to 3 to 4 to 5 to 6, on what this made: its tasks'
  // notices and events become the ledger's rows.
  const v5 = migrateTasksV4(
    migrateTasksV3(
      migrateTasksV2({
        ...value,
        tasks,
        gates,
        nextGate: gates.length + 1,
        edges,
      }),
    ),
    now,
  );
  const v6 = migrateTasksV5(v5, now);
  return {
    file: v6.file,
    gates: gates.length,
    edges: edges.length,
    said: [...said, ...v6.said],
  };
}

/**
 * Priorities for the open tasks that have none, in `queue` order (a
 * version-5 file's run-queue list, then by id): below every one that has
 * a value. The tasks that have one keep it.
 */
export function withPriorities<T extends Prioritized>(
  tasks: readonly T[],
  queue: readonly number[],
): T[] {
  const missing = tasks.filter(
    (one) => one.done === undefined && one.priority === undefined,
  );
  if (missing.length === 0) return [...tasks];
  const place = new Map(queue.map((id, at) => [id, at]));
  missing.sort(
    (a, b) =>
      (place.get(a.id) ?? queue.length) - (place.get(b.id) ?? queue.length) ||
      a.id - b.id,
  );
  const values = tasks
    .filter((one) => one.done === undefined && one.priority !== undefined)
    .map((one) => one.priority!);
  let next =
    values.length === 0 ? missing.length : Math.floor(Math.min(...values)) - 1;
  const given = new Map<number, number>();
  for (const one of missing) given.set(one.id, next--);
  return tasks.map((one) =>
    given.has(one.id) ? { ...one, priority: given.get(one.id)! } : one,
  );
}

/** Whether `edge` closes a cycle among `edges`. */
function closesCycle(edges: readonly PlanEdge[], edge: PlanEdge): boolean {
  const seen = new Set<string>([edge.to]);
  const queue: string[] = [edge.to];
  while (queue.length > 0) {
    const at = queue.shift()!;
    if (at === edge.from) return true;
    for (const one of edges)
      if (one.from === at && !seen.has(one.to)) {
        seen.add(one.to);
        queue.push(one.to);
      }
  }
  return false;
}

/**
 * Version 2 → 3 (`TASKS_FILE_VERSION`): the ledger (`model/standing.ts`).
 * What DevHub told the leader about a task was the task's own (`notices`,
 * each with its `turns`), and so was what it told the task's member
 * (`events`: a `key`, `delivered` once taken); each is one row of the
 * file's `standings` now, about the task (`task N`) — a notice's `turns`
 * its `given`, an event's kind and marks its key's first word and the
 * rest, given once delivered. A done task's go with it when the store
 * writes the file (`withoutClosedRows`). A stored one that does not read is carried as it is,
 * about its task, for the load to say (`unparsedStandings`): never dropped
 * in silence. JSON in, JSON out.
 */
export function migrateTasksV2(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const standings: unknown[] = [...list(value["standings"])];
  const tasks = list(value["tasks"]).map((one) => {
    if (!isRecord(one)) return one;
    const { notices, events, ...rest } = one;
    const subject = `task ${String(one["id"])}`;
    const each = (stored: unknown): readonly unknown[] =>
      stored === undefined ? [] : Array.isArray(stored) ? stored : [stored];
    for (const notice of each(notices)) {
      if (!isRecord(notice)) {
        standings.push({ subject, stored: notice });
        continue;
      }
      const { turns, ...kept } = notice;
      standings.push(
        typeof turns === "number"
          ? { subject, ...kept, given: turns }
          : { subject, ...notice },
      );
    }
    for (const event of each(events)) {
      const key = isRecord(event) ? event["key"] : undefined;
      if (!isRecord(event) || typeof key !== "string") {
        // Carried with its task, for the load to say what it was about.
        standings.push(
          isRecord(event) ? { subject, ...event } : { subject, stored: event },
        );
        continue;
      }
      const { key: _key, delivered, ...kept } = event;
      const at = key.indexOf(" ");
      standings.push({
        subject,
        kind: at < 0 ? key : key.slice(0, at),
        marks: at < 0 ? "" : key.slice(at + 1),
        ...kept,
        given: typeof delivered === "number" ? 1 : 0,
      });
    }
    return rest;
  });
  return {
    ...value,
    version: 3,
    tasks,
    ...(standings.length === 0 ? {} : { standings }),
  };
}

/**
 * Version 3 → 4 (`TASKS_FILE_VERSION`): prompts and alarms are rows of the
 * ledger to the person (`docs/orchestrator.md`, "The board: what waits on
 * the person"), not escalations, and DevHub raises none. An escalation
 * DevHub raised of its own (`origin: "devhub"`, a `rule` from before
 * `origin`, or a member's or the leader's of a kind no report is, which
 * version 3 read as DevHub's: `devhubRaised`) still pending becomes its
 * row, keeping its number on the board (`board`); one closed goes, as the
 * store lets no closed one of DevHub's stay:
 *
 * - the unread cards' bug (`devhub_bug github-unread linked-cards`): the
 *   `github_unread` row it was raised with; with none, it is dropped and
 *   found again at the next pass.
 * - a notice's bug, or the member's question it forwarded (the row's
 *   `raised`): the row itself, on the board under its number, its
 *   `raised` gone.
 * - a CLI's permission prompt: its `permission` row; a member's question
 *   the leader forwarded: the task's `question` row of it, or one made.
 *   The next pass keeps it while the prompt is there.
 * - any other DevHub bug: its `devhub_bug` row, about the task it was on
 *   (where it was put is all the file says: a task DevHub chose for want
 *   of one stays its subject), marked by its kind and subject — a kind or
 *   rule this DevHub does not know too (`unknown-rule …`).
 * - no usable profile (`no_profile`): dropped — the fork pool's hold, not
 *   the file, says whether it stands, and a new start holds nothing. So
 *   is a rule kind once held for the leader: a notice now.
 *
 * Any `raised` left names no escalation: it goes. A task's one answer
 * waiting for the leader (`escalationAnswer`) is the first of its list
 * (`escalationAnswers`), which keeps every answer until the leader took
 * it. JSON in, JSON out.
 */
export function migrateTasksV3(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const standings = list(value["standings"]).map((one) => one);
  /** The row `found` picks, as `change` makes it; false: none. */
  const update = (
    found: (row: Record<string, unknown>) => boolean,
    change: (row: Record<string, unknown>) => Record<string, unknown>,
  ): boolean => {
    const at = standings.findIndex((row) => isRecord(row) && found(row));
    if (at < 0) return false;
    standings[at] = change(standings[at] as Record<string, unknown>);
    return true;
  };
  const onBoard =
    (id: unknown) =>
    ({ raised: _raised, ...row }: Record<string, unknown>) => ({
      ...row,
      board: id,
    });
  const escalations = list(value["escalations"]).filter((one) => {
    const raised = isRecord(one) ? devhubRaised(one) : undefined;
    if (raised === undefined) return true;
    const stored = one as Record<string, unknown>;
    if (stored["answer"] !== undefined || stored["withdrawn"] !== undefined)
      return false;
    const id = stored["id"];
    const subject = `task ${String(stored["taskId"])}`;
    const question = isRecord(stored["question"]) ? stored["question"] : {};
    const text = [
      String(stored["title"] ?? ""),
      "",
      String(question["markdown"] ?? ""),
    ].join("\n");
    const at = stored["createdAt"];
    if (raised === "gone") return false;
    if (raised.kind === "permission") {
      standings.push({
        subject,
        kind: "permission",
        marks: `agent=${raised.agentId} request=${raised.requestId}`,
        text,
        at,
        given: 1,
        board: id,
      });
      return false;
    }
    // A member's question forwarded: the question's row on the board.
    if (raised.kind !== "bug") {
      const marks = `member_question agent=${raised.agentId} request=${raised.requestId}`;
      if (
        !update(
          (row) =>
            row["raised"] === id ||
            (row["subject"] === subject &&
              row["kind"] === "question" &&
              row["marks"] === marks),
          onBoard(id),
        )
      )
        standings.push({
          subject,
          kind: "question",
          marks,
          text,
          at,
          given: 0,
          board: id,
        });
      return false;
    }
    if (raised.subject === "github-unread linked-cards") {
      update((row) => row["kind"] === "github_unread", onBoard(id));
      return false;
    }
    // A notice's bug: the notice row itself, turned to the person.
    if (update((row) => row["raised"] === id, onBoard(id))) return false;
    standings.push({
      subject,
      kind: "devhub_bug",
      marks: raised.subject ?? `unknown !${String(id)}`,
      text,
      at,
      given: 1,
      board: id,
    });
    return false;
  });
  // Every escalation `raised` named was DevHub's: none is left.
  for (const [at, row] of standings.entries())
    if (isRecord(row) && row["raised"] !== undefined) {
      const { raised: _raised, ...rest } = row;
      standings[at] = rest;
    }
  const tasks = list(value["tasks"]).map((one) => {
    if (!isRecord(one) || !("escalationAnswer" in one)) return one;
    const { escalationAnswer: answer, ...task } = one;
    return answer === undefined
      ? task
      : { ...task, escalationAnswers: [answer] };
  });
  return {
    ...value,
    version: 4,
    ...(value["tasks"] === undefined ? {} : { tasks }),
    escalations,
    ...(standings.length === 0 ? {} : { standings }),
  };
}

/**
 * Version 4 → 5 (`TASKS_FILE_VERSION`): what DevHub kept for the main
 * leader in lists of their own is rows of the ledger, one-offs said once
 * and gone (`withOneOffs`): a gate it took off (`gateNotices`) a
 * `gate_removed` row each, what it changed of a task's links
 * (`linkNotices`, and `issueSplits` from before them) a `links_changed`
 * row each, kept as at `now`. JSON in, JSON out.
 */
export function migrateTasksV4(
  value: Record<string, unknown>,
  now: number,
): Record<string, unknown> {
  const strings = (raw: unknown) =>
    Array.isArray(raw)
      ? raw.filter((one): one is string => typeof one === "string")
      : [];
  const { gateNotices, linkNotices, issueSplits, ...rest } = value;
  const rows = [
    ...strings(gateNotices).map((text) => ({
      subject: "devhub",
      kind: "gate_removed",
      marks: text,
      text,
      at: now,
      given: 0,
    })),
    ...[...strings(linkNotices), ...strings(issueSplits)].map((text) => ({
      subject: "devhub",
      kind: "links_changed",
      marks: text,
      text,
      at: now,
      given: 0,
    })),
  ];
  const standings = [...list(value["standings"]), ...rows];
  return {
    ...rest,
    version: 5,
    ...(standings.length === 0 ? {} : { standings }),
  };
}

/** What a stored escalation DevHub raised of its own was (`devhubRaised`). */
type DevhubRaised =
  | {
      readonly kind: "permission" | "question";
      readonly agentId: string;
      readonly requestId: string;
    }
  | { readonly kind: "bug"; readonly subject?: string };

/** The rule kinds that were held for the leader: notices now. */
const OLD_LEADER_KINDS = new Set([
  "stalled",
  "wait_unrecorded",
  "gate_overdue",
  "deadline_passed",
  "workflow_unmatched",
  "unmanaged",
  "direct_talk",
  "start_failed",
  "ladder",
  "task-needs-handling",
  "unmanage",
]);

/**
 * What stored escalation `one` was, when DevHub raised it of its own
 * (`origin: "devhub"`, or a `rule` from before `origin`); `gone`: one
 * with no row now (no usable profile, a rule kind once held for the
 * leader, a deadline's with no rule); undefined: not DevHub's — a report,
 * or the person's direct talk (`direct-mode agent=…`), which the reader
 * makes the agent's `directTalk` (`model/tasks.ts`).
 */
function devhubRaised(
  one: Record<string, unknown>,
): DevhubRaised | "gone" | undefined {
  const prompt = isRecord(one["prompt"]) ? one["prompt"] : undefined;
  const subject =
    typeof one["subject"] === "string" && one["subject"] !== ""
      ? one["subject"]
      : undefined;
  // A member's or the leader's of a kind no report is: version 3 read it
  // as DevHub's (a rule kind held for the leader dropped, any other the
  // DevHub bug it is), so it is DevHub's here too.
  const kind = String(one["kind"]);
  if (
    one["origin"] === "devhub" ||
    ((one["origin"] === "member" || one["origin"] === "leader") &&
      typeof one["kind"] === "string" &&
      !OLD_ESCALATION_KINDS.includes(kind))
  ) {
    if (
      (kind === "permission" || kind === "member_question") &&
      typeof prompt?.["agentId"] === "string" &&
      typeof prompt["requestId"] === "string"
    )
      return {
        kind: kind === "permission" ? "permission" : "question",
        agentId: prompt["agentId"],
        requestId: prompt["requestId"],
      };
    if (kind === "devhub_bug")
      return subject === undefined ? { kind: "bug" } : { kind: "bug", subject };
    if (kind === "no_profile" || OLD_LEADER_KINDS.has(kind)) return "gone";
    return { kind: "bug", subject: `unknown-rule ${kind}` };
  }
  if (one["origin"] !== undefined) return undefined;
  const rule = typeof one["rule"] === "string" ? one["rule"] : "";
  if (one["byDevhub"] !== true && rule === "") return undefined;
  if (/^direct-mode agent=\S+$/u.test(rule)) return undefined;
  // A deadline's escalation was DevHub's with no rule.
  if (rule === "" || rule === "purposes-exhausted") return "gone";
  const asked = /^(permission|question) agent=(\S+) request=(.+)$/u.exec(rule);
  if (asked !== null)
    return {
      kind: asked[1] === "permission" ? "permission" : "question",
      agentId: asked[2]!,
      requestId: asked[3]!,
    };
  const bug = /^devhub-bug (.+)$/u.exec(rule);
  if (bug !== null) return { kind: "bug", subject: bug[1]! };
  if (OLD_LEADER_KINDS.has(rule.split(" ")[0]!)) return "gone";
  // Not one this DevHub knows: kept, as the DevHub bug it is, never
  // dropped or guessed.
  return { kind: "bug", subject: `unknown-rule ${rule}` };
}

/** The note an escalation from before the kinds is withdrawn with (`migrateTasksV5`). */
export const KINDS_CHANGED_NOTE =
  "エスカレーションの種類が変わったので取り下げ: まだ要るなら escalation new --task <タスク> --title '<題>' --body - で新しく上げ直す (工程の承認なら --step <工程> を付ける。DevHub の不具合なら trouble new)";

/** The title a DevHub request was raised with before the kinds. */
const OLD_REQUEST_PREFIX = "DevHub への要望:";

/**
 * The class a report was released as before the kinds (or a mark from
 * before the class: `review`, `secret`, a DevHub request's title).
 */
function oldClassOf(value: Record<string, unknown>): string | undefined {
  if (typeof value["class"] === "string") return value["class"];
  if (value["review"] === true) return "approval";
  if (value["secret"] === true) return "secret";
  if (
    typeof value["title"] === "string" &&
    value["title"].trim().startsWith(OLD_REQUEST_PREFIX) &&
    value["byDevhub"] !== true &&
    !isRecord(value["screening"]) &&
    !isRecord(value["screened"])
  )
    return "devhub_request";
  return undefined;
}

/** An old approval's 承認 (and its 完了 before that), as 「すすめてよい」 now. */
function proceedOption(option: unknown): unknown {
  return option === "承認" || option === "完了" ? "すすめてよい" : option;
}

/**
 * A stored escalation with its origin and kind. One from before the kinds
 * gets them by the class it was released as: an approval is a `proceed`
 * (its 承認 or 完了 「すすめてよい」), a secret `blocked_by_mechanism`, a
 * DevHub request `devhub_bug`; a question, a report with no class and an
 * approval sent back are withdrawn (`KINDS_CHANGED_NOTE`: raised again
 * with a kind), their screening with them. One with both is as it was.
 */
function withKind(value: Record<string, unknown>): Record<string, unknown> {
  const kinded =
    value["origin"] !== undefined && value["kind"] !== undefined
      ? value
      : classified(value);
  if (kinded["kind"] !== "proceed") return kinded;
  const question = isRecord(kinded["question"])
    ? kinded["question"]
    : undefined;
  const recommendation = isRecord(kinded["recommendation"])
    ? kinded["recommendation"]
    : undefined;
  return {
    ...kinded,
    ...(question !== undefined && Array.isArray(question["options"])
      ? {
          question: {
            ...question,
            options: question["options"].map(proceedOption),
          },
        }
      : {}),
    ...(recommendation !== undefined && recommendation["option"] !== undefined
      ? {
          recommendation: {
            ...recommendation,
            option: proceedOption(recommendation["option"]),
          },
        }
      : {}),
  };
}

/** An escalation from before the kinds, given them (`withKind`). */
function classified(value: Record<string, unknown>): Record<string, unknown> {
  const was = oldClassOf(value);
  const origin =
    value["origin"] ??
    (was === "devhub_request" &&
    !isRecord(value["screened"]) &&
    !isRecord(value["screening"])
      ? "leader"
      : "member");
  const sentBack = isRecord(value["returned"]);
  const kind =
    was === "secret"
      ? "blocked_by_mechanism"
      : was === "devhub_request"
        ? "devhub_bug"
        : "proceed";
  const withdraw =
    (was === "approval" && sentBack) ||
    (kind === "proceed" && was !== "approval");
  const { class: _class, review: _review, secret: _secret, ...rest } = value;
  const { screening: _screening, ...unscreened } = rest;
  return {
    ...(withdraw ? unscreened : rest),
    origin,
    kind,
    ...(withdraw &&
    value["answer"] === undefined &&
    value["withdrawn"] === undefined
      ? { withdrawn: { at: value["createdAt"], note: KINDS_CHANGED_NOTE } }
      : {}),
  };
}

/**
 * A task's answer for the leader as version 5 kept it — the leader turn's
 * event made at the answer, `human.answered` before the person's types
 * were `person.*` — as the facts version 6 keeps (`EscalationAnswer`);
 * undefined: it does not read.
 */
function answerFacts(one: unknown): EscalationAnswer | undefined {
  if (!isRecord(one) || !isRecord(one["event"])) return undefined;
  const event = one["event"];
  if (event["type"] !== "person.answered" && event["type"] !== "human.answered")
    return undefined;
  const accepted = isRecord(event["accepted"]) ? event["accepted"] : undefined;
  return answerFrom({
    escalation: one["escalation"],
    at: one["at"],
    title: event["title"],
    ...(typeof event["contact"] === "string"
      ? { contact: event["contact"] }
      : {}),
    answers: event["answers"] ?? [],
    // What DevHub carried out of it itself (`executed`) and the gates it
    // released are gone from the event: the recommendation is what is.
    ...(accepted === undefined
      ? {}
      : { accepted: { recommendation: accepted["recommendation"] } }),
    ...(event["premiseMoved"] === undefined
      ? {}
      : { premiseMoved: event["premiseMoved"] }),
    ...(event["others"] === undefined ? {} : { others: event["others"] }),
    ...(event["othersFollow"] === true ? { othersFollow: true } : {}),
  });
}

/** The stored gates with a `lane-left:` condition (gone: deleted). */
function laneGates(
  file: Record<string, unknown>,
): { readonly id: number; readonly tasks: readonly number[] }[] {
  return list(file["gates"])
    .filter(isRecord)
    .flatMap((gate) => {
      const id = gate["id"];
      const conditions = list(gate["conditions"]);
      // Only lane-left: — the gate goes; beside others, only the lane
      // condition goes (`planV6` says so).
      if (
        typeof id !== "number" ||
        conditions.length === 0 ||
        !conditions.every((one) => isRecord(one) && one["kind"] === "lane-left")
      )
        return [];
      const tasks = list(file["edges"])
        .filter(isRecord)
        .flatMap((edge) => {
          const to = /^t(\d+)$/u.exec(String(edge["to"]));
          return edge["from"] === `g${String(id)}` && to !== null
            ? [Number(to[1])]
            : [];
        });
      return [{ id, tasks }];
    });
}

/**
 * The gates and edges of a version-5 file as version 6 reads them, which
 * refuses one that does not read (`tasksFromJson`): what the reader of
 * version 5 read past, once, and said. A condition of an item kind from
 * before `changed:` (`OLD_ITEM_KINDS`) is `changed:` now; a `lane-left:`
 * condition goes (`laneGates` says its gate); any other that does not
 * read is left out and said, and a gate left with none goes. An edge that
 * does not read, or names a node not there, is left out — said, but for
 * one to a gate `lane-left:` took.
 */
function planV6(
  value: Record<string, unknown>,
  tasks: readonly unknown[],
  said: string[],
): { gates?: unknown[]; edges?: unknown[] } {
  const lanes = new Set(laneGates(value).map((one) => one.id));
  const gates = list(value["gates"]).flatMap(
    (gate): Record<string, unknown>[] => {
      if (!isRecord(gate)) {
        said.push(
          `a gate that did not read was left out: ${JSON.stringify(gate)}.`,
        );
        return [];
      }
      const conditions = list(gate["conditions"]).flatMap((one) => {
        if (isRecord(one) && one["kind"] === "lane-left") {
          if (!lanes.has(num(gate["id"]) ?? -1))
            said.push(
              `gate=${String(gate["id"])}'s lane-left: condition was left out (the kind is gone); its other conditions stand.`,
            );
          return [];
        }
        if (
          isRecord(one) &&
          (OLD_ITEM_KINDS as readonly unknown[]).includes(one["kind"])
        )
          return [{ kind: "changed", item: one["item"] }];
        if (conditionFrom(one) !== undefined) return [one];
        said.push(
          `gate=${String(gate["id"])}'s condition that did not read was left out: ${JSON.stringify(one)}.`,
        );
        return [];
      });
      const next = { ...gate, conditions };
      if (gateFrom(next) !== undefined) return [next];
      if (!lanes.has(num(gate["id"]) ?? -1))
        said.push(
          `a gate that did not read (or had no condition left) was left out: ${JSON.stringify(gate)}.`,
        );
      return [];
    },
  );
  const gateIds = new Set(gates.map((one) => one["id"]));
  const taskIds = new Set(
    tasks.flatMap((one) => (isRecord(one) ? [one["id"]] : [])),
  );
  const there = (ref: NodeRef) =>
    ref.startsWith("t")
      ? taskIds.has(Number(ref.slice(1)))
      : gateIds.has(Number(ref.slice(1)));
  const edges = list(value["edges"]).filter((one) => {
    const edge = edgeFrom(one);
    if (edge !== undefined && there(edge.from) && there(edge.to)) return true;
    const lane =
      edge !== undefined &&
      [edge.from, edge.to].some(
        (ref) => ref.startsWith("g") && lanes.has(Number(ref.slice(1))),
      );
    if (!lane)
      said.push(
        `an edge that ${edge === undefined ? "did not read" : "named a node not there"} was left out: ${JSON.stringify(one)}.`,
      );
    return false;
  });
  return {
    ...(value["gates"] === undefined ? {} : { gates }),
    ...(value["edges"] === undefined ? {} : { edges }),
  };
}

/**
 * Version 5 → 6 (`TASKS_FILE_VERSION`): what the reader took from older
 * shapes on every load is converted here, once, and the reader reads only
 * what is kept now.
 *
 * - **The person's answers for the leader** are facts (`EscalationAnswer`),
 *   not the event made at the answer: `human.answered` and
 *   `person.answered` alike. One that does not read is said, never lost
 *   in silence.
 * - **The person's direct talk** kept as an escalation (`direct-mode
 *   agent=…`): an open one is that agent's `directTalk` on its open task,
 *   and none is kept as an escalation.
 * - **The run-queue list** (`queue`): the order of the open tasks that
 *   have no priority (`withPriorities`), then dropped.
 * - **An escalation from before the kinds** gets its origin and kind
 *   (`withKind`); **one from before the contact agent** the task's most
 *   recently active agent (`latestAgentOf`).
 * - **A gate kept met** (`satisfied`) is deleted, its record on the tasks
 *   after it (`withGateMet`); then every empty gate (`withoutEmptyGates`)
 *   and every lane gate (`lane-left:`, a `gate_removed` row each).
 * - **Links kept the old way**: one controlling Issue per task
 *   (`withOneIssuePerTask`).
 * - **A gate past its time** was a row about each task it held (`task N`,
 *   marks `g<gate> …`): those rows go — the time it was expected by, the
 *   row's marks now, is the plan's to read, and the first pass says each
 *   gate still past it once, about the gate (`gate N`).
 *
 * `said`: a line per thing converted that was not as kept, for the log.
 */
export function migrateTasksV5(
  value: Record<string, unknown>,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  const said: string[] = [];
  // The person's direct talk, by agent: open since when.
  const talk = new Map<string, number>();
  const escalations = list(value["escalations"]).flatMap((one) => {
    if (!isRecord(one)) return [one];
    const direct =
      typeof one["rule"] === "string"
        ? /^direct-mode agent=(\S+)$/u.exec(one["rule"])
        : null;
    if (direct === null) return [withKind(one)];
    if (one["answer"] === undefined && one["withdrawn"] === undefined)
      talk.set(direct[1]!, num(one["createdAt"]) ?? 0);
    return [];
  });
  const tasks = list(value["tasks"]).map((one) => {
    if (!isRecord(one) || one["escalationAnswers"] === undefined) return one;
    const { escalationAnswers: kept, ...task } = one;
    if (isRecord(task["done"])) return task;
    const answers = list(kept).flatMap((answer) => {
      const read = answerFacts(answer);
      if (read !== undefined) return [read];
      said.push(
        `%${String(one["id"])}'s answer for the leader did not read and was left out: ${JSON.stringify(answer)}.`,
      );
      return [];
    });
    return answers.length === 0
      ? task
      : { ...task, escalationAnswers: answers };
  });
  const overdue: string[] = [];
  const standings = list(value["standings"]).filter((row) => {
    if (
      !isRecord(row) ||
      row["kind"] !== "gate_overdue" ||
      !String(row["subject"]).startsWith("task ")
    )
      return true;
    overdue.push(`${String(row["subject"])} (${String(row["marks"])})`);
    return false;
  });
  if (overdue.length > 0)
    said.push(
      `a gate past its time was a row about each task it held: ${overdue.join(", ")} left out; the first pass says each gate still past its time once, about the gate.`,
    );
  // A gate kept met, by id: how and when.
  const met = list(value["gates"])
    .filter(isRecord)
    .flatMap((gate) =>
      isRecord(gate["satisfied"]) &&
      typeof gate["id"] === "number" &&
      typeof gate["satisfied"]["at"] === "number"
        ? [
            {
              id: gate["id"],
              at: gate["satisfied"]["at"],
              how: String(gate["satisfied"]["how"] ?? ""),
            },
          ]
        : [],
    );
  const plan = planV6(value, tasks, said);
  const { queue, ...rest } = value;
  const raw = {
    ...rest,
    version: 6,
    tasks,
    escalations,
    ...(value["standings"] === undefined ? {} : { standings }),
    ...plan,
  };
  const v7 = migrateTasksV6(raw);
  said.push(...v7.said);
  const v8 = migrateTasksV7(v7.value, now);
  said.push(...v8.said);
  let file = v8.file;
  // The direct talk on the agent's open task; the run-queue list's order.
  const legacy = list(queue).filter(
    (one): one is number => typeof one === "number",
  );
  const agentsOf = new Map(file.tasks.map((one) => [one.id, one.agents]));
  file = {
    ...file,
    tasks: withPriorities(
      file.tasks.map((task) =>
        task.done !== undefined
          ? task
          : [...talk].reduce(
              (one, [agentId, since]) => withDirectTalk(one, agentId, since),
              task,
            ),
      ),
      legacy,
    ),
    escalations: file.escalations.map((one) => {
      if (one.agentId !== undefined) return one;
      const agent = latestAgentOf(agentsOf.get(one.taskId) ?? []);
      return agent === undefined ? one : { ...one, agentId: agent };
    }),
  };
  for (const gate of met)
    if (file.gates.some((one) => one.id === gate.id))
      file = withGateMet(file, gate.id, gate.how, gate.at, false);
  file = withoutEmptyGates(file, latestMoment(file));
  const links = withOneIssuePerTask(value, file, now);
  file = links.file;
  said.push(...links.said);
  const lanes = laneGates(value);
  if (lanes.length > 0) {
    file = {
      ...file,
      standings: withOneOffs(
        file.standings ?? [],
        "gate_removed",
        lanes.map(
          (one) =>
            `gate=${String(one.id)} を ${one.tasks.map((task) => `%${String(task)}`).join(", ") || "計画"} から外した: lane-left: は廃止された種類のゲート`,
        ),
        now,
      ),
    };
    said.push(
      `lane gates are gone: ${lanes.map((one) => `gate=${String(one.id)}`).join(", ")} (lane-left:) deleted. A task whose Issue's workflow state is paused waits by itself now, with no gate.`,
    );
  }
  return { file, said };
}

/**
 * The kinds of a version 6 ledger that went to the person after the
 * leader's turns (their `then`), as version 6 had them: frozen here, the
 * ledger of today has no such field.
 */
const V6_TURNED: Readonly<
  Record<
    string,
    {
      readonly title: string;
      readonly limit: number;
      readonly then: "devhub_bug" | "forward";
    }
  >
> = {
  start_member: {
    title: "担当のメンバーがいない",
    limit: 2,
    then: "devhub_bug",
  },
  stalled: { title: "止まっている", limit: 2, then: "devhub_bug" },
  start_failed: { title: "起動に失敗した", limit: 2, then: "devhub_bug" },
  wait_unrecorded: {
    title: "待ちが記録されていない",
    limit: 2,
    then: "devhub_bug",
  },
  workflow_unmatched: {
    title: "ワークフローの工程に当てはまらない",
    limit: 2,
    then: "devhub_bug",
  },
  cleanup_leftovers: {
    title: "完了・外すときの後片付けが worktree に残った作業で止まった",
    limit: 2,
    then: "devhub_bug",
  },
  screening: {
    title: "メンバーのエスカレーションの審査に判定が出ない",
    limit: 2,
    then: "devhub_bug",
  },
  question: {
    title: "メンバーの質問に答えが出ない",
    limit: 2,
    then: "forward",
  },
};

/** The kinds of the ledger's rows that were the person's own before version 7. */
const PERSON_ROWS = new Set([
  "permission",
  "github_unread",
  "devhub_bug",
  "member_silent",
  "no_profile",
  "question_untasked",
]);

/**
 * A row of a version 6 ledger that was on the person's board, as the
 * escalation it is in version 7: its number (`board`), when it reached
 * the board (`at`), its words, and what DevHub raised it on.
 */
function rowEscalation(
  row: Record<string, unknown>,
  withdrawn?: { readonly at: number; readonly note: string },
): Record<string, unknown> {
  const kind = String(row["kind"]);
  const subject = String(row["subject"]);
  const at = num(row["at"]) ?? 0;
  const about = parseSubject(subject);
  const text = String(row["text"] ?? "");
  const turned = V6_TURNED[kind];
  // What 「リトライ」 runs again (`retryable`): a failure, deliveries held
  // for no usable profile.
  const failure = kind === "devhub_bug" || kind === "no_profile";
  const bug = failure || turned?.then === "devhub_bug";
  let title: string;
  let markdown: string;
  if (turned !== undefined && kind !== "question") {
    const about = subject.startsWith("task ")
      ? `%${subject.slice("task ".length)} の `
      : "";
    title = `DevHub の不具合: ${about}${kind} がリーダーの ${String(turned.limit)} 回の番で片づかない`;
    markdown = [
      `DevHub は ${kind} (${turned.title}) をリーダーに ${String(num(row["given"]) ?? 0)} 回知らせたが、条件が続いている。たいていは DevHub の不具合か設計の誤り。`,
      "",
      text,
    ].join("\n");
  } else {
    const [first = "", ...rest] = text.split("\n");
    title = first;
    markdown = rest.join("\n").trim() === "" ? text : rest.join("\n").trim();
  }
  // One line, within the limit: a row's first line could hold anything
  // (a CLI's words), and the version 7 reader refuses a title that is not.
  title = [
    ...title
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/gu, " ")
      .replace(/\s+/gu, " ")
      .trim(),
  ]
    .slice(0, TITLE_LIMIT)
    .join("");
  if (title === "")
    title =
      kind === "github_unread"
        ? "GitHub のカードを読めていない"
        : `DevHub が上げたもの (${kind})`;
  if (markdown.trim() === "")
    markdown =
      kind === "github_unread"
        ? "タスクがリンクするカードを GitHub から読めていなかった。どのカードかは移行前の記録に残っていない: まだ読めなければ DevHub がもう一度上げる。"
        : `移行前の記録 (${kind}、${subject} ${String(row["marks"])}) に本文がない。`;
  if (typeof row["note"] === "string")
    markdown = `${markdown}\n\nリーダーから: ${row["note"]}`;
  const agent =
    about?.kind === "agent"
      ? about.id
      : /(?:^|\s)agent=(\S+)/u.exec(String(row["marks"]))?.[1];
  return {
    id: num(row["board"]),
    ...(about?.kind === "task" ? { taskId: about.id } : {}),
    title,
    question: {
      markdown,
      at,
      ...(bug ? { options: ["リトライ"] } : {}),
    },
    links: [],
    createdAt: at,
    ...(bug
      ? {
          recommendation: {
            text: "リトライ: DevHub が失敗したことをやり直す (通知なら数え直してリーダーにもう一度知らせる)",
            option: "リトライ",
            reversible: true,
          },
        }
      : {}),
    origin: "devhub",
    kind: bug ? "devhub_bug" : "observed",
    ...(agent === undefined ? {} : { agentId: agent }),
    // Unread cards were one alarm keyed by the URLs they listed; in
    // version 7 it is one condition, `cards` (`#observeUnread`), so a
    // standing one is not raised a second time beside it.
    condition: {
      subject,
      kind,
      marks: kind === "github_unread" ? "cards" : String(row["marks"]),
    },
    ...(withdrawn === undefined ? {} : { withdrawn }),
  };
}

/**
 * Version 6 → 7 (`TASKS_FILE_VERSION`): one store for everything that asks
 * the person (`docs/orchestrator.md`, "Escalations"), on the file as
 * parsed. The ledger's rows on the board (a CLI's prompt, DevHub's alarm,
 * a notice turned to the person) become escalations under the same
 * numbers; the past alarms become withdrawn ones; a notice the person
 * answered goes back to the leader (its count starts again). One task
 * shows one (the old board let a report, a prompt and an alarm stand side
 * by side): an agent's keeps the task (it has a contact, and may be in
 * its screening), else the lowest-numbered; DevHub's others go on about no
 * task (their condition names it), said. A row that would not read is
 * left out, said; a title made one line. A report's `workflowState` (its
 * withdrawal on a workflow move) and a withdrawal's `stale` are gone.
 */
export function migrateTasksV6(value: Record<string, unknown>): {
  readonly value: Record<string, unknown>;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const escalations: Record<string, unknown>[] = list(value["escalations"])
    .filter(isRecord)
    .map((one) => {
      const { workflowState: _state, ...rest } = one;
      void _state;
      // How a premise had moved (`withdrawn.stale`) is not kept.
      if (isRecord(rest["withdrawn"])) {
        const { stale: _stale, ...withdrawn } = rest["withdrawn"];
        void _stale;
        return { ...rest, withdrawn };
      }
      return rest;
    });
  // A row of the board that does not make an escalation the version 7
  // reader takes is left out, said: never the whole file for one row.
  const converted = (
    one: Record<string, unknown>,
    what: string,
  ): Record<string, unknown> | undefined => {
    try {
      // On no task it is read as on one: version 7 to 8 gives it its
      // tracking task (`migrateTasksV7`). A `devhub_bug` is read as DevHub's
      // `observed`: version 8 to 9 turns it into a bug report
      // (`migrateTasksV8`), so this reader no longer has its kind.
      escalationFrom(
        {
          ...one,
          taskId: one["taskId"] ?? 1,
          ...(one["kind"] === "devhub_bug" ? { kind: "observed" } : {}),
        },
        what,
      );
      return one;
    } catch (error) {
      said.push(
        `${what} (!${String(one["id"])}) did not make an escalation and was left out: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  };
  const standings: unknown[] = [];
  for (const row of list(value["standings"])) {
    if (!isRecord(row)) {
      standings.push(row);
      continue;
    }
    const board = typeof row["board"] === "number";
    const answered = row["answered"] !== undefined;
    const person = board && PERSON_ROWS.has(String(row["kind"]));
    const { board: _board, answered: _answered, note: _note, ...kept } = row;
    void _board;
    void _answered;
    void _note;
    // A row to the leader or the member stays theirs; answered (on the
    // board or off it since), its count starts again (the person's answer
    // went to the leader).
    if (!person) standings.push(answered ? { ...kept, given: 0 } : kept);
    if (board && !answered) {
      const one = converted(
        rowEscalation(row),
        `the board's ${JSON.stringify(row["kind"])} row`,
      );
      if (one !== undefined) escalations.push(one);
    }
  }
  const ids = new Set(escalations.map((one) => num(one["id"])));
  for (const past of list(value["pastAlarms"])) {
    if (
      !isRecord(past) ||
      !isRecord(past["row"]) ||
      !isRecord(past["withdrawn"])
    )
      continue;
    const row = past["row"];
    const id = num(row["board"]);
    if (id === undefined || ids.has(id)) {
      said.push(
        `a past alarm (${JSON.stringify(row["kind"])} !${String(id)}) shares its number with an escalation kept, and was left out.`,
      );
      continue;
    }
    ids.add(id);
    const one = converted(
      rowEscalation(row, {
        at: num(past["withdrawn"]["at"]) ?? 0,
        note: String(past["withdrawn"]["note"] ?? ""),
      }),
      `a past alarm (${JSON.stringify(row["kind"])})`,
    );
    if (one !== undefined) escalations.push(one);
  }
  // One shown per task: an agent's (no condition: it has a contact, and
  // may be screening) keeps it, else the lowest number. DevHub's others go
  // on about no task, their condition naming the task, their numbers kept;
  // a second agent's (the old board did not allow one) is withdrawn, kept
  // for its raiser to raise again.
  const pending = (one: Record<string, unknown>) =>
    one["answer"] === undefined && one["withdrawn"] === undefined;
  const byId = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    (num(a["id"]) ?? 0) - (num(b["id"]) ?? 0);
  const first = new Map<number, Record<string, unknown>>();
  for (const one of [...escalations].sort(
    (a, b) =>
      Number(a["condition"] !== undefined) -
        Number(b["condition"] !== undefined) || byId(a, b),
  )) {
    const task = num(one["taskId"]);
    if (task !== undefined && pending(one) && !first.has(task))
      first.set(task, one);
  }
  const out: Record<string, unknown>[] = [];
  for (const one of [...escalations].sort(byId)) {
    const task = num(one["taskId"]);
    const keeper = task === undefined ? undefined : first.get(task);
    if (task === undefined || !pending(one) || keeper === one || !keeper) {
      out.push(one);
      continue;
    }
    if (one["condition"] !== undefined) {
      const { taskId: _taskId, ...untasked } = one;
      void _taskId;
      out.push(untasked);
      said.push(
        `%${String(task)} had more than one escalation pending: DevHub's !${String(one["id"])} goes on about no task beside !${String(keeper["id"])} (one shown per task).`,
      );
      continue;
    }
    const { screening: _screening, draft: _draft, ...rest } = one;
    void _screening;
    void _draft;
    out.push({
      ...rest,
      withdrawn: {
        at: num(one["createdAt"]) ?? 0,
        note: `移行: %${String(task)} には !${String(keeper["id"])} が出ている (タスクに 1 件)。まだ要るなら escalation reraise ${String(one["id"])}`,
      },
    });
    said.push(
      `%${String(task)} had two agents' escalations pending: !${String(one["id"])} is withdrawn beside !${String(keeper["id"])} (one shown per task), kept for its raiser to raise again.`,
    );
  }
  const { pastAlarms: _past, ...rest } = value;
  void _past;
  return {
    value: {
      ...rest,
      version: 7,
      escalations: out,
      ...(value["standings"] === undefined ? {} : { standings }),
    },
    said,
  };
}

/** What reading the tasks file came to (`readTasksFile`). */
export interface TasksFileRead {
  readonly file: TasksFile;
  /**
   * Where the file as read is copied before the converted one is written:
   * a version conversion ran, or something was dropped from a file of this
   * version. Undefined: no copy is owed.
   */
  readonly aside?: string;
  /**
   * A line for the log per thing converted or dropped. Empty: the file is
   * as the store wrote it, and nothing is written.
   */
  readonly said: readonly string[];
}

/**
 * The tasks file at `path` (its JSON, `parsed`), as this DevHub keeps it.
 * The one entry point: the store reads what this returns and knows no
 * version but its own.
 *
 * First what only a conversion or an older build wrote, whatever the
 * file's version (`withoutLeftovers`): re-read once, each thing said.
 * Then the file's version converted to the current one
 * (`convertedToCurrent`), each step on what the one before made.
 *
 * What cannot be re-read without GitHub starts empty, and each thing
 * dropped is a line of `said` of its own. A version this DevHub does not
 * read is refused by the reader (`tasksFromJson`), whole.
 */
export function readTasksFile(
  parsed: unknown,
  path: string,
  now: number,
): TasksFileRead {
  if (!isRecord(parsed)) return { file: tasksFromJson(parsed), said: [] };
  const leftovers = withoutLeftovers(parsed);
  const read = convertedToCurrent(leftovers.value, path, now);
  // A member's stop raised as an escalation before a stop was a trouble
  // (`RETIRED_STOP_CONDITIONS`): withdrawn, said; the pass raises the stop
  // as a trouble if it still reads.
  const stops = retireStopEscalations(read.file, now);
  // A step's approval held for screening, stored before it went straight
  // to the master (`screenedKind`): on the board, as one raised now is.
  const unscreened = unscreenApprovals(stops.file, now);
  // The leader's own drafts (an outside caller's among them), stored
  // before every agent's escalation was screened on its way up
  // (`screenedKind`, statiolake/project-items#371): held for screening
  // when shown, as one raised now is.
  const leaders = screenLeaderDrafts(unscreened.file);
  const converted = {
    ...read,
    file: leaders.file,
    said: [...read.said, ...stops.said, ...unscreened.said, ...leaders.said],
  };
  // A task holding two things standing (an escalation and a trouble,
  // or two escalations: stored before the owner's ruling,
  // `model/forMaster.ts`): the precedence applied, said once.
  const precedence = applyPrecedence(converted.file, now);
  const file =
    leftovers.notices.length === 0
      ? precedence.file
      : {
          ...precedence.file,
          standings: withOneOffs(
            precedence.file.standings ?? [],
            "links_changed",
            leftovers.notices,
            now,
          ),
        };
  const said = [...leftovers.said, ...converted.said, ...precedence.said];
  // Something dropped or changed in a file of this version: the file as
  // read is copied aside first, as a version conversion's is.
  const aside =
    converted.aside ??
    (leftovers.said.length > 0 ||
    unscreened.said.length > 0 ||
    precedence.said.length > 0
      ? `${path}.v${String(leftovers.value["version"])}.migrated`
      : undefined);
  return { file, ...(aside === undefined ? {} : { aside }), said };
}

/**
 * `file` with each escalation DevHub raised on a member's stop before a
 * stop was a bug report (`RETIRED_STOP_CONDITIONS`: its kind read as a
 * `question`, `retiredKind`) withdrawn while open, each said: a stop is a
 * bug report now, raised by the pass while it still reads (`stopKey`).
 */
function retireStopEscalations(
  file: TasksFile,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  const said: string[] = [];
  const escalations = file.escalations.map((one) => {
    if (
      one.condition === undefined ||
      !RETIRED_STOP_CONDITIONS.includes(one.condition.kind) ||
      !(isPending(one) || isDraft(one))
    )
      return one;
    said.push(
      `!${String(one.id)}「${one.title}」 on %${String(one.taskId)} (a member's stop, ${one.condition.kind}) was withdrawn: a member's stop is a trouble now, raised again by the pass while the stop still reads.`,
    );
    return withdrawEscalation(one, RETIRED_STOP_NOTE, now);
  });
  return said.length === 0
    ? { file, said }
    : { file: { ...file, escalations }, said };
}

/**
 * `file` with each escalation held for screening whose kind is never
 * screened now (`screenedKind`: a step's approval, statiolake/project-items#349)
 * put on the board as one raised now is (`onTheBoard`): its screening and
 * the screener's verdict dropped, its kind's buttons, its premise taken
 * now — the task's substance; no pull request head, which only GitHub
 * gives, so a head that moves does not make 「すすめてよい」 stale. Each said.
 */
function unscreenApprovals(
  file: TasksFile,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  const said: string[] = [];
  const escalations = file.escalations.map((one) => {
    if (one.screening === undefined || screenedKind(one.kind)) return one;
    said.push(
      `!${String(one.id)}「${one.title}」 on %${String(one.taskId)} (a step's approval held for screening) was put on the board: a step's approval goes straight to the master now; its premise is the task's as read now, without its pull request's head.`,
    );
    const {
      screening: _screening,
      screener: _screener,
      premise: _premise,
      ...rest
    } = one;
    void _screening;
    void _screener;
    void _premise;
    return onTheBoard(file, rest, now);
  });
  return said.length === 0
    ? { file, said }
    : { file: { ...file, escalations }, said };
}

/**
 * `file` with each of the leader's drafts never shown yet (not held: a held
 * one was on the board, or past its screening, before) of a kind screened
 * now (`screenedKind`) and not held for screening marked so
 * (`Escalation.screening`): shown, the screener reads it on its way to the
 * master, as one raised now. DevHub's (a condition) are no agent's. Each said.
 */
function screenLeaderDrafts(file: TasksFile): {
  readonly file: TasksFile;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const escalations = file.escalations.map((one) => {
    if (
      one.origin !== "leader" ||
      one.condition !== undefined ||
      one.draft === undefined ||
      one.draft.held !== undefined ||
      one.screening !== undefined ||
      escalationState(one) !== "draft" ||
      !screenedKind(one.kind)
    )
      return one;
    said.push(
      `!${String(one.id)}「${one.title}」 on %${String(one.taskId)} (the leader's draft) is held for screening once shown: every agent's escalation is screened on its way up now.`,
    );
    return { ...one, screening: { by: one.draft.by ?? OUTSIDE_RAISER } };
  });
  return said.length === 0
    ? { file, said }
    : { file: { ...file, escalations }, said };
}

/**
 * The escalation kinds the older conversions below knew (frozen: what a
 * stored kind outside them was then read as is theirs to say).
 */
const OLD_ESCALATION_KINDS: readonly string[] = [
  "proceed",
  "blocked_by_mechanism",
  "suppress_event",
  "done",
  "observed",
  "usage_limit",
  "sign_in",
  "member_failed",
  "browser_handover",
];

/** The file's version, converted to the current one (`readTasksFile`). */
function convertedToCurrent(
  value: Record<string, unknown>,
  path: string,
  now: number,
): TasksFileRead {
  const version = value["version"];
  if (version === 1) {
    const converted = migrateTasksV1(value, now);
    const aside = `${path}.v1.migrated`;
    return {
      file: converted.file,
      aside,
      said: [
        `the tasks file was converted to the plan and the ledger (version 11): no stored status, ${String(converted.gates)} gates and ${String(converted.edges)} edges made from the 待機 tasks' waits, the tasks' notices and events rows of its standings; the old file is copied aside as ${aside} before the converted one is written.`,
        ...converted.said,
      ],
    };
  }
  if (version === 2 || version === 3 || version === 4 || version === 5) {
    // Version 2: the tasks' notices become the ledger's rows
    // (`migrateTasksV2`); version 3: DevHub's own escalations become its
    // rows to the person (`migrateTasksV3`); version 4: what was kept for
    // the main leader becomes one-off rows (`migrateTasksV4`); version 5:
    // what the reader took from older shapes, and the answers kept as
    // events, are converted (`migrateTasksV5`).
    const v5 =
      version === 2
        ? migrateTasksV4(migrateTasksV3(migrateTasksV2(value)), now)
        : version === 3
          ? migrateTasksV4(migrateTasksV3(value), now)
          : version === 4
            ? migrateTasksV4(value, now)
            : value;
    const converted = migrateTasksV5(v5, now);
    const aside = `${path}.v${String(version)}.migrated`;
    return {
      file: converted.file,
      aside,
      said: [
        version === 2
          ? `the tasks file was converted to the ledger (version 11): the tasks' notices and events are rows of its standings, DevHub's own escalations kept as escalations under their numbers, what was kept for the main leader its one-off rows, and the person's answers for the leader facts; the old file is copied aside as ${aside} before the converted one is written.`
          : version === 3
            ? `the tasks file was converted to version 11: DevHub's own escalations are kept as escalations under their numbers, what was kept for the main leader its one-off rows, and the person's answers for the leader facts; the old file is copied aside as ${aside} before the converted one is written.`
            : version === 4
              ? `the tasks file was converted to version 11: the gates DevHub took off and the links it changed, kept for the main leader, are one-off rows of the ledger, and the person's answers for the leader facts; the old file is copied aside as ${aside} before the converted one is written.`
              : `the tasks file was converted to version 11: the person's answers for the leader are facts, and what was read from older shapes on every load is converted once; the old file is copied aside as ${aside} before the converted one is written.`,
        ...converted.said,
      ],
    };
  }
  if (version === 6) {
    // Version 6: the person's rows of the ledger, the past alarms and the
    // escalations become one store of escalations (`migrateTasksV6`).
    // Then each escalation on a task (`migrateTasksV7`).
    const converted = migrateTasksV6(value);
    const v8 = migrateTasksV7(converted.value, now);
    const aside = `${path}.v6.migrated`;
    return {
      file: v8.file,
      aside,
      said: [
        `the tasks file was converted to version 11: the escalations and what else was on the board (a CLI's prompt, what DevHub raised itself, open or closed) are one store of escalations, numbers kept, each on a task; the old file is copied aside as ${aside} before the converted one is written.`,
        ...converted.said,
        ...v8.said,
      ],
    };
  }
  if (version === 7) {
    // Version 7: every escalation is on a task — one about no task gets a
    // tracking task of its own (`migrateTasksV7`).
    const converted = migrateTasksV7(value, now);
    const aside = `${path}.v7.migrated`;
    return {
      file: converted.file,
      aside,
      said: [
        `the tasks file was converted to version 11: every escalation is on a task; the old file is copied aside as ${aside} before the converted one is written.`,
        ...converted.said,
      ],
    };
  }
  if (version === 9) {
    // Version 9: each task records its primary member (`migrateTasksV9`).
    const converted = migrateTasksV9(value);
    const aside = `${path}.v9.migrated`;
    return {
      file: converted.file,
      aside,
      said: [
        `the tasks file was converted to version 11: each task records its primary member, and the bug reports are 困りごと (troubles); the old file is copied aside as ${aside} before the converted one is written.`,
        ...converted.said,
      ],
    };
  }
  if (version === 10) {
    // Version 10: the bug report is the 困りごと (`migrateTasksV10`).
    const converted = migrateTasksV10(value);
    const aside = `${path}.v10.migrated`;
    return {
      file: converted.file,
      aside,
      said: [
        `the tasks file was converted to version 11: the bug reports are 困りごと (troubles); the old file is copied aside as ${aside} before the converted one is written.`,
      ],
    };
  }
  if (version === 8) {
    // Version 8: one ladder, bug reports apart (`migrateTasksV8`).
    const converted = migrateTasksV8(value, now);
    const aside = `${path}.v8.migrated`;
    return {
      file: converted.file,
      aside,
      said: [
        `the tasks file was converted to version 11: each row's notices are the rungs told, open DevHub bugs are 困りごと (troubles); the old file is copied aside as ${aside} before the converted one is written.`,
        ...converted.said,
      ],
    };
  }
  // This version, or one this DevHub does not read: refused by the reader.
  return {
    file: tasksFromJson(value),
    said: [...unparsedStandings(value), ...unparsedMemory(value)],
  };
}

/** The words a gate made from a wait carries: its satisfier was a guess. */
export const GUESSED_SATISFIER_NOTE =
  "(made from a wait, its satisfier a guess: task gate edit --by names the real one)";

/** `note`, with the guessed satisfier said after it, within a gate note's 500. */
export function withGuessedSatisfier(note: string | undefined): string {
  const room = 500 - GUESSED_SATISFIER_NOTE.length - 1;
  return note === undefined || note === ""
    ? GUESSED_SATISFIER_NOTE
    : `${[...note].slice(0, room).join("")} ${GUESSED_SATISFIER_NOTE}`;
}

/** A task's keys an older build kept that nothing reads now, and what each was. */
const RETIRED_TASK_KEYS: Readonly<Record<string, string>> = {
  lastReview: "the retired 完了 review",
  queuedStart: "the retired run queue's start",
  lastNeedsHandling: "the retired reminder's last reading",
  masterCommentRun:
    "the retired master's comment's run (a viewer's comment is no master's words)",
};

/**
 * Stored bug report `one` with a handling of 「直した・読み直して」 (`reread`,
 * gone) as what it did: `retry` on a report raised on an event, else
 * `close`; said in `said`. Any other report as it is.
 */
function rereadConverted(
  one: Record<string, unknown>,
  said: string[],
): Record<string, unknown> {
  const handled = one["handled"];
  if (!isRecord(handled) || handled["how"] !== "reread") return one;
  const how = isRecord(one["condition"]) ? "retry" : "close";
  said.push(
    `bug ${String(one["id"])}, handled 「直した・読み直して」 (gone), is recorded as handled by ${how === "retry" ? "「再試行」" : "「閉じる」"}, which is what it did.`,
  );
  return { ...one, handled: { ...handled, how } };
}

/**
 * `value` (a tasks file of any version, as parsed) without what only a
 * conversion or an older build wrote, each thing said (`said`), and the
 * main leader's lines (`notices`):
 *
 * - **`linkChecks`** (pull requests from before one controlling Issue,
 *   waiting for GitHub; written from version 6 on): dropped. An open task
 *   with an Issue keeps its pull requests, settled against GitHub by the
 *   ordinary pull-request sync; a task with no Issue held none meanwhile,
 *   so the check's pull requests are dropped, each said and the main
 *   leader told, and the task starts with none. The key present at all
 *   is said, an empty list too.
 * - **A gate's `migrated`** (made from a wait, its satisfier a guess):
 *   said in the gate's note (`withGuessedSatisfier`) when its satisfier is
 *   a party, and the mark dropped.
 * - **A gate's `checkEveryMs`** (one cadence now) and **a task's retired
 *   keys** (`RETIRED_TASK_KEYS`): dropped, a line each.
 * - **A bug report's words for the leader** (`answer`, handled `words`;
 *   written in version 9 until the master's words went by the task's own
 *   bar, statiolake/project-items#182): an open report's words are dropped,
 *   said with the words, and the report stays open; a report handled by
 *   them leaves the kept handled reports, said.
 * - **A bug report handled 「直した・読み直して」** (`handled.how: "reread"`,
 *   version 9 until the report's special actions, statiolake/project-items#189):
 *   on a report raised on an event it was what 「再試行」 is now (`retry`), on
 *   any other it closed the report (`close`); converted so, a line each.
 * - **A ledger row told on the master's rung** (written by a trouble's
 *   「閉じる」 before statiolake/project-items#392, `closedOnMastersRung`):
 *   its rungs dropped, so its ladder starts again from its first
 *   responder, as a report closed now leaves it; a line each.
 */
function withoutLeftovers(value: Record<string, unknown>): {
  readonly value: Record<string, unknown>;
  readonly said: readonly string[];
  readonly notices: readonly string[];
} {
  const said: string[] = [];
  const notices: string[] = [];
  const { linkChecks, ...rest } = value;
  let out: Record<string, unknown> = rest;
  const tasks = list(value["tasks"]).filter(isRecord);
  if ("linkChecks" in value) {
    const checks = list(linkChecks);
    if (checks.length === 0)
      said.push(
        `an empty list of link checks (linkChecks) was dropped: nothing waits on GitHub apart from the pull-request sync.`,
      );
    for (const check of checks) {
      if (!isRecord(check) || typeof check["task"] !== "number") {
        said.push(
          `a link check that did not read was dropped: ${JSON.stringify(check)}.`,
        );
        continue;
      }
      const id = check["task"];
      const task = tasks.find((one) => one["id"] === id);
      const pulls = list(check["pulls"]).filter(
        (one): one is string => typeof one === "string",
      );
      if (
        task !== undefined &&
        !isRecord(task["done"]) &&
        typeof task["issue"] === "string"
      ) {
        said.push(
          `%${String(id)}'s link check was dropped: its pull requests stay under its Issue and are settled against GitHub by the pull-request sync.`,
        );
        continue;
      }
      const why =
        task === undefined
          ? "the task is gone"
          : isRecord(task["done"])
            ? "the task is done"
            : "the task has no Issue, and which Issue the pull request closes is no longer read from GitHub for a conversion";
      if (pulls.length === 0)
        said.push(
          `%${String(id)}'s link check, with no pull request, was dropped: ${why}.`,
        );
      for (const pr of pulls)
        said.push(
          `%${String(id)}'s pull request ${pr}, waiting on a link check, was dropped: ${why}; the task starts with no pull requests.`,
        );
      if (task !== undefined && !isRecord(task["done"]) && pulls.length > 0)
        notices.push(
          `- %${String(id)}「${String(task["title"])}」: PR ${pulls.map((one) => itemRef(one) ?? one).join(", ")} を外した: PR が閉じる Issue は変換のために GitHub から読まなくなった。このタスクは Issue なし`,
        );
    }
  }
  if (
    tasks.some((one) =>
      Object.keys(RETIRED_TASK_KEYS).some((key) => key in one),
    )
  )
    out = {
      ...out,
      tasks: list(value["tasks"]).map((one) => {
        if (!isRecord(one)) return one;
        const kept: Record<string, unknown> = { ...one };
        for (const [key, what] of Object.entries(RETIRED_TASK_KEYS)) {
          if (!(key in kept)) continue;
          said.push(
            `%${String(one["id"])}'s ${key} (${what}) was dropped: nothing reads it now.`,
          );
          delete kept[key];
        }
        return kept;
      }),
    };
  const gates = list(value["gates"]);
  if (
    gates.some(
      (one) => isRecord(one) && ("migrated" in one || "checkEveryMs" in one),
    )
  )
    out = {
      ...out,
      gates: gates.map((one) => {
        if (!isRecord(one)) return one;
        const { migrated, checkEveryMs, ...gate } = one;
        if ("checkEveryMs" in one)
          said.push(
            `gate=${String(gate["id"])}'s own check cadence (checkEveryMs ${JSON.stringify(checkEveryMs)}) was dropped: every gate is checked on one cadence now.`,
          );
        if (!("migrated" in one)) return gate;
        const party =
          migrated === true &&
          isRecord(gate["by"]) &&
          gate["by"]["kind"] === "party";
        said.push(
          party
            ? `gate=${String(gate["id"])}'s mark "made from a wait" was dropped: its note says the satisfier was a guess now.`
            : `gate=${String(gate["id"])}'s mark "made from a wait" was dropped: its satisfier (not a party) was not a guess.`,
        );
        return party
          ? {
              ...gate,
              note: withGuessedSatisfier(
                typeof gate["note"] === "string" ? gate["note"] : undefined,
              ),
            }
          : gate;
      }),
    };
  const reports = list(value["bugReports"]);
  if (
    reports.some(
      (one) =>
        isRecord(one) &&
        ("answer" in one ||
          (isRecord(one["handled"]) &&
            (one["handled"]["how"] === "words" ||
              one["handled"]["how"] === "reread"))),
    )
  )
    out = {
      ...out,
      bugReports: reports.flatMap((one): unknown[] => {
        if (!isRecord(one)) return [one];
        const ref = `bug ${String(one["id"])}`;
        if (isRecord(one["handled"]) && one["handled"]["how"] === "words") {
          said.push(
            `${ref}, handled by words for the leader, was dropped from the handled reports: that handling is gone.`,
          );
          return [];
        }
        if (!("answer" in one)) return [rereadConverted(one, said)];
        const { answer, ...kept } = one;
        const report = rereadConverted(kept, said);
        const words = isRecord(answer) ? answer : {};
        said.push(
          `${ref}'s words for the leader (「${String(words["markdown"])}」, at ${typeof words["at"] === "number" ? new Date(words["at"]).toISOString() : "an unknown time"}) were dropped: the master's words go by the task's own bar now; ${isRecord(one["handled"]) ? `the report stays handled (${String(one["handled"]["how"])})` : "the report stays open"}.`,
        );
        return [report];
      }),
    };
  const standings = list(value["standings"]);
  if (standings.some(closedOnMastersRung))
    out = {
      ...out,
      standings: standings.map((one) => {
        if (!closedOnMastersRung(one)) return one;
        const { rungs: _rungs, ...rest } = one;
        void _rungs;
        said.push(
          `the ledger's ${String(rest["kind"])} on ${String(rest["subject"])} (${String(rest["marks"])}), kept told on the master's rung since its trouble was closed, starts its ladder again from its first responder: 「閉じる」 makes a report as if it had never been raised.`,
        );
        return rest;
      }),
    };
  return { value: out, said, notices };
}

/**
 * Whether stored ledger row `one` was left told on the master's rung by
 * its trouble's 「閉じる」 (before statiolake/project-items#392): no rung of
 * the master's is recorded any more (`RungTold`).
 */
function closedOnMastersRung(one: unknown): one is Record<string, unknown> {
  return (
    isRecord(one) &&
    Array.isArray(one["rungs"]) &&
    one["rungs"].some((rung) => isRecord(rung) && rung["to"] === "master")
  );
}

/**
 * Version 7 → 8 (`TASKS_FILE_VERSION`): every escalation is on a task
 * (docs/orchestrator.md, "Tracking tasks"), on the file as parsed, read
 * then. An open one about no task (DevHub's own, an agent on no task, one
 * that went off its task) gets a tracking task of its own, made as the
 * store makes one; a closed one about no task is dropped (nothing
 * shows it). An open one whose task is not open any more is withdrawn with
 * it. Each said.
 */
export function migrateTasksV7(
  value: Record<string, unknown>,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  const said: string[] = [];
  const tasks = list(value["tasks"]).filter(isRecord);
  const open = new Set(
    tasks
      .filter((one) => one["done"] === undefined)
      .map((one) => num(one["id"])),
  );
  let nextTask = num(value["nextTask"]) ?? 1;
  const made: Task[] = [];
  const escalations: Record<string, unknown>[] = [];
  for (const one of list(value["escalations"])) {
    if (!isRecord(one)) {
      escalations.push(one as Record<string, unknown>);
      continue;
    }
    const id = String(one["id"]);
    const pending =
      one["answer"] === undefined && one["withdrawn"] === undefined;
    const taskId = num(one["taskId"]);
    if (taskId === undefined && !pending) {
      said.push(
        `!${id} 「${String(one["title"])}」 was closed and about no task: dropped (every escalation is on a task).`,
      );
      continue;
    }
    if (taskId === undefined) {
      const task = createTask(
        nextTask,
        {
          title: trackingTitle(String(one["title"] ?? "")),
          tracking: true,
        },
        now,
      );
      nextTask += 1;
      made.push(task);
      escalations.push({ ...one, taskId: task.id });
      said.push(
        `!${id} 「${String(one["title"])}」 was open about no task: it is on its tracking task %${String(task.id)} 「${task.title}」 now.`,
      );
      continue;
    }
    if (pending && !open.has(taskId)) {
      const { screening: _screening, draft: _draft, ...rest } = one;
      void _screening;
      void _draft;
      escalations.push({
        ...rest,
        withdrawn: { at: now, note: TASK_CLOSED_NOTE },
      });
      said.push(
        `!${id} 「${String(one["title"])}」 was open on %${String(taskId)}, which is not open: withdrawn with it.`,
      );
      continue;
    }
    escalations.push(one);
  }
  // An answer on its way to the leader lists the other open escalations
  // it named: one about no task is named on the task it is on now, or
  // left out of the list when it was dropped.
  const onTask = new Map(
    escalations.flatMap((one) =>
      isRecord(one) && num(one["taskId"]) !== undefined
        ? [[num(one["id"]), num(one["taskId"])] as const]
        : [],
    ),
  );
  const answersOn = (
    task: Record<string, unknown>,
  ): Record<string, unknown> => {
    const answers = task["escalationAnswers"];
    if (!Array.isArray(answers)) return task;
    return {
      ...task,
      escalationAnswers: answers.map((answer: unknown) => {
        if (!isRecord(answer) || !Array.isArray(answer["others"]))
          return answer;
        const others = answer["others"].flatMap((other: unknown) => {
          if (!isRecord(other) || other["taskId"] !== undefined) return [other];
          const taskId = onTask.get(num(other["id"]));
          if (taskId !== undefined) return [{ ...other, taskId }];
          said.push(
            `%${String(task["id"])}'s answer for the leader named !${String(other["id"])}, about no task and dropped: left out of what it names.`,
          );
          return [];
        });
        return { ...answer, others };
      }),
    };
  };
  const v9 = migrateTasksV8(
    {
      ...value,
      version: 8,
      nextTask,
      tasks: [...tasks.map(answersOn), ...made],
      escalations,
    },
    now,
  );
  said.push(...v9.said);
  let file = v9.file;
  // Each given the default priority, as the store gives a task it makes
  // (`TaskStore.createTask`); no deadline (one is set only when given).
  for (const task of made) {
    const priority = defaultPriority(file.tasks);
    file = {
      ...file,
      tasks: file.tasks.map((one) =>
        one.id === task.id ? { ...one, priority } : one,
      ),
    };
  }
  return { file, said };
}

/**
 * The rows of a version 8 ledger dropped in version 9, and why: their
 * kinds are gone (`docs/orchestrator.md`, "Events, notifications and
 * escalation").
 */
const V8_DROPPED_ROWS: Readonly<Record<string, string>> = {
  workflow_check:
    "the turn-end workflow check is gone: a workflow mismatch is one event, workflow_unmatched, read again by the next pass",
  workflow_guard:
    "the guard's notice is gone: a breach is the task's workflow_unmatched event, read again by the next pass",
  deadline_passed:
    "a passed deadline is the board's flag and the plan review's, no event",
  sync_refused:
    "a refused dependency sync is DevHub's own failure, an in-app notice read again by the next pass",
  stalled: "stalled is no_progress now, read again from the member's next turn",
};

/**
 * The conditions of version 8's open escalations dropped in version 9:
 * DevHub's own failures are in-app notices read again on every pass, and
 * a member's long turn is the audit's.
 */
const V8_DROPPED_CONDITIONS: Readonly<Record<string, string>> = {
  member_silent: "a long turn is the 10-minute audit's now, no escalation",
  github_unread:
    "an unread card is an in-app notice now, read again on the next pass",
  no_profile:
    "no usable profile is an in-app notice now, read again on the next pass",
};

/**
 * Version 8 → 9 (`TASKS_FILE_VERSION`): one ladder, bug reports apart
 * (`docs/orchestrator.md`, "Events, notifications and escalation"), on
 * the file as parsed.
 *
 * - A row's `given` (how many times it was said) becomes the rung of its
 *   first responder, told when it was recorded: each rung is told once.
 *   A row of a kind that is gone is dropped (`V8_DROPPED_ROWS`).
 * - An open `devhub_bug` escalation becomes a bug report: on a tracking
 *   task, separate; else blocking, as it held its task. One DevHub raised
 *   on a row's condition is the ladder's (`origin: "rule"`). A closed one
 *   is dropped: bug reports keep their own history from now.
 * - An open escalation on DevHub's own failure or a long turn
 *   (`V8_DROPPED_CONDITIONS`) is dropped: the pass reads it again.
 * - A task's nag is dropped: `no_progress` is a row of the ledger.
 * - An answer on its way to the leader that named an escalation gone
 *   (dropped, or a bug report now) no longer names it.
 *
 * Each thing dropped or turned is a line of `said`.
 */
export function migrateTasksV8(
  value: Record<string, unknown>,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  void now;
  const said: string[] = [];
  const standings = Array.isArray(value["standings"])
    ? value["standings"].flatMap((row: unknown): unknown[] => {
        if (!isRecord(row)) return [row];
        const kind = String(row["kind"]);
        const why = V8_DROPPED_ROWS[kind];
        if (why !== undefined) {
          said.push(
            `a ${kind} row (${String(row["subject"])} ${String(row["marks"])}) was dropped: ${why}.`,
          );
          return [];
        }
        const { given, ...rest } = row;
        if (
          typeof given !== "number" ||
          given === 0 ||
          !isStandingKind(kind) ||
          typeof row["at"] !== "number" ||
          typeof row["text"] !== "string"
        )
          return [rest];
        const to = STANDING_KINDS[kind].first;
        said.push(
          `a ${kind} row (${String(row["subject"])}) said ${String(given)} time(s): its ${to}'s rung is told.`,
        );
        return [{ ...rest, rungs: [{ to, at: row["at"], text: row["text"] }] }];
      })
    : value["standings"];
  said.push(...unparsedStandings({ standings }));
  const tracking = new Set(
    list(value["tasks"])
      .filter(isRecord)
      .filter((task) => task["tracking"] === true)
      .map((task) => num(task["id"])),
  );
  let nextBug = num(value["nextBugReport"]) ?? 1;
  const bugReports: Record<string, unknown>[] = [
    ...list(value["bugReports"]).filter(isRecord),
  ];
  const escalations = list(value["escalations"]).flatMap((one): unknown[] => {
    if (!isRecord(one)) return [one];
    const id = String(one["id"]);
    const open = one["answer"] === undefined && one["withdrawn"] === undefined;
    const condition = isRecord(one["condition"]) ? one["condition"] : undefined;
    const dropped =
      condition === undefined
        ? undefined
        : V8_DROPPED_CONDITIONS[String(condition["kind"])];
    if (open && dropped !== undefined) {
      said.push(
        `!${id} 「${String(one["title"])}」 (${String(condition?.["kind"])}) was dropped: ${dropped}.`,
      );
      return [];
    }
    if (one["kind"] !== "devhub_bug") return [one];
    if (!open) {
      said.push(
        `!${id} 「${String(one["title"])}」, a closed DevHub bug, was dropped: bug reports are apart from escalations now.`,
      );
      return [];
    }
    const taskId = num(one["taskId"]);
    const question = isRecord(one["question"]) ? one["question"] : {};
    const separate = tracking.has(taskId);
    const origin =
      one["origin"] !== "devhub"
        ? "agent"
        : condition !== undefined && isStandingKind(String(condition["kind"]))
          ? "rule"
          : "devhub";
    const report = {
      id: nextBug,
      taskId,
      blocking: !separate,
      origin,
      ...(typeof one["agentId"] === "string"
        ? { agentId: one["agentId"] }
        : {}),
      title: String(one["title"]),
      markdown:
        typeof question["markdown"] === "string"
          ? question["markdown"]
          : String(one["title"]),
      ...(origin === "rule" && condition !== undefined
        ? {
            condition: {
              subject: condition["subject"],
              kind: condition["kind"],
              marks: condition["marks"],
            },
          }
        : {}),
      at: num(one["createdAt"]) ?? now,
    };
    nextBug += 1;
    bugReports.push(report);
    said.push(
      `!${id} 「${String(one["title"])}」, an open DevHub bug, is bug ${String(report.id)} now (${origin}, ${separate ? `separate on %${String(taskId)}` : `blocking %${String(taskId)}`}).`,
    );
    return [];
  });
  // What an answer on its way to the leader names: an escalation this
  // conversion took away (dropped, a bug report now) is left out, said.
  const kept = new Set(
    escalations.flatMap((one) => (isRecord(one) ? [String(one["id"])] : [])),
  );
  const gone = new Set(
    list(value["escalations"])
      .filter(isRecord)
      .map((one) => String(one["id"]))
      .filter((id) => !kept.has(id)),
  );
  const tasks = list(value["tasks"]).map((task) => {
    if (!isRecord(task)) return task;
    const { nag, ...rest } = task;
    if (nag !== undefined)
      said.push(
        `%${String(task["id"])}'s nag was dropped: no_progress is a row of the ledger, read from the member's next turn.`,
      );
    const answers = rest["escalationAnswers"];
    if (!Array.isArray(answers)) return nag === undefined ? task : rest;
    return {
      ...rest,
      escalationAnswers: answers.map((answer: unknown) => {
        if (!isRecord(answer) || !Array.isArray(answer["others"]))
          return answer;
        const others = answer["others"].filter((other: unknown) => {
          if (!isRecord(other) || !gone.has(String(other["id"]))) return true;
          said.push(
            `%${String(task["id"])}'s answer for the leader named !${String(other["id"])}, no escalation now: left out of what it names.`,
          );
          return false;
        });
        return { ...answer, others };
      }),
    };
  });
  const v10 = migrateTasksV9({
    ...value,
    version: 9,
    tasks,
    escalations,
    ...(standings === undefined ? {} : { standings }),
    ...(bugReports.length === 0 ? {} : { bugReports, nextBugReport: nextBug }),
  });
  return { file: v10.file, said: [...said, ...v10.said] };
}

/**
 * Version 9 → 10 (`TASKS_FILE_VERSION`): each task records its primary
 * member (`Task.primary`), on the file as parsed.
 *
 * - An entry provably superseded — stopped, its last session one a later
 *   entry of the task went on with — is dropped (`withoutSuperseded`'s
 *   rule): the same agent, resumed under a new id beside its old entry.
 * - A task left with one agent: that agent is its primary.
 * - A task with several: none — which one is the primary is the leader's
 *   to decide (`start_member` lists them, `task primary`), never guessed.
 *
 * Each thing dropped or chosen is a line of `said`.
 */
export function migrateTasksV9(value: Record<string, unknown>): {
  readonly file: TasksFile;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const tasks = list(value["tasks"]).map((task) => {
    if (!isRecord(task) || task["primary"] !== undefined) return task;
    const id = String(task["id"]);
    const entries = list(task["agents"]);
    const sessionsOf = (one: unknown): readonly unknown[] =>
      isRecord(one) ? list(one["sessions"]) : [];
    const agents = entries.filter((one, at) => {
      if (!isRecord(one) || one["stoppedAt"] === undefined) return true;
      const last = sessionsOf(one).at(-1);
      if (typeof last !== "string") return true;
      const later = entries
        .slice(at + 1)
        .find(
          (other) =>
            isRecord(other) &&
            other["agentId"] !== one["agentId"] &&
            sessionsOf(other).includes(last),
        );
      if (later === undefined) return true;
      said.push(
        `%${id}'s agent ${String(one["agentId"])} (${String(one["name"])}) was dropped: its conversation ${last} goes on as ${String((later as Record<string, unknown>)["agentId"])}.`,
      );
      return false;
    });
    const only =
      agents.length === 1 && isRecord(agents[0]) ? agents[0] : undefined;
    if (only !== undefined && typeof only["agentId"] === "string") {
      said.push(`%${id}'s one agent ${only["agentId"]} is its primary member.`);
      return { ...task, agents, primary: only["agentId"] };
    }
    if (agents.length > 1 && task["done"] === undefined)
      said.push(
        `%${id} has ${String(agents.length)} agents and no primary member: the leader chooses one (task primary).`,
      );
    return { ...task, agents };
  });
  return {
    file: migrateTasksV10({ ...value, version: 10, tasks }).file,
    said,
  };
}

/** `record` with its key `from` renamed `to` (absent: as it is). */
function renamed(
  record: Record<string, unknown>,
  from: string,
  to: string,
): Record<string, unknown> {
  if (!(from in record)) return record;
  const { [from]: kept, ...rest } = record;
  return { ...rest, [to]: kept };
}

/**
 * Version 10 → 11 (`TASKS_FILE_VERSION`): the bug report is the 困りごと
 * (`model/troubles.ts`), its stored names renamed once: the file's
 * `bugReports` and `nextBugReport` are `troubles` and `nextTrouble`, and
 * what names one — an escalation's draft held under it, a task's mute
 * stored by it — names it as `trouble`, not `bug`.
 */
export function migrateTasksV10(value: Record<string, unknown>): {
  readonly file: TasksFile;
} {
  const escalations = list(value["escalations"]).map((one) => {
    if (!isRecord(one) || !isRecord(one["draft"])) return one;
    const draft = one["draft"];
    return isRecord(draft["held"])
      ? {
          ...one,
          draft: { ...draft, held: renamed(draft["held"], "bug", "trouble") },
        }
      : one;
  });
  const tasks = list(value["tasks"]).map((task) =>
    isRecord(task) && Array.isArray(task["suppressed"])
      ? {
          ...task,
          suppressed: task["suppressed"].map((one: unknown) =>
            isRecord(one) ? renamed(one, "bug", "trouble") : one,
          ),
        }
      : task,
  );
  const file = renamed(
    renamed(value, "bugReports", "troubles"),
    "nextBugReport",
    "nextTrouble",
  );
  return {
    file: tasksFromJson({
      ...file,
      ...("escalations" in value ? { escalations } : {}),
      ...("tasks" in value ? { tasks } : {}),
      version: 11,
    }),
  };
}

/**
 * The archive's text (`model/archive.ts`) as version 11 names a closed
 * 困りごと: each line of kind `bug` is of kind `trouble`, the rest as it
 * is. Run once, with the tasks file's conversion from version 10 or older
 * (`TaskStore.load`).
 */
export function archiveV11(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (line.trim() === "") return line;
      try {
        const one: unknown = JSON.parse(line);
        return isRecord(one) && one["kind"] === "bug"
          ? JSON.stringify({ ...one, kind: "trouble" })
          : line;
      } catch {
        return line;
      }
    })
    .join("\n");
}
