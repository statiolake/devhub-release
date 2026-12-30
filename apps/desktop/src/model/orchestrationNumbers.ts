/**
 * What a person and an Agent call the things the Orchestrator keeps: a task
 * (`%12`), an escalation (`!12`), a trouble (`trouble 12`) and a gate
 * (`gate=12`). Each kind has its own row of numbers, so the same one names four
 * things. They are labels: what is typed is turned into an id where it is read
 * (`ids.ts`), and nothing is held or looked up by its number.
 */

import { isWhole } from "./wholeNumber.js";
import type { Brand } from "./brand.js";

export type TaskNumber = Brand<number, "TaskNumber">;
export type EscalationNumber = Brand<number, "EscalationNumber">;
export type TroubleNumber = Brand<number, "TroubleNumber">;
export type GateNumber = Brand<number, "GateNumber">;

/** They count from 1. */
export function isNumbered(raw: unknown): raw is number {
  return isWhole(raw, 1);
}

/** Undefined: 0, or more than nine digits, which none has. */
export function typedNumber<N extends number>(digits: string): N | undefined {
  const number = Number(digits);
  return isNumbered(number) && number <= 999_999_999
    ? (number as N)
    : undefined;
}

/** `%12`, for an agent, the command line, the log and the person. */
export const taskMark = (number: TaskNumber): string => `%${String(number)}`;

/** In a command shown to an Agent: where to put a number while none is known. */
export const taskTyped = (number: TaskNumber | undefined): string =>
  number === undefined ? "<タスク>" : String(number);

export interface TitledTask {
  readonly number: TaskNumber;
  readonly title: string;
}

/** `%12「title」`. */
export const taskTag = (task: TitledTask): string =>
  `${taskMark(task.number)}「${task.title}」`;

/** `%12 title`: a label's own words. */
export const taskLabel = (task: TitledTask): string =>
  `${taskMark(task.number)} ${task.title}`;

/** `gate=3`, for the same readers as `taskMark`. */
export const gateMark = (number: GateNumber): string =>
  `gate=${String(number)}`;

/** `ゲート 3`, for the person. */
export const gateWords = (number: GateNumber): string =>
  `ゲート ${String(number)}`;

/** As it is typed: `12`, `#12`, `%12`, `T12`, `t12`, `task=12`. */
export function parseTaskNumber(text: string): TaskNumber | undefined {
  return /^\d+$/u.test(text.trim())
    ? typedNumber(text)
    : parseMarkedTaskNumber(text);
}

/**
 * Where a bare number is no task, or not surely one: an Agent's id may begin
 * with digits.
 */
export function parseMarkedTaskNumber(text: string): TaskNumber | undefined {
  const marked = /^(?:%|#|t|T|task=)(\d+)$/u.exec(text.trim());
  return marked === null ? undefined : typedNumber(marked[1]!);
}

/** As it is typed: `g3`, `gate=3`, `3`. */
export function parseGateNumber(text: string): GateNumber | undefined {
  const digits = /^(?:g|gate=)?(\d+)$/u.exec(text.trim())?.[1];
  return digits === undefined ? undefined : typedNumber(digits);
}
