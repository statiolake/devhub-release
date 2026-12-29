/**
 * Which context of an Agent's model something was said in, as one string: its
 * session and how often that was compacted. What is said in a context is there
 * while the key is the same (`contextKey`, `conversationReadings.ts`, says
 * when it moves).
 *
 * The one place that writes the key and reads it.
 *
 * Pure.
 */

import { type SessionId, sessionId } from "./ids.js";

export interface ModelContext {
  /** Absent: its CLI has not said it yet. */
  readonly session?: SessionId;
  readonly compactions: number;
}

const NO_SESSION = "-";

export function keyOfContext({ session, compactions }: ModelContext): string {
  return `${session ?? NO_SESSION}:${String(compactions)}`;
}

/** The context `key` (`keyOfContext`) names. */
export function contextOfKey(key: string): ModelContext {
  const at = key.lastIndexOf(":");
  const session = key.slice(0, at);
  return {
    ...(session === NO_SESSION ? {} : { session: sessionId(session) }),
    compactions: Number(key.slice(at + 1)),
  };
}
