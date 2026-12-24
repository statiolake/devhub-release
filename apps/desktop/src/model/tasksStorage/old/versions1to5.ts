/**
 * The tasks file's versions 1 to 5, each turned into the next and on to
 * today's (`versions6to10.ts`): the plan, the ledger, the person's answers
 * as facts. Each version's own form is written at its conversion.
 */

import { type AgentId, agentIdWritten } from "../../ids.js";
import { isNumbered, taskId, gateId } from "../../orchestrationIds.js";
import { linkName } from "../../github.js";
import { isRecord } from "../../escalationChecks.js";
import { GATE_NOTE_LIMIT, gateNote } from "../../gateRules.js";
import {
  EXTERNAL_LIMIT,
  GATE_CONDITIONS_MAX,
  type GateTerm,
  type Satisfier,
} from "../../gateTerms.js";
import {
  gateRef,
  taskRef,
  type Gate,
  type NodeRef,
  type PlanEdge,
  isTaskRef,
  refId,
} from "../../plan.js";
import type { Prioritized } from "../../priority.js";
import { withOneOffs } from "../../row.js";
import { withDirectTalk } from "../../taskAgents.js";
import type { AnswerDelivery, Task } from "../../tasks.js";
import { latestMoment, type TasksFile } from "../../tasksFile.js";
import { withGateMet, withoutEmptyGates } from "../../tasksPlan.js";
import { tasksFromJson } from "../current/file.js";
import { conditionFrom, edgeFrom, gateFrom } from "../current/plan.js";
import { answerFrom } from "../current/task.js";
import { withOneIssuePerTask } from "./oneIssuePerTask.js";
import { list, num, str } from "./values.js";
import { migrateTasksV6, migrateTasksV7 } from "./versions6to10.js";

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

/**
 * The item kinds a gate's condition had, one per outcome: `changed:` on the
 * same item now, which any of them is.
 */
