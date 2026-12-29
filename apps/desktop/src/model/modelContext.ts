/**
 * Which context of an Agent's model something was said in: its session and
 * how often that was compacted. What is said in a context is there while it
 * is the same (`modelContext`, `conversationReadings.ts`, says when it moves).
 *
 * Pure.
 */

import type { SessionId } from "./ids.js";

export interface ModelContext {
  /** Absent: its CLI has not said it yet. */
  readonly session?: SessionId;
  readonly compactions: number;
}

/** The context in one word: the log's, and a group's stored `rulesIn`. */
export function contextText({ session, compactions }: ModelContext): string {
  return `${session ?? "-"}:${String(compactions)}`;
}
