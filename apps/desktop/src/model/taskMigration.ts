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

import {
  checkLinks,
  ESCALATION_KINDS,
  isRecord,
  type Escalation,
  checkOptions,
} from "./escalations.js";
import {
  tasksFromJson,
  unreadStandings,
  type Task,
  type TaskAgent,
  type TasksFile,
} from "./tasks.js";
import {
  conditionFrom,
  itemRef as gateItemRef,
  type GateCondition,
  type Satisfier,
} from "./gateConditions.js";
import type { Gate, NodeRef, PlanEdge } from "./plan.js";
import { withOneIssuePerTask } from "./oneIssuePerTask.js";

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

/** The new file, from whichever of the old ones there were. */
export function migrateOldFiles(old: OldFiles, now: number): TasksFile {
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
        kind: "proceed" as const,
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
      kind: "proceed" as const,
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

  return migrateTasksV1(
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
  ).file;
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
 *   one, else the item's owner; otherwise `unknown`. Every such gate is
 *   marked `migrated`, so its stalled nudge says to name the real one.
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
  /** The stored rows of the ledger that do not read (`unreadStandings`). */
  readonly unread: readonly string[];
} {
  if (!isRecord(value))
    return { file: tasksFromJson(value), gates: 0, edges: 0, unread: [] };
  const converted = (raw: Record<string, unknown>): TasksFile =>
    withOneIssuePerTask(raw, tasksFromJson(raw), now).file;
  const raw = list(value["tasks"]).filter(isRecord);
  const ids = new Set(
    raw.flatMap((one) =>
      num(one["id"]) === undefined ? [] : [num(one["id"])!],
    ),
  );
  const gates: Gate[] = [];
  const edges: PlanEdge[] = [];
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
      const read = conditionFrom(condition);
      if (read !== undefined) conditions.push(read);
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
    const gate: Gate = {
      id: gates.length + 1,
      conditions: conditions.slice(0, 8),
      by,
      ...(note === undefined || note === ""
        ? {}
        : { note: note.slice(0, 500) }),
      createdAt: num(one["updatedAt"]) ?? num(one["createdAt"]) ?? 0,
      migrated: true,
    };
    gates.push(gate);
    edges.push({
      from: `g${String(gate.id)}` as NodeRef,
      to: `t${String(id)}` as NodeRef,
    });
    return { ...rest, rev: 1 };
  });
  // Then version 2 to 3 to 4 to 5, on what this made: its tasks' notices
  // and events become the ledger's rows.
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
  return {
    file: converted(v5),
    gates: gates.length,
    edges: edges.length,
    unread: unreadStandings(v5),
  };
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
 * about its task, for the load to say (`unreadStandings`): never dropped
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
      !(ESCALATION_KINDS as readonly string[]).includes(kind))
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