const OLD_ITEM_KINDS: readonly unknown[] = [
  "issue-closed",
  "issue-reopened",
  "pr-merged",
  "pr-closed",
  "pr-approved",
];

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
  const ids = new Set(raw.map((one) => one["id"]).filter(isNumbered));
  const gates: Gate[] = [];
  const edges: PlanEdge[] = [];
  /** What it left out that did not read: said with version 5 to 6's. */
  const said: string[] = [];
  const linking = (item: string, self: number) =>
    raw.find(
      (one) =>
        isNumbered(one["id"]) &&
        one["id"] !== self &&
        !isRecord(one["done"]) &&
        list(one["links"]).some(
          (link) =>
            typeof link === "string" &&
            linkName(link).toLowerCase() === linkName(item).toLowerCase(),
        ),
    );
  const tasks = raw.map((one) => {
    const { status, waitNote, checkAt, until, wakeMet, ...rest } =
      one as Record<string, unknown>;
    const id = one["id"];
    const open = !isRecord(one["done"]);
    if (
      // What is no number stays as it is: the reader of today's form refuses it.
      !isNumbered(id) ||
      !open ||
      status !== "waiting" ||
      wakeMet !== undefined
    )
      return { ...rest, rev: 1 };
    const conditions: GateTerm[] = [];
    for (const condition of list(until)) {
      if (isRecord(condition) && condition["kind"] === "task-done") {
        const after = condition["task"];
        if (!isNumbered(after) || !ids.has(after) || after === id) continue;
        const edge: PlanEdge = {
          from: taskRef(taskId(after)),
          to: taskRef(taskId(id)),
        };
        if (closesCycle(edges, edge)) continue;
        edges.push(edge);
        continue;
      }
      // A one-outcome kind is `changed:` now, as version 5 to 6 has it.
      const read = conditionFrom(
        isRecord(condition) && OLD_ITEM_KINDS.includes(condition["kind"])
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
      conditions.push({
        kind: "external",
        what: note.slice(0, EXTERNAL_LIMIT),
      });
    if (conditions.length === 0) return { ...rest, rev: 1 };
    const item = conditions.find(
      (condition): condition is GateTerm & { item: string } =>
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
                  name: `owner of ${linkName(item.item)}`,
                }
              : { kind: "task" as const, task: taskId(task["id"] as number) };
          })()
        : { kind: "party", name: "unknown" };
    // A party satisfier is a guess, and its note says so
    // (`withGuessedSatisfier`): the clock and a linking task are not.
    const gate: Gate = {
      id: gateId(gates.length + 1),
      conditions: conditions.slice(0, GATE_CONDITIONS_MAX),
      by,
      ...(by.kind === "party"
        ? { note: withGuessedSatisfier(note) }
        : note === undefined || note === ""
          ? {}
          : { note: gateNote(note) }),
      createdAt: num(one["updatedAt"]) ?? num(one["createdAt"]) ?? 0,
    };
    gates.push(gate);
    edges.push({
      from: gateRef(gate.id),
      to: taskRef(taskId(id)),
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
 * Version 2 → 3 (`TASKS_FILE_VERSION`): the ledger (`model/row.ts`).
 * What DevHub told the leader about a task was the task's own (`notices`,
 * each with its `turns`), and so was what it told the task's member
 * (`events`: a `key`, `delivered` once taken); each is one row of the
 * file's `standings` now, about the task (`task N`) — a notice's `turns`
 * its `given`, an event's kind and marks its key's first word and the
 * rest, given once delivered. A done task's go with it when the store
 * writes the file (`withoutClosedRows`). A stored one that does not read is carried as it is,
 * about its task, for the load to say (`unparsedRows`): never dropped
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
      readonly agentId: AgentId;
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
  const agent = agentIdWritten(prompt?.["agentId"]);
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
      agent !== undefined &&
      typeof prompt?.["requestId"] === "string"
    )
      return {
        kind: kind === "permission" ? "permission" : "question",
        agentId: agent,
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
  const askedBy = agentIdWritten(asked?.[2]);
  if (asked !== null && askedBy !== undefined)
    return {
      kind: asked[1] === "permission" ? "permission" : "question",
      agentId: askedBy,
      requestId: asked[3]!,
    };
  const bug = /^devhub-bug (.+)$/u.exec(rule);
  if (bug !== null) return { kind: "bug", subject: bug[1]! };
  if (OLD_LEADER_KINDS.has(rule.split(" ")[0]!)) return "gone";
  // Not one this DevHub knows: kept, as the DevHub bug it is, never
  // dropped or guessed.
  return { kind: "bug", subject: `unknown-rule ${rule}` };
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
 * were `person.*` — as the facts version 6 keeps (`AnswerDelivery`);
 * undefined: it does not read.
 */
function answerFacts(one: unknown): AnswerDelivery | undefined {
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
        .flatMap((one) => edgeFrom(one) ?? [])
        .flatMap(({ from, to }) =>
          !isTaskRef(from) && refId(from) === id && isTaskRef(to)
            ? [refId(to)]
            : [],
        );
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
        if (isRecord(one) && OLD_ITEM_KINDS.includes(one["kind"]))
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
    isTaskRef(ref) ? taskIds.has(refId(ref)) : gateIds.has(refId(ref));
  const edges = list(value["edges"]).filter((one) => {
    const edge = edgeFrom(one);
    if (edge !== undefined && there(edge.from) && there(edge.to)) return true;
    const lane =
      edge !== undefined &&
      [edge.from, edge.to].some(
        (ref) => !isTaskRef(ref) && lanes.has(refId(ref)),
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
 * The contact agent of a question kept from before there was one: the
 * task's most recently active agent (seen, stopped or bound last).
 */
function latestAgentOf(
  agents: readonly {
    readonly agentId: AgentId;
    readonly boundAt: number;
    readonly seenAt?: number;
    readonly stoppedAt?: number;
  }[],
): AgentId | undefined {
  let best: { id: AgentId; at: number } | undefined;
  for (const one of agents) {
    const at = Math.max(one.boundAt, one.seenAt ?? 0, one.stoppedAt ?? 0);
    if (best === undefined || at >= best.at) best = { id: one.agentId, at };
  }
  return best?.id;
}

/**
 * Version 5 → 6 (`TASKS_FILE_VERSION`): what the reader took from older
 * shapes on every load is converted here, once, and the reader reads only
 * what is kept now.
 *
 * - **The person's answers for the leader** are facts (`AnswerDelivery`),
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
  const talk = new Map<AgentId, number>();
  const escalations = list(value["escalations"]).flatMap((one) => {
    if (!isRecord(one)) return [one];
    const direct =
      typeof one["rule"] === "string"
        ? /^direct-mode agent=(\S+)$/u.exec(one["rule"])
        : null;
    const talking = agentIdWritten(direct?.[1]);
    if (talking === undefined) return [withKind(one)];
    if (one["answer"] === undefined && one["withdrawn"] === undefined)
      talk.set(talking, num(one["createdAt"]) ?? 0);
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
      isNumbered(gate["id"]) &&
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
      file = withGateMet(file, gateId(gate.id), gate.how, gate.at, false);
  file = withoutEmptyGates(file, latestMoment(file));
  const links = withOneIssuePerTask(value, file, now);
  file = links.file;
  said.push(...links.said);
  const lanes = laneGates(value);
  if (lanes.length > 0) {
    file = {
      ...file,
      rows: withOneOffs(
        file.rows,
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

/** The words a gate made from a wait carries: its satisfier was a guess. */
export const GUESSED_SATISFIER_NOTE =
  "(made from a wait, its satisfier a guess: task gate edit --by names the real one)";

/** `note`, with the guessed satisfier said after it, within a gate note's limit. */
export function withGuessedSatisfier(note: string | undefined): string {
  const room = GATE_NOTE_LIMIT - GUESSED_SATISFIER_NOTE.length - 1;
  return note === undefined || note === ""
    ? GUESSED_SATISFIER_NOTE
    : `${[...note].slice(0, room).join("")} ${GUESSED_SATISFIER_NOTE}`;
}
