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
import type { Row } from "./row.js";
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

/** How many deleted gates the file keeps on record. */
export const EMPTIED_GATES_MAX = 30;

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
    ...file.tasks.map((one) => Math.max(one.updatedAt, one.done?.at ?? 0)),
    ...file.gates.map((one) => one.createdAt),
  );
}
