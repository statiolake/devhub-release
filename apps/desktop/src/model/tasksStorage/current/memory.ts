/** The leader's stored memory (`model/leaderMemory.ts`) read back. */

import { agentIdWritten } from "../../ids.js";
import { escalationId, isNumbered } from "../../orchestrationIds.js";
import { isRecord } from "../../escalationChecks.js";
import type {
  LessonFailure,
  MemoryGiven,
  MemoryLesson,
} from "../../leaderMemory.js";

/** A stored lesson read back; undefined: it does not read. */
export function lessonFrom(value: unknown): MemoryLesson | undefined {
  if (!isRecord(value)) return undefined;
  const { text, at, from } = value;
  if (
    typeof text !== "string" ||
    text.trim() === "" ||
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    (from !== undefined &&
      (typeof from !== "number" || !Number.isInteger(from)))
  )
    return undefined;
  return { text, at, ...(from === undefined ? {} : { from }) };
}

/** A stored `LessonFailure` read back; undefined: none, or it does not read. */
export function lessonFailureFrom(value: unknown): LessonFailure | undefined {
  if (!isRecord(value)) return undefined;
  const { at, reason, from } = value;
  if (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    typeof reason !== "string" ||
    reason.trim() === "" ||
    !isNumbered(from)
  )
    return undefined;
  return { at, reason, from: escalationId(from) };
}

/** A stored `MemoryGiven` read back; undefined: none, or it does not read. */
export function memoryGivenFrom(value: unknown): MemoryGiven | undefined {
  if (!isRecord(value)) return undefined;
  const { session, compactions, lines } = value;
  const agentId = agentIdWritten(value["agentId"]);
  if (
    agentId === undefined ||
    (session !== undefined && typeof session !== "string") ||
    typeof compactions !== "number" ||
    !Number.isInteger(compactions) ||
    compactions < 0 ||
    !Array.isArray(lines) ||
    !lines.every((line) => typeof line === "string")
  )
    return undefined;
  return {
    agentId,
    ...(session === undefined ? {} : { session }),
    compactions,
    lines: lines as string[],
  };
}

/**
 * The stored memory (`TasksFile.lessons`): the lessons that read, and
 * those that do not, which are left out — said by the load
 * (`unparsedMemory`), never refusing the tasks file for them.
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
 * The load's lines for the memory: its lessons that do not read
 * (`readLessons`), its last failed reading if it does not read, and the first version's record of every answered
 * escalation (`memory`, with its `memoryGiven`), discarded once — the
 * memory keeps only lessons now, and none can be drawn from that record.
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
