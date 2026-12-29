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
  type PendingMessage,
  type McpSignIn,
  type TurnEndEntry,
  type NoticeEntry,
  type UserEntry,
  type RequestChoice,
  type SlashCommand,
  type SendingMessage,
  type CompactionEntry,
  type Question,
  type CommandEntry,
  type SubagentInfo,
} from "./conversation.js";
import {
  applyEvents,
  applyEvent,
  TranscriptInvariantError,
} from "./transcriptFold.js";
import type { PermissionAsk, QuestionAsk } from "./conversationReadings.js";
import { expect } from "vitest";

export const READY: Extract<ConversationEvent, { type: "state" }> = {
  type: "state",
  state: { phase: "ready", turn: "none" },
};
export const RUNNING: Extract<ConversationEvent, { type: "state" }> = {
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
    entry: aUserEntry({
      id: entryId(id),
      parent: parent === null ? null : entryId(parent),
      text,
      origin: "person",
      rewindable: true,
    }),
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
    entry: aToolEntry({
      id: entryId(id),
      parent: parent === null ? null : entryId(parent),
      tool: "Bash",
      title: { verb: "Bash", target: "pwd" },
      input: { command: "pwd" },
      status: "running",
      ...fields,
    }),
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
    entry: aTurnEndEntry({
      id: entryId(id),
      outcome,
      durationMs: 1200,
      stopped,
    }),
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
      aRequestChoice({ id: "allow", label: "今回だけ許可", tone: "allow" }),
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
  return aRunningTask({
    id,
    kind: "shell",
    title: `run ${id}`,
    call: call === undefined ? undefined : entryId(call),
    stoppable: true,
  });
}

/** A whole `PendingMessage`: a test names what its case is about. */
export const aPendingMessage = (
  over: Pick<PendingMessage, "id"> & Partial<PendingMessage>,
): PendingMessage => ({
  text: "look at the tests",
  images: [],
  state: { kind: "waiting" },
  ...over,
});

/** A whole `McpSignIn`: a test names what its case is about. */
export const aMcpSignIn = (over: Partial<McpSignIn> = {}): McpSignIn => ({
  server: "docs",
  phase: "running",
  output: "",
  callback: undefined,
  failure: undefined,
  ...over,
});

/** A whole `TurnEndEntry`: a test names what its case is about. */
export const aTurnEndEntry = (
  over: Pick<TurnEndEntry, "id"> & Partial<TurnEndEntry>,
): TurnEndEntry => ({
  kind: "turn-end",
  outcome: "completed",
  detail: undefined,
  usage: undefined,
  durationMs: undefined,
  stopped: undefined,
  answers: [],
  ...over,
});

/** A whole `NoticeEntry`: a test names what its case is about. */
export const aNoticeEntry = (
  over: Pick<NoticeEntry, "id"> & Partial<NoticeEntry>,
): NoticeEntry => ({
  kind: "notice",
  parent: null,
  level: "info",
  text: "Session restarted",
  detail: undefined,
  ...over,
});

/** A whole `ToolEntry`: a test names what its case is about. */
export const aToolEntry = (
  over: Pick<ToolEntry, "id"> & Partial<ToolEntry>,
): ToolEntry => ({
  kind: "tool",
  parent: null,
  tool: "Bash",
  title: { target: "npm test" },
  input: {},
  status: "running",
  output: undefined,
  spawns: undefined,
  background: undefined,
  outsideSandbox: false,
  plan: undefined,
  change: undefined,
  asked: undefined,
  denial: undefined,
  ...over,
});

/** A whole `UserEntry`: a test names what its case is about. */
export const aUserEntry = (
  over: Pick<UserEntry, "id"> & Partial<UserEntry>,
): UserEntry => ({
  kind: "user",
  parent: null,
  text: "go",
  images: [],
  origin: "person",
  rewindable: true,
  ...over,
});

/** A whole `AssistantEntry`: a test names what its case is about. */
export const anAssistantEntry = (
  over: Pick<AssistantEntry, "id"> & Partial<AssistantEntry>,
): AssistantEntry => ({
  kind: "assistant",
  parent: null,
  blocks: [{ kind: "text", markdown: "ok" }],
  streaming: false,
  ...over,
});

/** What the person's side said, for a test that tells entries apart by their words. */
export const theySaid = (
  text: string,
  over: Partial<UserEntry> = {},
): UserEntry => aUserEntry({ id: entryId(`u:${text}`), text, ...over });

