/** The leader's stored memory (`model/leaderMemory.ts`) read back. */

import { isWhole } from "../../wholeNumber.js";
import { finiteNumber } from "../../jsonValue.js";
import { isRecord, isStringList } from "../../record.js";
import {
  type AgentId,
  asSessionId,
  type EscalationId,
  readId,
} from "../../ids.js";
import type {
  LessonFailure,
  MemoryGiven,
  MemoryLesson,
} from "../../leaderMemory.js";

export function lessonFrom(value: unknown): MemoryLesson | undefined {
  if (!isRecord(value)) return undefined;
  const { text } = value;
  const fromId = readId<EscalationId>(value["fromId"]);
  const at = finiteNumber(value.at);
  if (
    typeof text !== "string" ||
    text.trim() === "" ||
    at === undefined ||
    (value["fromId"] !== undefined && fromId === undefined)
  )
    return undefined;
  return { text, at, ...(fromId === undefined ? {} : { fromId }) };
}

export function lessonFailureFrom(value: unknown): LessonFailure | undefined {
  if (!isRecord(value)) return undefined;
  const { reason } = value;
  const fromId = readId<EscalationId>(value["fromId"]);
  const at = finiteNumber(value.at);
  if (
    at === undefined ||
    typeof reason !== "string" ||
    reason.trim() === "" ||
    fromId === undefined
  )
    return undefined;
  return { at, reason, fromId };
}

export function memoryGivenFrom(value: unknown): MemoryGiven | undefined {
  if (!isRecord(value)) return undefined;
  const { compactions, lines } = value;
  const sessionId = asSessionId(value["session"]);
  const agentId = readId<AgentId>(value["agentId"]);
  if (
    agentId === undefined ||
    (value["session"] !== undefined && sessionId === undefined) ||
    !isWhole(compactions, 0) ||
    !isStringList(lines)
  )
    return undefined;
  return {
    agentId,
    ...(sessionId === undefined ? {} : { session: sessionId }),
    compactions,
    lines: lines as string[],
  };
}

/**
 * The lessons that do not read are left out and said by the load
 * (`unparsedMemory`): the tasks file is never refused for them.
 */
export function readLessons(value: unknown): {
  readonly lessons: readonly MemoryLesson[];
  readonly unparsed: readonly unknown[];
} {
  if (!Array.isArray(value)) return { lessons: [], unparsed: [] };
  const lessons: MemoryLesson[] = [];
  const unparsed: unknown[] = [];
  for (const one of value as unknown[]) {
    const lesson = lessonFrom(one);
    if (
      lesson === undefined ||
      lessons.some((kept) => kept.text === lesson.text)
    )
      unparsed.push(one);
    else lessons.push(lesson);
  }
  return { lessons, unparsed };
}

/**
 * The load's lines for the memory: what of it does not read, and the first
 * version's record of every answered escalation (`memory`), discarded once —
 * the memory keeps only lessons now, and none can be drawn from that record.
 */
export function unparsedMemory(value: unknown): readonly string[] {
  if (!isRecord(value)) return [];
  const said: string[] = [];
  const old = value["memory"];
  if (old !== undefined)
    said.push(
      `the leader's memory of the first version (${Array.isArray(old) ? `${String(old.length)} answered escalations` : "not a list"}) was discarded: the memory keeps only the lessons a quick_text step draws from the master's answers now`,
    );
  const raw = value["lessons"];
  if (raw !== undefined && !Array.isArray(raw))
    said.push(
      `the leader's memory is not a list and was left out: ${JSON.stringify(raw)}`,
    );
  for (const one of readLessons(raw).unparsed)
    said.push(
      `a line of the leader's memory does not read (or repeats another) and was left out: ${JSON.stringify(one)}`,
    );
  const failure = value["lessonFailure"];
  if (failure !== undefined && lessonFailureFrom(failure) === undefined)
    said.push(
      `the last failed lesson reading of the leader's memory does not read and was left out: ${JSON.stringify(failure)}`,
    );
  return said;
}
