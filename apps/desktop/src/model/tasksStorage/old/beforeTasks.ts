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
 * - **The memos** and **the priorities** are not read (tasks have no memo,
 *   and a priority of their own): their files are moved aside with the rest,
 *   each said (`RETIRED_FILES`).
 *
 * An agent ends up bound to one open task at most: the newest of those it
 * was about. Done tasks keep theirs, as the work's history.
 *
 * Lenient where the files were: an entry that does not read is left out and
 * said (`LeftOut`), never the whole file. Pure: the files' JSON in, the new file out.
 */

import { finiteNumber } from "../../jsonValue.js";
import { firstSaid } from "../../cutText.js";
import { isRecord, stringsIn, listIn } from "../../record.js";
import type { ClosedTask } from "../../archive.js";
import { withoutEnded } from "../archive.js";
import { type SetAside } from "../unnumbered.js";
import { setAsideAs } from "../unnumbered.js";
import { badNumber } from "../unnumbered.js";
import {
  isSessionId,
  type SessionId,
  agentIdWritten,
  type AgentId,
} from "../../ids.js";
import { escalationId, isNumbered, taskId } from "../../orchestrationIds.js";
import { basename, join } from "node:path";
import {
  checkLinks,
  checkOptions,
  TITLE_LIMIT,
} from "../../escalationChecks.js";
import type { Escalation } from "../../escalations.js";
import { TASK_AGENTS_MAX, type TaskAgent } from "../../taskAgents.js";
import { REQUEST_LIMIT } from "../../tasks.js";
import { failureText } from "../../failure.js";
import {
  EMPTY_TASKS,
  type TasksFile,
  type ToldTasks,
} from "../../tasksFile.js";
import { nextNumber } from "../current/file.js";
import { itemRef, str } from "./values.js";
import { migrateTasksV1, type V1Task as WaitingTask } from "./versions1to5.js";

export interface OldFiles {
  /** `escalations.json`, version 1. */
  readonly escalations?: unknown;
  /** `orchestrator-work.json`, version 1. */
  readonly work?: unknown;
  /** `orchestrator-requests.json`, version 1. */
  readonly requests?: unknown;
}

/** A record of an old file no task or escalation was made of. */
interface LeftOut extends SetAside {
  readonly of: keyof OldFiles;
}

/** What a question nobody answered before the thread went on is withdrawn with. */
const UNANSWERED = "移行: 回答なしで先に進んだ質問";

/** A task as this makes it: one closed says when, and its note, until it is set apart (`withoutEnded`). */
type V1Task = WaitingTask & {
  readonly done?: { readonly at: number; readonly note?: string };
};