/** What an Agent said in one piece, for a test that tells entries apart by their words. */
export const agentSaid = (
  markdown: string,
  over: Partial<AssistantEntry> = {},
): AssistantEntry =>
  anAssistantEntry({
    id: entryId(`a:${markdown}`),
    blocks: [{ kind: "text", markdown }],
    ...over,
  });

/** The end of a turn, as it came out. */
export const turnOver = (
  outcome: TurnEndEntry["outcome"] = "completed",
): TurnEndEntry => aTurnEndEntry({ id: entryId(`end:${outcome}`), outcome });

/** A whole `PendingRequest`: a test names what its case is about. */
export const aPendingRequest = (
  over: Pick<PendingRequest, "id" | "subject"> & Partial<PendingRequest>,
): PendingRequest => ({
  entry: undefined,
  choices: [],
  ...over,
});

/** A whole `RequestChoice`: a test names what its case is about. */
export const aRequestChoice = (
  over: Partial<RequestChoice> = {},
): RequestChoice => ({
  id: "allow",
  label: "Allow once",
  tone: "allow",
  takesText: false,
  ...over,
});

/** The two choices a permission prompt has at the least. */
export const ALLOW_DENY: readonly RequestChoice[] = [
  aRequestChoice(),
  { id: "deny", label: "Deny", tone: "deny", takesText: true },
];

/** A whole `PermissionAsk`: a test names what its case is about. */
export const aPermissionAsk = (
  over: Partial<PermissionAsk> = {},
): PermissionAsk => ({
  request: requestId("r1"),
  what: "rm -rf build",
  choices: ALLOW_DENY,
  ...over,
});

/** A whole `QuestionAsk`: a test names what its case is about. */
export const aQuestionAsk = (over: Partial<QuestionAsk> = {}): QuestionAsk => ({
  request: requestId("q1"),
  questions: [aQuestion()],
  ...over,
});

/** A whole `RunningTask`: a test names what its case is about. */
export const aRunningTask = (over: Partial<RunningTask> = {}): RunningTask => ({
  id: "b1",
  kind: "shell",
  title: "reviewer",
  call: undefined,
  startedAt: undefined,
  stoppable: true,
  ...over,
});

/** A whole `SlashCommand`: a test names what its case is about. */
export const aSlashCommand = (
  over: Partial<SlashCommand> = {},
): SlashCommand => ({
  trigger: "/",
  name: "mcp",
  description: "",
  argumentHint: undefined,
  route: "message",
  ...over,
});

/** A whole `SendingMessage`: a test names what its case is about. */
export const aSendingMessage = (
  over: Partial<SendingMessage> = {},
): SendingMessage => ({
  id: "s1",
  text: "x",
  images: [],
  origin: "person",
  ...over,
});

/** A whole `CompactionEntry`: a test names what its case is about. */
export const aCompactionEntry = (
  over: Pick<CompactionEntry, "id"> & Partial<CompactionEntry>,
): CompactionEntry => ({
  kind: "compaction",
  parent: null,
  trigger: "manual",
  preTokens: 1000,
  postTokens: undefined,
  ...over,
});

/** A whole `Question`: a test names what its case is about. */
export const aQuestion = (over: Partial<Question> = {}): Question => ({
  id: "方式",
  header: "方式",
  text: "どちらで移行する?",
  options: [],
  multiSelect: false,
  allowsOther: true,
  ...over,
});

/** A whole `CommandEntry`: a test names what its case is about. */
export const aCommandEntry = (
  over: Pick<CommandEntry, "id"> & Partial<CommandEntry>,
): CommandEntry => ({
  kind: "command",
  parent: null,
  line: "/compact",
  output: undefined,
  failed: false,
  ...over,
});

/** A whole `SubagentInfo`: a test names what its case is about. */
export const aSubagentInfo = (
  over: Partial<SubagentInfo> = {},
): SubagentInfo => ({
  label: "Explore",
  prompt: "list src/",
  model: undefined,
  state: "running",
  takesMessages: false,
  ...over,
});

/** The start of a one-pixel PNG, in base64: enough to be told as one. */
export const PNG_START =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";

/** A picture put in a message, by its file's name. */
export const aPicture = (label = "shot.png") =>
  ({
    mediaType: "image/png",
    source: { kind: "data", base64: PNG_START },
    label,
  }) as const;
