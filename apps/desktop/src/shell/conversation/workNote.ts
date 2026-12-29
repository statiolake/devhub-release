/**
 * What a call's row says beside its status mark (`components/StatusMark`):
 * only what the mark cannot — that the work runs in the background, a
 * command's exit code, a state whose shape is not known at a glance. A
 * plain running or done is the mark alone.
 */

import { exitCodeWords } from "../../model/endedWords";
import {
  WORK_STATE_WORDS,
  workState,
  type ToolEntry,
  type WorkState,
} from "../../model/conversation";

/** The states whose word the row says beside the mark. */
const NAMED_STATES: ReadonlySet<WorkState> = new Set([
  "denied",
  "interrupted",
  "idle",
  "unknown",
]);

/**
 * What a call's row says at its right, beside the glyph: only what the glyph
 * does not. Undefined when there is nothing more to say.
 */
export function workNote(entry: ToolEntry): string | undefined {
  const state = workState(entry);
  const notes: string[] = [];
  if (NAMED_STATES.has(state)) notes.push(WORK_STATE_WORDS[state]);
  if (state === "running" && entry.status === "succeeded")
    notes.push("バックグラウンド");
  for (const part of entry.output ?? []) {
    if (part.kind === "command" && (part.exitCode ?? 0) !== 0)
      notes.push(exitCodeWords(part.exitCode));
  }
  return notes.length === 0 ? undefined : notes.join(" · ");
}
