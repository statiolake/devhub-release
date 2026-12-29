/**
 * What the store keeps: the tasks, their escalations and troubles, the plan
 * and the ledger, as one value (`TasksFile`). How it is read from disk, in
 * today's form or an older one, is `tasksStorage/`'s; the store that writes
 * it is `main/orchestrator/taskStore.ts`.
 */

import { type AgentId } from "./ids.js";
import { type GateId } from "./orchestrationIds.js";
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
 * record, so a later reference to its id is told what became of it.
 */
export interface EmptiedGate {
  readonly gate: GateId;
  readonly words: string;
  readonly at: number;
  /** Met, and what met it (`changed acme/web#1`); absent: emptied. */
  readonly how?: string;
}

/** The file's name, beside its archive (`ARCHIVE_FILE`). */
export const TASKS_FILE = "orchestrator-tasks.json";

/** How many deleted gates the file keeps on record. */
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
  /** The name of the file it was in. */
  readonly file: string;
  /** Where that file is kept as it was, this in it. */
  readonly copy: string;
  /** It, as it was stored. Absent: the whole file did not read. */
  readonly record?: unknown;
}

export interface TasksFile {
  /** The numbers the next task and the next escalation (or row on the board) get. */
  readonly nextTask: number;
  readonly nextEscalation: number;
  /** The agent assigned to the Orchestrator row, when one is. */
  readonly orchestratorAgentId?: AgentId;
  /** The DevHub version the leader last started on: a change is told to it. */
  readonly devhubVersion?: string;
  /**
   * When the last plan review (`timer.review_plan`) went to the orchestrator, epoch ms:
   * The plan review (`PLAN_REVIEW_EVERY_MS`, 30m) counts the next one from it, across launches.
   */
  readonly reviewedAt?: number;
  /** What did not read, until the person lets go of it. */
  readonly unread: readonly UnreadRecord[];
  readonly tasks: readonly Task[];
  readonly escalations: readonly Escalation[];
  /**
   * The troubles (`model/troubles.ts`): DevHub said wrong, apart from
   * the escalations, numbered apart (`trouble N`).
   */
  readonly troubles: readonly Trouble[];
  /** The number the next trouble gets. */
  readonly nextTrouble: number;
  /** The plan's gates (`model/plan.ts`), numbered apart from the tasks. */
  readonly gates: readonly Gate[];
  readonly nextGate: number;
  /** The plan's edges: `to` after `from`. */
  readonly edges: readonly PlanEdge[];
  /** The gates deleted as empty, newest last (`withoutEmptyGates`). */
  readonly emptiedGates: readonly EmptiedGate[];
  /**
   * The provenance of the sync with GitHub's "blocked by": the pairs of
   * Issues (blocked, blocker) last seen on both sides
   * (`model/issueDependencies.ts`). Only these cross a removal.
   */
  readonly issueDependencies: readonly IssuePair[];
  /**
   * The ledger (`model/row.ts`): every condition DevHub tells someone
   * about, about its subject, with how many times it was said.
   */
  readonly rows: readonly Row[];
  /**
   * The leader's memory (`model/leaderMemory.ts`): the lessons drawn from
   * the master's answers where the leader's stance and theirs parted, and
   * the person's own edits.
   */
  readonly lessons: readonly MemoryLesson[];
  /** The main leader's context the memory was last given in (`memoryCheck`). */
  readonly memoryGiven?: MemoryGiven;
  /**
   * The last lesson reading for the memory that failed (`LessonFailure`):
   * shown in the person's view of the memory; gone with the next reading
   * that succeeds.
   */
  readonly lessonFailure?: LessonFailure;
}

export const EMPTY_TASKS: TasksFile = {
  nextTask: 1,
  nextEscalation: 1,
  unread: [],
  tasks: [],
  escalations: [],
  troubles: [],
  nextTrouble: 1,
  gates: [],
  nextGate: 1,
  edges: [],
  emptiedGates: [],
  issueDependencies: [],
  rows: [],
  lessons: [],
};

/**
 * The latest moment the file records (a task's last change, a gate's
 * making): when an emptied gate's record says it went, for a change that
 * names no time of its own (the store's commit, a load).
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

/** `file` with its escalations gone over, and what was said of those that changed; unchanged where nothing was. */
export function escalationsTold(
  file: TasksFile,
  escalations: TasksFile["escalations"],
  said: readonly string[],
): ToldTasks {
  return { file: said.length === 0 ? file : { ...file, escalations }, said };
}