interface OldEntry {
  readonly role: string;
  readonly markdown: string;
  readonly at: number;
  readonly options?: readonly string[];
  readonly kind?: string;
  readonly dueAt?: number;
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
  return listIn(value).flatMap((one) => {
    if (!isRecord(one)) return [];
    const at = finiteNumber(one["at"]);
    const role = str(one["role"]);
    if (at === undefined || role === undefined) return [];
    const options = stringsIn(one["options"]);
    return [
      {
        role,
        markdown: str(one["markdown"]) ?? "",
        at,
        ...(options.length === 0 ? {} : { options }),
        ...(str(one["kind"]) === undefined ? {} : { kind: str(one["kind"])! }),
        ...(finiteNumber(one["dueAt"]) === undefined
          ? {}
          : { dueAt: finiteNumber(one["dueAt"])! }),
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
  const agentId = agentIdWritten(value["agentId"]);
  if (agentId === undefined) return undefined;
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
    sessions: listIn(value["sessions"]).filter(
      (one): one is SessionId => typeof one === "string" && isSessionId(one),
    ),
    boundAt:
      finiteNumber(value["startedAt"]) ?? finiteNumber(value["seenAt"]) ?? 0,
    ...(finiteNumber(value["seenAt"]) === undefined
      ? {}
      : { seenAt: finiteNumber(value["seenAt"])! }),
    ...(finiteNumber(value["stoppedAt"]) === undefined
      ? {}
      : { stoppedAt: finiteNumber(value["stoppedAt"])! }),
  } as TaskAgent;
}

/**
 * An orchestrator's question as version 1 kept it: these files are converted
 * to that version and on from there, so it carries the kind it had then (read
 * as what it is now by `retiredKind`: a stepless `question`).
 */
type V1Escalation = Omit<Escalation, "kind"> & { readonly kind: "proceed" };

/** The new file, from whichever of the old ones there were. */
export function migrateOldFiles(
  old: OldFiles,
  now: number,
): {
  readonly file: TasksFile;
  /** The tasks that were closed: the archive's (`withoutEnded`). */
  readonly ended: readonly ClosedTask[];
  /** Each record that became nothing, set aside by itself. */
  readonly left: readonly LeftOut[];
  /** A line for the log per thing converted or dropped (`migrateTasksV1`). */
  readonly said: readonly string[];
} {
  const tasks = new Map<number, V1Task>();
  const escalations: V1Escalation[] = [];
  const oldEscalations = isRecord(old.escalations)
    ? listIn(old.escalations["escalations"])
    : [];
  const orchestrator = isRecord(old.escalations)
    ? str(old.escalations["orchestratorAgentId"])
    : undefined;
  let nextEscalation = isRecord(old.escalations)
    ? nextNumber(old.escalations["next"], 0)
    : 1;
  const left: LeftOut[] = [];
  const leave = (
    of: keyof OldFiles,
    value: unknown,
    noun: string,
    why: string,
  ) => {
    const id = isRecord(value) ? value["id"] : undefined;
    left.push({ of, ...setAsideAs(value, noun, id, why) });
  };
  // What the work records say of each agent: its name, sessions, folder.
  const recorded = new Map<AgentId, TaskAgent>();
  const records = isRecord(old.work) ? listIn(old.work["work"]) : [];
  for (const record of records)
    if (isRecord(record))
      for (const one of listIn(record["agents"])) {
        const agent = workAgent(one);
        if (agent !== undefined) recorded.set(agent.agentId, agent);
      }
  const agentEntry = (agentId: AgentId, at: number): TaskAgent =>
    recorded.get(agentId) ?? {
      agentId,
      name: agentId.slice(0, 8),
      sessions: [],
      boundAt: at,
    };

  // The earlier questions of a thread, numbered once every old id is known.
  const earlier: Omit<V1Escalation, "id">[] = [];
  // 1. The escalations: a task each, under the same number.
  for (const value of oldEscalations) {
    const leaveIt = (why: string) => {
      leave("escalations", value, "エスカレーション", why);
    };
    if (!isRecord(value)) {
      leaveIt("it is no record");
      continue;
    }
    const id = value["id"];
    const title = str(value["title"])?.trim();
    const entries = oldEntries(value["entries"]);
    if (!title || entries.length === 0) {
      leaveIt(title ? "it has no entry that reads" : "it has no title");
      continue;
    }
    const bad = badNumber(id, tasks);
    if (bad !== undefined || !isNumbered(id)) {
      leaveIt(String(bad));
      continue;
    }
    const createdAt = finiteNumber(value["createdAt"]) ?? entries[0]!.at;
    const updatedAt = finiteNumber(value["updatedAt"]) ?? entries.at(-1)!.at;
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
    const linked = safeLinks(listIn(value["links"]), value["linkLabels"]);
    const agents = listIn(value["agents"])
      .map(agentIdWritten)
      .filter((one) => one !== undefined)
      .map((agentId) => agentEntry(agentId, createdAt));
    tasks.set(id, {
      id: taskId(id),
      title: title.slice(0, TITLE_LIMIT),
      status: state === "waiting" ? "waiting" : "in_progress",
      ...(state === "waiting" && last.markdown.trim() !== ""
        ? { waitNote: last.markdown.trim() }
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
              at: finiteNumber(closed["at"]) ?? updatedAt,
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
        taskId: taskId(id),
        title: title.slice(0, TITLE_LIMIT),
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
                note: UNANSWERED,
              },
            }),
      });
    });
    escalations.push({
      id: escalationId(id),
      taskId: taskId(id),
      title: title.slice(0, TITLE_LIMIT),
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
                    : (finiteNumber(closed["at"]) ?? updatedAt),
                note: UNANSWERED,
              },
            }),
    });
    nextEscalation = Math.max(nextEscalation, id + 1);
  }
  for (const one of earlier.sort((a, b) => a.question.at - b.question.at))
    escalations.push({ id: escalationId(nextEscalation++), ...one });

  let nextTask = Math.max(0, ...tasks.keys()) + 1;
  const made = (task: Omit<V1Task, "id">): V1Task => {
    const one = { id: nextTask, ...task } as V1Task;
    tasks.set(one.id, one);
    nextTask += 1;
    return one;
  };

  // 2. The person's requests.
  const requests = isRecord(old.requests)
    ? listIn(old.requests["requests"])
    : [];
  for (const value of requests) {
    const request = isRecord(value) ? value : {};
    const text = str(request["text"])?.trim();
    const at = finiteNumber(request["at"]);
    if (!isRecord(value) || !text || at === undefined) {
      leave("requests", value, "依頼", "it has no words or no time");
      continue;
    }
    const filed = isRecord(value["filed"]) ? value["filed"] : undefined;
    const sentAt = finiteNumber(value["sentAt"]);
    const firstLine = firstSaid(text).slice(0, TITLE_LIMIT) || "依頼";
    made({
      title: firstLine,
      status: "waiting",
      links: [],
      agents: [],
      request: {
        text: text.slice(0, REQUEST_LIMIT),
        at,
        // One still held (sent while off) goes once an orchestrator is on.
        ...(value["state"] === "held" ? {} : { sentAt: sentAt ?? at }),
      },
      createdAt: at,
      updatedAt: finiteNumber(filed?.["at"]) ?? at,
      ...(value["state"] === "filed"
        ? {
            done: {
              at: finiteNumber(filed?.["at"]) ?? at,
              ...(str(filed?.["note"]) ? { note: str(filed?.["note"])! } : {}),
            },
          }
        : {}),
    });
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
  const taskBinding = (agentId: AgentId): V1Task | undefined =>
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
    ].slice(-TASK_AGENTS_MAX),
  });

  // 3. The work records.
  for (const record of records) {
    const work = isRecord(record) ? record : {};
    const subject = str(work["subject"]) ?? "";
    const agents = listIn(work["agents"]).flatMap((one) => {
      const agent = workAgent(one);
      return agent === undefined ? [] : [agent];
    });
    if (
      !isRecord(record) ||
      !/^(item|agent) /u.test(subject) ||
      agents.length === 0
    ) {
      leave(
        "work",
        record,
        subject === "" ? "作業の記録" : `作業の記録「${subject}」`,
        agents.length === 0
          ? "it has no agent that reads"
          : "what it is about does not read",
      );
      continue;
    }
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
      const doneSince = finiteNumber(record["doneSince"]);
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
  const claimed = new Set<AgentId>();
  for (const task of [...tasks.values()].sort((a, b) => b.id - a.id)) {
    if (task.done !== undefined) continue;
    const agents = task.agents.filter((one) => !claimed.has(one.agentId));
    for (const one of agents) claimed.add(one.agentId);
    if (agents.length !== task.agents.length) put({ ...task, agents });
  }

  const { value, ended, said } = withoutEnded(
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
  const converted = migrateTasksV1(value, now);
  return {
    file: converted.file,
    ended,
    left,
    said: [...said, ...converted.said],
  };
}

/** The files of the design before tasks, by what `migrateOldFiles` calls them. */
export const OLD_FILES: Readonly<Record<keyof OldFiles, string>> = {
  escalations: "escalations.json",
  work: "orchestrator-work.json",
  requests: "orchestrator-requests.json",
};

/**
 * `agent keep`'s file, the memos' and the priorities': nothing reads them
 * now; moved aside with the rest, each said.
 */
const RETIRED_FILES = [
  "orchestrator-memos.json",
  "orchestrator-kept.json",
  "orchestrator-priorities.json",
];

/** How `convertOldFiles` reaches the files: the store's own I/O. */
export interface OldFilesIo {
  readonly exists: (path: string) => boolean;
  readonly read: (path: string) => string;
  /** Moved to the first name of `<path>.<as>` that is free, which is returned. */
  readonly setAside: (path: string, as: string) => string;
}

/**
 * The files of the design before tasks in `folder` (`OLD_FILES`),
 * converted once (`migrateOldFiles`) when there is no tasks file:
 * `write` has the converted file written, and only then is each old file
 * (and each retired one, `RETIRED_FILES`) moved aside as
 * `<name>.migrated`. What of them does not read goes on with the file
 * (`TasksFile.unread`; `whyUnread`: a whole one's words). Undefined: there is
 * none of them.
 */
export function convertOldFiles(
  folder: string,
  io: OldFilesIo,
  now: number,
  write: (file: TasksFile, ended: readonly ClosedTask[]) => void,
  whyUnread: (path: string, error: unknown) => string,
): ToldTasks | undefined {
  const old: Record<string, unknown> = {};
  const found: string[] = [];
  /** The files that do not read, whole, and why. */
  const unread = new Map<string, string>();
  for (const [key, name] of Object.entries(OLD_FILES)) {
    const at = join(folder, name);
    if (!io.exists(at)) continue;
    found.push(at);
    try {
      old[key] = JSON.parse(io.read(at));
    } catch (error: unknown) {
      unread.set(at, whyUnread(at, error));
    }
  }
  if (found.length === 0) return undefined;
  const { file, ended, left, said } = (() => {
    try {
      return migrateOldFiles(old as OldFiles, now);
    } catch (error: unknown) {
      // Whatever it threw, together they do not read: none of them is taken.
      for (const at of found) unread.set(at, whyUnread(at, error));
      return {
        file: EMPTY_TASKS,
        ended: [],
        left: [],
        said: [`they do not read: ${failureText(error)}`],
      };
    }
  })();
  const pathOf = (one: LeftOut) => join(folder, OLD_FILES[one.of]);
  /** `file`, going on with what did not read, each in the copy `copyOf` names. */
  const withUnread = (copyOf: (at: string) => string): TasksFile => ({
    ...file,
    unread: [
      ...[...unread].map(([at, why]) => ({
        shown: why,
        file: basename(at),
        copy: copyOf(at),
      })),
      ...left.map((one) => ({
        shown: one.shown,
        file: basename(pathOf(one)),
        copy: copyOf(pathOf(one)),
        record: one.record,
      })),
    ],
  });
  write(
    withUnread((at) => `${at}.migrated`),
    ended,
  );
  const retired = RETIRED_FILES.map((name) => join(folder, name)).filter((at) =>
    io.exists(at),
  );
  const copies = new Map(
    [...found, ...retired].map((at) => [at, io.setAside(at, "migrated")]),
  );
  const copyOf = (at: string) => copies.get(at) ?? at;
  const kept = withUnread(copyOf);
  // Another name was free: the file says where each is.
  if (
    kept.unread.some((one) => one.copy !== `${join(folder, one.file)}.migrated`)
  )
    write(kept, []);
  const open = file.tasks.length;
  return {
    file: kept,
    said: [
      `the orchestrator's escalations, work records and requests were converted to ${String(open + ended.length)} tasks (${String(open)} open) and ${String(file.escalations.length)} escalations; the old files were moved aside as .migrated.`,
      ...retired.map(
        (at) =>
          `${at} was not read (nothing reads it now) and was moved aside as ${copyOf(at)}.`,
      ),
      ...left.map(
        (one) => `${one.why}; it is whole in ${copyOf(pathOf(one))}.`,
      ),
      ...said,
    ],
  };
}
