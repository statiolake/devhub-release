/**
 * The numbers of what the Orchestrator keeps: a task's (`%12`), an
 * escalation's (`!12`), a trouble's (`trouble 12`) and a gate's (`gate=12`). Each has
 * its own row of numbers, so the same one names four things, and one is never
 * taken for another's.
 */

import { isWhole } from "./wholeNumber.js";
import type { Brand } from "./brand.js";

export type TaskId = Brand<number, "TaskId">;
export type EscalationId = Brand<number, "EscalationId">;
export type TroubleId = Brand<number, "TroubleId">;
export type GateId = Brand<number, "GateId">;

/** The task something is about, or 0: it is about none (a trouble of DevHub's own). */
export type TaskIdOrNone = TaskId | 0;

/** Whether a number is one of a row: they count from 1. */
export function isNumbered(raw: unknown): raw is number {
  return isWhole(raw, 1);
}

/** The number typed as `digits`; undefined: 0, or more than nine digits, which none has. */
export function typedNumber(digits: string): number | undefined {
  const id = Number(digits);
  return isNumbered(id) && id <= 999_999_999 ? id : undefined;
}

function numbered<T extends number>(raw: number, what: string): T {
  if (!isNumbered(raw))
    throw new Error(`DevHub bug: ${String(raw)} is no number of ${what}`);
  return raw as T;
}

export const taskId = (raw: number): TaskId => numbered(raw, "a task");
export const escalationId = (raw: number): EscalationId =>
  numbered(raw, "an escalation");
export const troubleId = (raw: number): TroubleId => numbered(raw, "a trouble");
export const gateId = (raw: number): GateId => numbered(raw, "a gate");

/** `%12`: task `id` as an agent, the command line, the log and the person read it. */
export const taskMark = (id: TaskIdOrNone): string => `%${String(id)}`;

/** What `--task` is given in a command shown to an Agent: its task's number, or where to put one while none is known. */
export const taskTyped = (id: TaskId | undefined): string =>
  id === undefined ? "<タスク>" : String(id);

/** A task, as a line names it. */
export interface TitledTask {
  readonly id: TaskId;
  readonly title: string;
}

/** `%12「title」`: a task by its number and its title. */
export const taskTag = (task: TitledTask): string =>
  `${taskMark(task.id)}「${task.title}」`;

/** `%12 title`: the same where the title stands beside the number, a label's own words. */
export const taskLabel = (task: TitledTask): string =>
  `${taskMark(task.id)} ${task.title}`;

/** `gate=3`: gate `id`, for the same readers. */
export const gateMark = (id: GateId): string => `gate=${String(id)}`;

/** A task as it is typed (`12`, `#12`, `%12`, `T12`, `t12`, `task=12`): its id. */
export function parseTaskId(text: string): TaskId | undefined {
  return /^\d+$/u.test(text.trim()) ? taskIdIn(text) : parseMarkedTaskId(text);
}

/**
 * The same where a bare number is no task, or not surely one: an Agent's id
 * may begin with digits.
 */
export function parseMarkedTaskId(text: string): TaskId | undefined {
  const marked = /^(?:%|#|t|T|task=)(\d+)$/u.exec(text.trim());
  return marked === null ? undefined : taskIdIn(marked[1]!);
}

/** A gate as it is typed (`g3`, `gate=3`, `3`): its id. */
export function parseGateId(text: string): GateId | undefined {
  const digits = /^(?:g|gate=)?(\d+)$/u.exec(text.trim())?.[1];
  const id = digits === undefined ? undefined : typedNumber(digits);
  return id === undefined ? undefined : gateId(id);
}

function taskIdIn(digits: string): TaskId | undefined {
  const id = typedNumber(digits);
  return id === undefined ? undefined : taskId(id);
}
