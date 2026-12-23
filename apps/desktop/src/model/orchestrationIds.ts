/**
 * The numbers of what the Orchestrator keeps: a task's (`#12`), an
 * escalation's (`!12`), a trouble's (`T12`) and a gate's (`gate=12`). Each has
 * its own row of numbers, so the same one names four things, and one is never
 * taken for another's.
 */

import type { Brand } from "./brand.js";

export type TaskId = Brand<number, "TaskId">;
export type EscalationId = Brand<number, "EscalationId">;
export type TroubleId = Brand<number, "TroubleId">;
export type GateId = Brand<number, "GateId">;

/** The task something is about, or 0: it is about none (a trouble of DevHub's own). */
export type TaskIdOrNone = TaskId | 0;

/** The task, where there is one. */
export function taskIdOf(id: TaskIdOrNone): TaskId | undefined {
  return id === 0 ? undefined : id;
}

/** Whether a number is one of a row: they count from 1. */
export function isNumbered(raw: unknown): raw is number {
  return Number.isSafeInteger(raw) && (raw as number) >= 1;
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
