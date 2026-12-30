/**
 * What the store of the tasks (`main/orchestrator/taskStore.ts`) keeps. How it
 * is read from disk, in today's form or an older one, is `tasksStorage/`'s.
 */

import type { AgentId, GateId } from "./ids.js";
import type { GateNumber } from "./orchestrationNumbers.js";
import type { IssuePair } from "./issueDependencies.js";
import type { Escalation } from "./escalations.js";
import { conditionKey, type Row } from "./row.js";
import type { Condition } from "./condition.js";
import { mapped } from "./mapped.js";
import type { Trouble } from "./troubles.js";
import type {
  LessonFailure,
  MemoryLesson,
  MemoryGiven,
} from "./leaderMemory.js";
import type { Gate, PlanEdge } from "./plan.js";
import type { Task } from "./tasks.js";

/**
 * A gate deleted (`withoutEmptyGates`, `withGateMet`): the file's own
 * record, so a later reference to it is told what became of it.
 */
export interface EmptiedGate {
  readonly gateId: GateId;
  readonly number: GateNumber;
  readonly words: string;
  readonly at: number;
  /** Met, and what met it (`changed acme/web#1`); absent: emptied. */
  readonly how?: string;
}

export const TASKS_FILE = "orchestrator-tasks.json";

export const EMPTIED_GATES_MAX = 30;

/**
 * Something the file, or one before it, held that did not read: kept here from
 * then on, so that every start knows that what the tasks hold is not all there
 * was. Until the person lets go of it, no task's folder and no worktree of
 * finished work is taken (`TaskStore.lost`).
 */
export interface UnreadRecord {
  /** Which it is, as the person is told it (`タスク「a」（番号 0）`); for a whole file, why it does not read. */
  readonly shown: string;
  readonly file: string;
  /** Where that file is kept as it was, this in it. */
  readonly copy: string;
  /** It, as it was stored. Absent: the whole file did not read. */
  readonly record?: unknown;
}

export interface NextNumbers {
  readonly task: number;
  readonly escalation: number;
  readonly trouble: number;
  readonly gate: number;
}

export interface TasksFile {
  /** The number each kind's next one takes: none is given twice. */
  readonly nextNumbers: NextNumbers;
  readonly orchestratorAgentId?: AgentId;
  /** The DevHub version the leader last started on: a change is told to it. */
  readonly devhubVersion?: string;
  /**
   * When the last plan review (`timer.review_plan`) went to the orchestrator,
   * epoch ms.
   */
  readonly reviewedAt?: number;
  readonly unread: readonly UnreadRecord[];
  readonly tasks: readonly Task[];
  readonly escalations: readonly Escalation[];
  readonly troubles: readonly Trouble[];
  readonly gates: readonly Gate[];
  readonly edges: readonly PlanEdge[];
  /** The newest is last. */
  readonly emptiedGates: readonly EmptiedGate[];
  readonly issueDependencies: readonly IssuePair[];
  readonly rows: readonly Row[];
  readonly lessons: readonly MemoryLesson[];
  readonly memoryGiven?: MemoryGiven;
  readonly lessonFailure?: LessonFailure;
}

export const EMPTY_TASKS: TasksFile = {
  nextNumbers: { task: 1, escalation: 1, trouble: 1, gate: 1 },
  unread: [],
  tasks: [],
  escalations: [],
  troubles: [],
  gates: [],
  edges: [],
  emptiedGates: [],
  issueDependencies: [],
  rows: [],
  lessons: [],
};

/**
 * The latest moment the file records, for a change that names no time of its
 * own (the store's commit, a load).
 */
export function latestMoment(file: TasksFile): number {
  return Math.max(
    0,
    ...file.tasks.map((one) => one.updatedAt),
    ...file.gates.map((one) => one.createdAt),
  );
}

/**
 * `file` with `change` made to every condition it keeps — each row's, and that
 * of each escalation and trouble raised on one, which stands while its row does
 * — so all of one condition stay one; itself where nothing changed.
 */
export function withConditions(
  file: TasksFile,
  change: <C extends Condition>(one: C) => C,
): TasksFile {
  const on = <T extends { readonly condition?: Condition }>(one: T): T => {
    const condition = one.condition && change(one.condition);
    return condition === one.condition ? one : { ...one, condition };
  };
  const escalations = mapped(file.escalations, on);
  const troubles = mapped(file.troubles, on);
  const rows = mapped(file.rows, change);
  if (
    escalations === file.escalations &&
    troubles === file.troubles &&
    rows === file.rows
  )
    return file;
  return {
    ...file,
    escalations,
    troubles,
    // Two that are one condition now: that one, once.
    rows:
      rows === file.rows
        ? rows
        : [
            ...new Map(
              [...rows].reverse().map((one) => [conditionKey(one), one]),
            ).values(),
          ].reverse(),
  };
}

/** The file as it is to be, with a line per thing changed, for whoever is told of it. */
export interface ToldTasks {
  readonly file: TasksFile;
  readonly said: readonly string[];
}

export function escalationsTold(
  file: TasksFile,
  escalations: TasksFile["escalations"],
  said: readonly string[],
): ToldTasks {
  return { file: said.length === 0 ? file : { ...file, escalations }, said };
}
