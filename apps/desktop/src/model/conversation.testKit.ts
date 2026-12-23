/** Entries and events a test makes a conversation of. */

import {
  type ConversationEvent,
  entryId,
  type AssistantEntry,
  type ToolEntry,
  type TurnStopped,
  type PendingRequest,
  requestId,
  type Transcript,
  EMPTY_TRANSCRIPT,
  type TranscriptEntry,
  type RunningTask,
} from "./conversation.js";
import {
  applyEvents,
  applyEvent,
  TranscriptInvariantError,
} from "./transcriptFold.js";
import { expect } from "vitest";

export const READY: ConversationEvent = {
  type: "state",
  state: { phase: "ready", turn: "none" },
};
export const RUNNING: ConversationEvent = {
  type: "state",
  state: { phase: "ready", turn: "running" },
};

export function user(
  id: string,
  text: string,
  parent: string | null = null,
): ConversationEvent {
  return {
    type: "entry",
    entry: {
      kind: "user",
      id: entryId(id),
      parent: parent === null ? null : entryId(parent),
      text,
      images: [],
      origin: "person",
      rewindable: true,
    },
  };
}

export function assistant(
  id: string,
  blocks: AssistantEntry["blocks"],
  streaming: boolean,
  parent: string | null = null,
): ConversationEvent {
  return {
    type: "entry",
    entry: {
      kind: "assistant",
      id: entryId(id),
      parent: parent === null ? null : entryId(parent),
      blocks,
      streaming,
    },
  };
}

export function tool(
  id: string,
  fields: Partial<Omit<ToolEntry, "kind" | "id" | "parent">> = {},
  parent: string | null = null,
): ConversationEvent {
  return {
    type: "entry",
    entry: {
      kind: "tool",
      id: entryId(id),
      parent: parent === null ? null : entryId(parent),
      tool: "Bash",
      title: "Bash: pwd",
      input: { command: "pwd" },
      status: "running",
      output: undefined,
      spawns: undefined,
      background: undefined,
      outsideSandbox: false,
      plan: undefined,
      denial: undefined,
      change: undefined,
      asked: undefined,
      ...fields,
    },
  };
}

export function delta(
  id: string,
  block: number,
  text: string,
): ConversationEvent {
  return { type: "text-delta", entry: entryId(id), block, text };
}

export function turnEnd(
  id: string,
  outcome: "completed" | "interrupted" | "failed",
  stopped?: TurnStopped,
): ConversationEvent {
  return {
    type: "entry",
    entry: {
      kind: "turn-end",
      id: entryId(id),
      outcome,
      detail: undefined,
      usage: undefined,
      durationMs: 1200,
      stopped,
      answers: [],
    },
  };
}

export function permission(
  id: string,
  about: string | undefined,
): PendingRequest {
  return {
    id: requestId(id),
    entry: about === undefined ? undefined : entryId(about),
    subject: {
      kind: "tool",
      tool: "Bash",
      title: "Bash: pwd",
      input: { command: "pwd" },
      reason: undefined,
    },
    choices: [
      { id: "allow", label: "今回だけ許可", tone: "allow", takesText: false },
      { id: "deny", label: "Deny", tone: "deny", takesText: true },
    ],
  };
}

export function fold(...events: ConversationEvent[]): Transcript {
  return applyEvents(EMPTY_TRANSCRIPT, events);
}

export function entry(transcript: Transcript, id: string): TranscriptEntry {
  const found = transcript.entries.find((candidate) => candidate.id === id);
  if (found === undefined)
    throw new Error(`no entry ${id} in the test transcript`);
  return found;
}

export function refused(
  transcript: Transcript,
  event: ConversationEvent,
  pattern: RegExp,
): void {
  expect(() => applyEvent(transcript, event)).toThrow(TranscriptInvariantError);
  expect(() => applyEvent(transcript, event)).toThrow(pattern);
}

export function running(...tasks: RunningTask[]): ConversationEvent {
  return { type: "background-tasks", tasks };
}

export function shell(id: string, call: string | undefined): RunningTask {
  return {
    id,
    kind: "shell",
    title: `run ${id}`,
    call: call === undefined ? undefined : entryId(call),
    startedAt: undefined,
    stoppable: true,
  };
}
