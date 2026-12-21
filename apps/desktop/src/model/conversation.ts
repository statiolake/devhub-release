/**
 * The conversation of a GUI Agent, normalized: one shape for Claude and Codex.
 *
 * A protocol adapter turns what its CLI prints into `ConversationEvent`s, and
 * `applyEvent` folds them into a `Transcript`. That fold is the only one.
 * main holds the true Transcript and folds every event into it; the page takes
 * a snapshot and folds the events that follow into its copy — with this same
 * function, because a second reducer on the page would be a second path that
 * says the same thing, and one of the two would drift.
 *
 * Nothing here does I/O, and nothing here knows which CLI is on the other end.
 * The page draws what is here without asking which adapter produced it.
 *
 * # What the fold refuses
 *
 * An event is the adapter's claim about the conversation. An event that cannot
 * be true of the Transcript it lands on — a delta for an entry that does not
 * exist, an entry that changes its kind, a request about a tool call nobody
 * made — means the adapter's bookkeeping has broken, and the fold throws
 * `TranscriptInvariantError` rather than drawing something plausible. The
 * adapter's caller turns that into a broken conversation at its one root.
 *
 * What the *CLI* says that DevHub does not understand is a different thing
 * and is not refused here: the adapter reports it as a `notice` entry (an
 * unknown event) or as `state: broken` (a known event of the wrong shape).
 * Both arrive as ordinary events, and the fold records them like any other.
 *
 * # What the fold does not infer
 *
 * Every event says one thing and the fold records exactly that thing. A
 * `turn-end` entry does not end the turn in `state`; a finished tool does not
 * close the request about it. The adapter sends each fact it knows, so there
 * is one place each fact comes from.
 */

import type { AgentStatus } from "./domain.js";
import type { FormField } from "./elicitationForm.js";
import type { AgentGoal, GoalControls } from "./goal.js";
import { NOTICE_WORDS } from "./noticeWords.js";
import {
  SendLedger,
  type SendAccount,
  type WholeRead,
  wholeReadOf,
} from "./sendLedger.js";

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type EntryId = Brand<string, "EntryId">;
export type RequestId = Brand<string, "RequestId">;

export function entryId(raw: string): EntryId {
  return raw as EntryId;
}

export function requestId(raw: string): RequestId {
  return raw as RequestId;
}

/** JSON as it came off the wire, kept for display (tool input, raw events). */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * An image in the conversation: one the person attached to a message, or one
 * a tool gave back (a screenshot, a picture it read).
 */
export interface ImageRef {
  /** `image/png` and the like; `image/*` when the CLI did not say. */
  readonly mediaType: string;
  readonly source: ImageSource;
  /** What the image is called, for a reader who cannot see it: a file name, or `image`. */
  readonly label: string;
}

/**
 * Where an image's pixels are. `data` and `url` the page can draw; `file` is
 * a path on the Agent's machine, which the page cannot open, so it is named
 * and not drawn.
 */
export type ImageSource =
  | { readonly kind: "data"; readonly base64: string }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "file"; readonly path: string };

/** The kinds of image a person can send: the ones both CLIs' models take. */
export const SENDABLE_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

/**
 * Images a page says the person attached, checked: each its own bytes, of a
 * kind a model takes. Anything else is refused, with what was wrong.
 */
export function attachedImages(value: unknown): readonly ImageRef[] {
  if (!Array.isArray(value)) throw new Error("attached images are not a list");
  return value.map((each: unknown, index) => {
    const image = each as Partial<ImageRef> | null;
    const source = image?.source as Partial<ImageSource> | undefined;
    if (
      typeof image?.mediaType !== "string" ||
      !(SENDABLE_IMAGE_TYPES as readonly string[]).includes(image.mediaType) ||
      typeof image.label !== "string" ||
      source?.kind !== "data" ||
      typeof (source as { base64?: unknown }).base64 !== "string"
    ) {
      throw new Error(
        `attached image ${index} is not a PNG, JPEG, GIF or WebP image's own bytes`,
      );
    }
    return {
      mediaType: image.mediaType,
      source: { kind: "data", base64: (source as { base64: string }).base64 },
      label: image.label,
    };
  });
}

export type TranscriptEntry =
  | UserEntry
  | AnswerEntry
  | CommandEntry
  | AssistantEntry
  | ToolEntry
  | NoticeEntry
  | CompactionEntry
  | TurnEndEntry;

/**
 * Who had DevHub queue a message for an Agent (`AgentInjectionQueue`):
 * a template (`injection`, the configured agent actions), a `devhub --tell`
 * command (`command`: `agent send`, a start's `--prompt`), the Review tab's
 * send before it was the Review extension's (`review`: no sender writes it
 * now; a line written then still says it), an extension (`extension`), the orchestrator agent's
 * fork request (`orchestrator`), or DevHub's orchestrator loop delivering
 * its events (`event`) — and, of those, the message that carried the
 * delivery leaders' summaries to the main leader in a session written before
 * DevHub stopped sending them (`fork-summary`: no sender writes it now; a
 * line written then still says it, and shows as any other);
 * and the person's comments on elements of a page in DevHub's browser,
 * sent from its comments drawer (`browser-comments`, `docs/browser.md`);
 * and a Workspace's group chat starting a member's group turn (`group`,
 * `docs/group-chat.md`); and the person's own words that DevHub's loop
 * carries to an agent to act on — an answer, an instruction, a request
 * (`person-words`, `personDeliveries`) — written apart from its events so
 * that the pane says whose words they are (`EntryView.tsx`).
 */
export const INJECTED_ORIGINS = [
  "injection",
  "command",
  "review",
  "extension",
  "orchestrator",
  "event",
  "fork-summary",
  "browser-comments",
  "group",
  "person-words",
] as const;
export type InjectedOrigin = (typeof INJECTED_ORIGINS)[number];

/**
 * Whom DevHub wrote a user message for: the person (at the composer), one
 * of the queued senders (`INJECTED_ORIGINS`), or the person again, by
 * DevHub on their behalf, once a usage limit that stopped the Agent had
 * reset (`after-limit`, see `LimitResume`) or once its CLI was started
 * again after a failure stopped its turn (`after-stop`,
 * `resumeAfterStopMessage`), or
 * DevHub compacting an idle
 * conversation before its prompt cache went cold (`auto-compact`). Written
 * into the line itself, so a replay says the same.
 */
export const SENT_ORIGINS = [
  "person",
  ...INJECTED_ORIGINS,
  "after-limit",
  "auto-compact",
  "after-stop",
] as const;
export type SentOrigin = (typeof SENT_ORIGINS)[number];

export function isSentOrigin(value: unknown): value is SentOrigin {
  return (SENT_ORIGINS as readonly unknown[]).includes(value);
}

export type UserOrigin = SentOrigin | "other";

export interface UserEntry {
  readonly kind: "user";
  readonly id: EntryId;
  readonly parent: EntryId | null;
  readonly text: string;
  readonly images: readonly ImageRef[];
  /**
   * Who made the Agent say it: the person (at the composer, or at the CLI's
   * terminal in a session read back), a template injection, DevHub for the
   * person once a usage limit reset (`after-limit`), or `other` —
   * something that reached the Agent as a user message DevHub did not send
   * (the CLI or its harness passing on another session's message, a
   * subagent's report, a plugin's prompt). The adapter says, from what DevHub
   * knows it sent.
   */
  readonly origin: UserOrigin;
  /**
   * Whether the CLI can cut the conversation right before this message, when
   * its session can take turns back at all (`SessionFacts.canRewind`). The
   * adapter says: a Codex thread is cut by turns, so only the message that
   * started a turn is a place to cut; a Claude session is cut after any
   * message it holds.
   */
  readonly rewindable: boolean;
  /**
   * The message DevHub wrote that this is (`SendingMessage.id`), when it is
   * one: the CLI echoed it, or the end of its turn drew it. Absent for what
   * DevHub did not write live (the past of a session, another's message).
   */
  readonly send?: string;
}

/**
 * The person's answer to questions the Agent asked (Claude's AskUserQuestion,
 * Codex's requestUserInput), drawn as their message. The adapter derives it
 * from what its CLI records of the answer, so a replay and a resumed session
 * draw it from the same record the live answer came from.
 */
export interface AnswerEntry {
  readonly kind: "answer";
  readonly id: EntryId;
  readonly parent: EntryId | null;
  /** One per question, in the order they were asked. */
  readonly answers: readonly QuestionAnswer[];
}

/** A question a call asked, as it was asked, and how the person answered it. */
export interface AskedQuestion {
  readonly question: Question;
  readonly answer: QuestionAnswer;
}

export interface QuestionAnswer {
  readonly header: string;
  readonly question: string;
  /** The options chosen, by label, in the order the answer gave them. */
  readonly chosen: readonly string[];
  /** What the person wrote instead of (or beside) an option, as written. */
  readonly written: string | undefined;
  /** The person's note on their choice, when they added one. */
  readonly notes: string | undefined;
  /** The question asked for a secret, whose answer is not drawn. */
  readonly secret: boolean;
}

/**
 * An answer as a question's options read it: what names an option is chosen,
 * and anything else is what the person wrote.
 */
export function answerTo(
  question: Question,
  given: readonly string[],
  notes: string | undefined,
  secret: boolean,
): QuestionAnswer {
  const labels = new Set(question.options.map((option) => option.label));
  const written = given.filter((each) => !labels.has(each) && each !== "");
  return {
    header: question.header,
    question: question.text,
    chosen: secret ? [] : given.filter((each) => labels.has(each)),
    written: secret || written.length === 0 ? undefined : written.join("\n"),
    notes: secret ? undefined : notes,
    secret,
  };
}

/**
 * A command the CLI ran itself rather than the model — a slash command
 * (`/model sonnet`), a shell-mode line (`! ls`) — and what it printed.
 */
export interface CommandEntry {
  readonly kind: "command";
  readonly id: EntryId;
  readonly parent: null;
  /** As typed: `/model sonnet`, `! ls`. Absent when only its output was recorded. */
  readonly line: string | undefined;
  /** What it printed, once it has. */
  readonly output: string | undefined;
  /** It printed an error. */
  readonly failed: boolean;
  /** The message DevHub wrote that invoked it, when DevHub wrote one (`UserEntry.send`). */
  readonly send?: string;
}

export interface AssistantEntry {
  readonly kind: "assistant";
  readonly id: EntryId;
  readonly parent: EntryId | null;
  readonly blocks: readonly AssistantBlock[];
  /** Deltas land only while this is true. */
  readonly streaming: boolean;
}

export const TOOL_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "denied",
  "interrupted",
] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];

export interface ToolEntry {
  readonly kind: "tool";
  readonly id: EntryId;
  readonly parent: EntryId | null;
  readonly tool: string;
  /** The Agent's own words for the call: `Bash: npm test`, `Edit: src/x.ts`. */
  readonly title: string;
  readonly input: JsonValue;
  readonly status: ToolStatus;
  readonly output: ToolOutput | undefined;
  /** Set on a call that starts a subagent; that subagent's entries name this one as their parent. */
  readonly spawns: SubagentInfo | undefined;
  /**
   * Set on a call that started a background task other than a subagent (a
   * command run in the background): how that task stands. A subagent's
   * stands in `spawns.state`; the same news ends either.
   */
  readonly background: BackgroundTask | undefined;
  /**
   * The call asked to run outside the CLI's sandbox (Claude's Bash with
   * `dangerouslyDisableSandbox`). Drawn quietly: it is an everyday thing.
   */
  readonly outsideSandbox: boolean;
  /** The plan the call set (Claude's TodoWrite), whole, as it stands after it. */
  readonly plan: readonly PlanStep[] | undefined;
  /**
   * The change the call makes to files (Claude's Edit, MultiEdit and Write;
   * Codex's file changes), as unified diffs: what its input asks for from
   * the moment it is made, and the CLI's own patch once its result gives
   * one. Drawn as the call's readable view, whatever its status.
   */
  readonly change: readonly FileDiff[] | undefined;
  /**
   * The questions the call asked the person (Claude's AskUserQuestion), each
   * with the answer it was given, once it has one: drawn in the call's fold
   * for reference, every option and preview with the chosen ones checked.
   * The answer itself is drawn once, as the person's (`AnswerEntry`).
   */
  readonly asked: readonly AskedQuestion[] | undefined;
  /**
   * The call was refused by the CLI's own permission check (a rule, auto
   * mode's classifier), not by the person: who refused it and why.
   */
  readonly denial: Denial | undefined;
  /**
   * Set on a call that runs a workflow (Claude's Workflow tool): its phases
   * and agents as the CLI last reported them, live and after a resume.
   */
  readonly workflow?: WorkflowRun | undefined;
}

/** A multi-agent workflow a call started, as its CLI reports it. */
export interface WorkflowRun {
  /** The script's own name (`meta.name`). */
  readonly name: string | undefined;
  /** What it is for, in its own words. */
  readonly description: string | undefined;
  readonly state: "running" | "completed" | "failed" | "stopped";
  /** In the script's order; an agent's `phase` is one of their indexes. */
  readonly phases: readonly WorkflowPhase[];
  readonly agents: readonly WorkflowAgent[];
  /** The CLI's line about how it ended, or its error. */
  readonly summary: string | undefined;
  readonly tokens: number | undefined;
  /** Wall time so far, or in all once it ended. */
  readonly durationMs: number | undefined;
  /** When it started, in ms since the epoch, by the CLI's clock. */
  readonly startedAt: number | undefined;
}

export interface WorkflowPhase {
  readonly index: number;
  readonly title: string;
}

export interface WorkflowAgent {
  readonly index: number;
  readonly label: string;
  readonly phase: number | undefined;
  /** `queued`: waiting for a slot; `skipped`: the script passed it over. */
  readonly state: "queued" | "running" | "done" | "failed" | "skipped";
  readonly agentId: string | undefined;
  readonly model: string | undefined;
  readonly tokens: number | undefined;
  readonly toolCalls: number | undefined;
  readonly durationMs: number | undefined;
  readonly startedAt: number | undefined;
  readonly lastProgressAt: number | undefined;
  /** What it last did: its last tool's summary, else the tool's name. */
  readonly activity: string | undefined;
  /** The start of what it was asked. */
  readonly prompt: string | undefined;
  /** The start of what it returned. */
  readonly result: string | undefined;
  readonly error: string | undefined;
}

export interface Denial {
  /** In a line: `Denied by auto mode: Modify Shared Resources`. */
  readonly summary: string;
  /** The CLI's whole account of it, when it gave one. */
  readonly detail: string | undefined;
}

/**
 * How the work a call stands for is going. A call that returned once it had
 * set something going apart from the turn — a command in the background, a
 * subagent in the background or as a teammate — stands for that work, so it
 * is running while the work runs and ends as the work ends; any other call
 * is its own status. A call that failed, was denied or was interrupted is
 * that, whatever it started.
 */
export type WorkState = ToolStatus | "idle" | "unknown";

const STARTED_WORK: Readonly<Record<SubagentInfo["state"], WorkState>> = {
  running: "running",
  idle: "idle",
  completed: "succeeded",
  failed: "failed",
  unknown: "unknown",
};

export function workState(entry: ToolEntry): WorkState {
  const started = entry.background?.state ?? entry.spawns?.state;
  // A call that failed, was denied or was stopped says so itself, whatever
  // it had started; otherwise the work it started is the news.
  if (
    started === undefined ||
    (entry.status !== "running" && entry.status !== "succeeded")
  )
    return entry.status;
  return STARTED_WORK[started];
}

export interface BackgroundTask {
  readonly state: SubagentInfo["state"];
  /** The CLI's one line about how it ended, once it has. */
  readonly summary: string | undefined;
}

/**
 * Something the Agent set going that runs on its own, apart from its turn: a
 * command run in the background, a subagent started in the background, a
 * teammate at work, a watcher. It stays in `Transcript.backgroundTasks` while
 * it works and leaves when it ends (or, for a subagent that can be told
 * something again, when it goes idle).
 */
export interface RunningTask {
  /** The CLI's own name for the task; unique among those running. */
  readonly id: string;
  /**
   * What kind of task it is, in a word: `shell`, `subagent`, or the CLI's own
   * name for a kind DevHub has no word for.
   */
  readonly kind: string;
  /** The CLI's words for it: the command's description, the subagent's errand. */
  readonly title: string;
  /** The call that started it, once the CLI has said which. */
  readonly call: EntryId | undefined;
  /**
   * When it started, in ms since the epoch, by the CLI's own clock: the time
   * the CLI wrote on the call that started it. Undefined until that call is
   * known, or when the CLI wrote none.
   */
  readonly startedAt: number | undefined;
  /**
   * Whether DevHub can ask the CLI to stop it (the `stop-task` command), or,
   * when it cannot, why not, in words for the person.
   */
  readonly stoppable: true | { readonly reason: string };
}

/**
 * Work a call is doing in the foreground of the turn — a command the turn
 * waits on, a subagent run in the foreground — that its CLI can move to the
 * background while it runs (the `background` command), the way Ctrl+B does
 * in Claude Code's own terminal. Moved there, the call returns at once and
 * the turn goes on; the work goes on as one of `Transcript.backgroundTasks`.
 */
export interface ForegroundTask {
  /** The CLI's own name for the task. */
  readonly id: string;
  /** The call the turn is waiting on; it is running. */
  readonly call: EntryId;
}

export interface NoticeEntry {
  readonly kind: "notice";
  readonly id: EntryId;
  readonly parent: EntryId | null;
  readonly level: "info" | "warning" | "error";
  /** A sentence for the person, one of `NOTICE_WORDS` (`noticeWords.ts`). */
  readonly text: string;
  /**
   * What the program said of it (DevHub's technical account, the agent's
   * error text, the event as it came), as text: never drawn, offered only
   * as 「詳細をコピー」.
   */
  readonly detail: string | undefined;
  /**
   * The provider's own words to the person that the sentence is about (a
   * usage limit and its reset, a refusal's reason), as they came: drawn
   * under the sentence as a quotation. Which notices carry them is the
   * table's to say (`noticeWords.ts`, `quote`).
   */
  readonly quoted?: string;
  /**
   * What the CLI took back from the conversation and this notice keeps
   * folded away, as it stood (`retracted`): a refused partial answer that
   * a fallback model answered again. Drawn only when the person opens it.
   */
  readonly folded?: readonly TranscriptEntry[];
}

/**
 * The CLI compacted the conversation here: what came before is, to the
 * model, a summary of it from now on.
 */
export interface CompactionEntry {
  readonly kind: "compaction";
  readonly id: EntryId;
  /** A subagent's own context can be compacted too (Codex). */
  readonly parent: EntryId | null;
  /** `manual` (the person asked) or `auto`, as the CLI says. */
  readonly trigger: string | undefined;
  /** How many tokens the conversation held before. */
  readonly preTokens: number | undefined;
  /** How many it holds after, when the CLI says. */
  readonly postTokens: number | undefined;
}

export interface TurnEndEntry {
  readonly kind: "turn-end";
  readonly id: EntryId;
  readonly outcome: TurnOutcome;
  readonly detail: string | undefined;
  readonly usage: Usage | undefined;
  readonly durationMs: number | undefined;
  /**
   * The turn ended because a usage or rate limit of the CLI's plan stopped
   * it, by the CLI's own documented signals (the adapter says which). Set
   * only on a turn that did not complete.
   */
  readonly limit: LimitStop | undefined;
  /**
   * The messages DevHub wrote that this turn answered (`UserEntry.send`),
   * oldest first: those it took in. Empty for a turn the CLI started by
   * itself. A message is answered by one turn at most, and once answered is
   * never dropped (`Transcript.dropped`).
   */
  readonly answers: readonly string[];
}

/** What stopped a turn at a usage limit. */
export interface LimitStop {
  /**
   * When the window that stopped it resets, in epoch ms, as the CLI reported
   * it; undefined while it has not said. An adapter fills it in on the same
   * entry when the CLI says it after the turn ended.
   */
  readonly resetsAt: number | undefined;
}

/**
 * The reset of the window a usage limit stopped the CLI at, from the windows
 * it reports: one that is used up (100%). With more than one, the latest
 * reset, since the CLI cannot go on before every one of them has reset.
 */
export function usedUpReset(
  windows: readonly RateLimit[] | undefined,
): number | undefined {
  let latest: number | undefined;
  for (const window of windows ?? []) {
    if ((window.usedPercent ?? 0) < 100 || window.resetsAt === undefined)
      continue;
    if (latest === undefined || window.resetsAt > latest)
      latest = window.resetsAt;
  }
  return latest;
}

export type TurnOutcome = "completed" | "interrupted" | "failed";

export type AssistantBlock =
  | { readonly kind: "text"; readonly markdown: string }
  | { readonly kind: "thinking"; readonly text: string }
  | { readonly kind: "plan"; readonly steps: readonly PlanStep[] };

export interface PlanStep {
  readonly text: string;
  readonly status: "pending" | "in_progress" | "completed";
}

/**
 * What a tool call gave back: its parts in the order the tool gave them — a
 * screenshot tool's words and its picture, a command's output and how it
 * ended, an edit's diff.
 */
export type ToolOutput = readonly ToolOutputPart[];

export type ToolOutputPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly image: ImageRef }
  /** A tool the call made available (a tool search's find), by name. */
  | { readonly kind: "reference"; readonly name: string }
  | {
      readonly kind: "command";
      /** Absent when the CLI did not say; never assumed to be 0. */
      readonly exitCode: number | undefined;
      /** What the command printed: stdout alone when `stderr` is apart, else both. */
      readonly output: string;
      /** What it printed on stderr, when the CLI keeps it apart. */
      readonly stderr: string | undefined;
      /** The command was stopped before it ended on its own. */
      readonly interrupted: boolean;
    }
  /**
   * Output too large for the conversation, which the CLI saved to a file and
   * gave the model only the start of.
   */
  | {
      readonly kind: "persisted";
      /** The CLI's own sentence about it: how large, and where. */
      readonly note: string;
      readonly path: string | undefined;
      /** The start of the output that the conversation holds. */
      readonly preview: string;
    };

export interface FileDiff {
  readonly path: string;
  readonly unifiedDiff: string;
}

export interface SubagentInfo {
  readonly label: string;
  readonly prompt: string;
  readonly model: string | undefined;
  /**
   * `idle`: alive and waiting to be told something (a Claude teammate
   * between tasks). `unknown`: nothing says how it stands, which is what a
   * subagent whose CLI has ended is unless its end was recorded.
   */
  readonly state: "running" | "idle" | "completed" | "failed" | "unknown";
  /**
   * Whether the person can say something to this subagent directly. The
   * adapter says, from what its CLI offers: a message then goes to the
   * subagent, not to the Agent that started it.
   */
  readonly takesMessages: boolean;
}

export interface PendingRequest {
  readonly id: RequestId;
  /** The tool call the request is about, when it is about one. */
  readonly entry: EntryId | undefined;
  readonly subject: RequestSubject;
  /** What can be answered is the adapter's to decide; the page lays these out and presses one. */
  readonly choices: readonly RequestChoice[];
}

export type RequestSubject =
  | {
      readonly kind: "tool";
      readonly tool: string;
      readonly title: string;
      readonly input: JsonValue;
      readonly reason: string | undefined;
    }
  | {
      readonly kind: "command";
      readonly command: string;
      readonly cwd: string;
      readonly reason: string | undefined;
    }
  | { readonly kind: "file-change"; readonly files: readonly FileDiff[] }
  | { readonly kind: "question"; readonly questions: readonly Question[] }
  /**
   * An MCP server asking the person something through the Agent. It is
   * always answered by accepting its form — no fields at all for a plain
   * confirmation, or for a page to visit (`url`) — or by the adapter's other
   * choices: accepting and remembering it, when the CLI offers that, then
   * decline and cancel. Both CLIs' follow one rule
   * (`main/agent/conversation/elicitation.ts`).
   */
  | {
      readonly kind: "elicitation";
      readonly server: string;
      readonly message: string;
      /** The page the server asks the person to visit, for a URL elicitation. */
      readonly url: string | undefined;
      readonly fields: readonly FormField[];
    };

/** One question of an AskUserQuestion / requestUserInput. */
export interface Question {
  /** The key its answer is filed under in `RequestAnswer.values`. */
  readonly id: string;
  readonly header: string;
  readonly text: string;
  readonly options: readonly QuestionOption[];
  readonly multiSelect: boolean;
  /** Whether a free-text "Other" answer is accepted. */
  readonly allowsOther: boolean;
}

export interface QuestionOption {
  readonly label: string;
  readonly description: string;
  /**
   * What choosing it would look like — a mockup, a snippet — as Markdown the
   * card draws in a monospace box beside the options. Only a single-select
   * question's options are shown with theirs, as the CLI does.
   */
  readonly preview: string | undefined;
}

export interface RequestChoice {
  /** The adapter's key for building the answer. */
  readonly id: string;
  readonly label: string;
  readonly tone: "allow" | "deny" | "neutral";
  /** Whether choosing it opens a text field (a reason, a further instruction). */
  readonly takesText: boolean;
}

export type RequestAnswer =
  | {
      readonly kind: "choice";
      readonly choiceId: string;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "answers";
      readonly values: Readonly<Record<string, string | readonly string[]>>;
      /**
       * A note per question, by the same key: who answered, when it was not
       * the person at the card (`devhub --tell agent answer`). Claude keeps it
       * with the answer (`annotations[…].notes`), so the transcript says so.
       */
      readonly notes?: Readonly<Record<string, string>>;
    };

export interface SessionFacts {
  readonly agentVersion: string | undefined;
  /** Claude's session_id / Codex's threadId: what "continue in terminal" resumes. */
  readonly sessionId: string | undefined;
  readonly cwd: string | undefined;
  readonly model: Setting;
  readonly effort: Setting;
  readonly mode: Setting;
  /** The Agent's own slash commands. */
  readonly commands: readonly SlashCommand[];
  /**
   * Whether this session can take turns back, so the conversation can be
   * rewound to before one of the person's messages (`rewindTargets`). The
   * adapter says, from what the CLI told it.
   */
  readonly canRewind: boolean;
  /**
   * What the Agent's goal can be asked to do beyond being set and cleared
   * (`model/goal.ts`); undefined for a CLI that has no goal. The adapter
   * says, from what the CLI told it.
   */
  readonly goals: GoalControls | undefined;
}

export interface Setting {
  readonly current: string | undefined;
  /**
   * What can be chosen: `label` is how a choice reads, in the list and as the
   * current value alike; `detail` is the Agent's own words for it, if any.
   */
  readonly choices: readonly {
    readonly id: string;
    readonly label: string;
    readonly detail?: string;
    /**
     * A model choice's full model name, as a session reports its model
     * (`opus` resolves to `claude-opus-…`): what Claude Code saves an effort
     * for, and what decides the model's own default effort.
     */
    readonly resolved?: string;
    /**
     * The choice the CLI itself starts a new session on when its settings
     * name none: the model Codex's `model/list` marks as its default, and
     * that model's default effort. Claude lists its own as the choice
     * `default` instead.
     */
    readonly builtInDefault?: true;
  }[];
  /**
   * Why the setting can't be changed here, when the Agent listed nothing to
   * choose from for it (its models could not be listed, or its list does not
   * name the session's model). Shown beside the value, so a setting with no
   * choices is never a control that silently does nothing.
   */
  readonly unchangeable?: string;
}

/**
 * How a setting's value reads: its choice's label, and a value the choices
 * do not name as it is. The one reading — the composer's pickers and an
 * Agent's pill say the same word. Undefined while the session has said none.
 */
export function settingSaid(setting: Setting): string | undefined {
  const current = setting.current;
  if (current === undefined) return undefined;
  return (
    setting.choices.find((choice) => choice.id === current)?.label ?? current
  );
}

/**
 * The model and the effort a session runs on, as its pickers say them
 * (`settingSaid`). A CLI or a model with no effort has none; one that has
 * said neither yet has neither.
 */
export interface SessionRuns {
  readonly model?: string;
  readonly effort?: string;
}

export function sessionRuns(session: SessionFacts): SessionRuns | undefined {
  const model = settingSaid(session.model);
  const effort = settingSaid(session.effort);
  if (model === undefined && effort === undefined) return undefined;
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

export interface SlashCommand {
  /**
   * The character the composer offers it after, which is typed before its
   * name: `/` for a command, only as the message's first word, as both CLIs
   * read one; `$` for a Codex skill, mentioned anywhere in the message, as
   * Codex's own terminal UI offers one.
   */
  readonly trigger: "/" | "$";
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string | undefined;
  /**
   * `message`: sent as the text of a user message. `resume`: DevHub's picker
   * of the Workspace's earlier sessions, one of which this Agent then goes on
   * with (`/resume`). `restart`: DevHub's Restart session, which stops the
   * Agent's CLI and starts it again on the same session (`/restart`).
   * `mcp`: DevHub's MCP panel, the Agent's MCP servers and what can be done
   * about each (`/mcp`). `goal`: the Agent's goal (`/goal <objective>`,
   * `/goal clear`, …), read by `model/goal.ts` and asked of the CLI at once
   * as a goal request, never held as a message. Otherwise the header picker for that setting, which
   * DevHub opens instead of sending (`/model`).
   */
  readonly route:
    | "message"
    | "resume"
    | "restart"
    | "mcp"
    | "goal"
    | "model"
    | "effort"
    | "mode";
}

/**
 * How an MCP server stands, in one vocabulary for both CLIs. `unknown` is a
 * word of the CLI's DevHub does not know (`McpServer.said` has it), shown
 * rather than refused.
 */
export type McpServerStatus =
  | "connected"
  | "needs-sign-in"
  | "failed"
  | "connecting"
  | "disabled"
  | "unknown";

/**
 * What can be done about one MCP server from the panel, each the CLI's own
 * documented request: `reconnect` (Claude's `mcp_reconnect`, Codex's
 * `config/mcpServer/reload`, which reloads them all), `enable` and `disable`
 * (Claude's `mcp_toggle`), and `sign-in` (the CLI's own `mcp login`, run by
 * DevHub on the Agent's machine).
 */
export type McpAction = "reconnect" | "enable" | "disable" | "sign-in";

export interface McpServer {
  readonly name: string;
  readonly status: McpServerStatus;
  /** The CLI's own word for the status (`needs-auth`, `authenticationRequired`). */
  readonly said: string;
  /** Why it failed, when the CLI says. */
  readonly error: string | undefined;
  /**
   * Where it is configured, in the CLI's words (`user`, `project`, `local`,
   * `claudeai`, `plugin: …`); undefined when the CLI does not say.
   */
  readonly source: string | undefined;
  /** The actions the adapter offers for it now, in the order they are drawn. */
  readonly actions: readonly McpAction[];
}

/**
 * The Agent's MCP servers as its CLI last reported them, and DevHub's
 * requests about them. The adapter's, replaced whole (`mcp` events).
 */
export interface McpState {
  /** Undefined until the CLI has said which servers it has. */
  readonly servers: readonly McpServer[] | undefined;
  /** Plugins the CLI said did not load, and why. */
  readonly pluginErrors: readonly {
    readonly plugin: string;
    readonly message: string;
  }[];
  /** The person's MCP requests the CLI has not answered yet. */
  readonly working: readonly {
    readonly server: string;
    readonly action: Exclude<McpAction, "sign-in">;
  }[];
  /**
   * The last of the person's MCP requests the CLI refused, in its words. It
   * stands until the person makes the next one, whose own outcome replaces it.
   */
  readonly failure: string | undefined;
}

export const NO_MCP: McpState = {
  servers: undefined,
  pluginErrors: [],
  working: [],
  failure: undefined,
};

/**
 * An MCP sign-in DevHub is running for the Agent, or ran last: the CLI's own
 * `mcp login <server>` on the Agent's machine. DevHub's own, like `pending`,
 * not an adapter's; it stands until the next sign-in starts or the person
 * dismisses it.
 */
export interface McpSignIn {
  readonly server: string;
  readonly phase: "running" | "succeeded" | "failed";
  /** What the command printed so far, as text (terminal escapes taken out). */
  readonly output: string;
  /**
   * The browser's way back to the command, when it needed one made: the
   * forward of the authorization URL's `localhost` callback port to the
   * Agent's machine, or why it could not be made.
   */
  readonly callback:
    | { readonly kind: "forwarded"; readonly port: number; readonly to: string }
    | {
        readonly kind: "unforwarded";
        readonly port: number;
        readonly why: string;
      }
    | undefined;
  /** Why it failed, when it did. */
  readonly failure: string | undefined;
}

/**
 * Tokens and money, as far as the CLI reports them. Every field is optional
 * because neither CLI reports all of them; an absent field is "not reported",
 * never zero.
 */
export interface Usage {
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  /** How much of the context window the conversation fills now. */
  readonly contextTokens: number | undefined;
  readonly contextWindow: number | undefined;
  readonly costUsd: number | undefined;
  /**
   * Every rate-limit window the CLI has reported — Claude's five-hour,
   * seven-day and per-model weeks, whichever the plan has, Codex's primary
   * and secondary — one entry per window, each as last reported.
   */
  readonly rateLimits: readonly RateLimit[] | undefined;
  /**
   * The main conversation's prompt cache, as DevHub works it out from the
   * cache token counts of each API response. Absent until the first response
   * that reports them, and for a CLI that does not.
   */
  readonly promptCache?: PromptCache | undefined;
}

/**
 * A conversation's prompt cache: when it goes cold and how well it is used.
 *
 * Claude Code computes the same statistics for its status line
 * (`prompt_cache`, v2.1.251+), but a status line never runs in the `-p`
 * stream-json mode DevHub drives, so DevHub derives them itself from each
 * main-conversation response's `usage` — an estimate of the same thing,
 * computed the same way (see `main/agent/conversation/claude/promptCache.ts`).
 */
export interface PromptCache {
  /** How long the cached prefix lives after it was last read or written. */
  readonly ttlSeconds: number;
  /**
   * Whether the TTL was read off the response (`cache_creation`'s
   * `ephemeral_5m`/`ephemeral_1h` split) rather than assumed.
   */
  readonly ttlKnown: boolean;
  /**
   * When the cached prefix goes cold, in ms since the epoch; `undefined`
   * when the last response reported no cache tokens at all.
   */
  readonly expiresAt: number | undefined;
  /** Cache reads over all input tokens this session, 0..1. */
  readonly hitRatio: number | undefined;
  readonly requests: number;
  /** Requests that re-processed a prefix the cache should still have held. */
  readonly misses: number;
  /** Tokens the next request writes again if the cache is cold by then. */
  readonly recacheTokens: number | undefined;
  /**
   * When DevHub will compact the idle conversation before the cache goes
   * cold (`[agents] auto_compact_before_cache_expiry`); absent when it will
   * not. Main's, added to the reading, never the adapter's.
   */
  readonly autoCompactAt?: number | undefined;
}

/**
 * When the last response that wrote or read the cache came, in ms since the
 * epoch (the start of its TTL: `expiresAt` less `ttlSeconds`); undefined
 * while no response has, or the last one reported no cache tokens.
 */
export function promptCacheWrittenAt(
  cache: PromptCache | undefined,
): number | undefined {
  return cache?.expiresAt === undefined
    ? undefined
    : cache.expiresAt - cache.ttlSeconds * 1000;
}

/**
 * Whether a profile's CLI says what its responses did with the prompt cache
 * (`PromptCache`, read off each response's usage by the Claude adapter and
 * Claude's transcripts): Claude Code's does; Codex, Cursor, OpenCode and a
 * custom command say nothing of it, so no cache fact ever comes from them.
 */
export function reportsPromptCache(kind: string | undefined): boolean {
  return kind === "claude";
}

export interface RateLimit {
  /**
   * Which window, in words: `5-hour`, `7-day`, or the CLI's own name for it.
   * A label and the window's identity, never read for its length.
   */
  readonly window: string;
  /**
   * How long the window is, in minutes, as the CLI says it where it is
   * decoded (Codex's `windowDurationMins`, the documented length of Claude's
   * `five_hour` and `seven_day`); `undefined` when the CLI does not say.
   */
  readonly durationMinutes: number | undefined;
  /** 0–100. */
  readonly usedPercent: number | undefined;
  /** Epoch milliseconds. */
  readonly resetsAt: number | undefined;
}

/**
 * What a CLI's account said of its plan's limits when DevHub asked it
 * (`main/shell/usageReaders.ts`): the windows it has, or that the sign-in has
 * none — an API key, Bedrock — which is an answer, not a failure.
 */
export type UsageReading =
  | {
      readonly kind: "windows";
      readonly windows: readonly RateLimit[];
      /** The plan's extra usage this month, when the account said (Claude's `get_usage`). */
      readonly extraUsage?: ExtraUsage;
    }
  | { readonly kind: "no_plan_limits" };

/**
 * A Pro or Max plan's extra usage ("usage credits", `/usage-credits`), as
 * Claude's usage endpoint (`GET /api/oauth/usage`, through `get_usage`'s
 * `rate_limits.extra_usage`) says it: what Claude Code spends by itself,
 * with no API key, once the plan's 5-hour or weekly limit is hit, up to the
 * monthly spend limit the person set. Amounts are in minor units of
 * `currency` (cents for USD), as the endpoint sends them.
 */
export interface ExtraUsage {
  /** false while extra usage cannot cover sends: off, out of balance, or at the limit. */
  readonly enabled: boolean;
  /** The monthly spend limit; undefined: none set (unlimited) or not said. */
  readonly monthlyLimit: number | undefined;
  /** Spent this month. */
  readonly used: number | undefined;
  /** 0–100 (above 100 once over), as the endpoint says it. */
  readonly utilization: number | undefined;
  /** `USD`; undefined: not said (taken as USD). */
  readonly currency: string | undefined;
}

/** What `extraUsageRemaining` reads: the model's or the wire's. */
export interface ExtraUsageAmounts {
  readonly enabled: boolean;
  readonly monthlyLimit?: number | undefined;
  readonly used?: number | undefined;
}

/** What is left under the monthly limit, in minor units; undefined: no limit, or not known. */
export function extraUsageRemaining(
  extra: ExtraUsageAmounts,
): number | undefined {
  if (extra.monthlyLimit === undefined || extra.used === undefined)
    return undefined;
  return Math.max(0, extra.monthlyLimit - extra.used);
}

/**
 * Whether Claude Code would go on, on extra usage, past the plan's limit:
 * it is enabled and, with a limit, some of it is left.
 */
export function extraUsageRemains(
  extra: ExtraUsageAmounts | undefined,
): boolean {
  if (extra === undefined || !extra.enabled) return false;
  const remaining = extraUsageRemaining(extra);
  return remaining === undefined || remaining > 0;
}

/** A window's name from its length: `5-hour`, `7-day`, `90-minute`. */
export function rateLimitWindowName(minutes: number): string {
  if (minutes % 1440 === 0) return `${String(minutes / 1440)}-day`;
  if (minutes % 60 === 0) return `${String(minutes / 60)}-hour`;
  return `${String(minutes)}-minute`;
}

/**
 * The windows known after a report: each window the report names replaces
 * the one of the same name, and a window it does not name stays as last seen
 * — a report that leaves a window out has not said it cleared.
 */
export function withRateLimits(
  known: readonly RateLimit[] | undefined,
  reported: readonly RateLimit[],
): readonly RateLimit[] {
  const byName = new Map((known ?? []).map((one) => [one.window, one]));
  for (const one of reported) byName.set(one.window, one);
  return [...byName.values()];
}

export const CONVERSATION_FAILURE_CODES = [
  /** A known event did not have the shape its decoder expects, or a line was not JSON. */
  "protocol_mismatch",
  /** The CLI is not signed in. */
  "not_signed_in",
  /** The CLI refused to start (bad arguments and the like). */
  "refused",
] as const;
export type ConversationFailureCode =
  (typeof CONVERSATION_FAILURE_CODES)[number];

export interface ConversationFailure {
  readonly code: ConversationFailureCode;
  /** The failing side's own words: the decoder path and CLI version, the CLI's stderr. */
  readonly detail: string;
}

export type ConversationState =
  /** Attaching to the host, handshaking, or replaying the journal. */
  | { readonly phase: "connecting" }
  /**
   * `rewinding`: turns are being taken back (the person rewound the
   * conversation). It takes no input until the CLI says it is done.
   */
  | {
      readonly phase: "ready";
      readonly turn: "none" | "running" | "rewinding";
    }
  /** Takes no more input. The Transcript up to here stays readable. */
  | { readonly phase: "broken"; readonly failure: ConversationFailure };

export interface Transcript {
  /** Display order. Subagent entries are here too; `parent` makes the tree. */
  readonly entries: readonly TranscriptEntry[];
  /** Unanswered requests only. */
  readonly requests: readonly PendingRequest[];
  readonly session: SessionFacts;
  readonly state: ConversationState;
  readonly usage: Usage | undefined;
  /**
   * The person's messages DevHub holds because the Agent could not take them
   * when they were sent (a turn running, still connecting), oldest first.
   * They are not part of the conversation yet: the CLI has not seen them.
   */
  readonly pending: readonly PendingMessage[];
  /**
   * The messages written to the CLI that it has not taken yet (not echoed
   * back), oldest first. They are drawn where they will land, at the end of
   * the conversation, as sending; the CLI's echo makes each an entry, and
   * so does the end of the turn that answers one the CLI never echoed. The
   * adapter's, from what was written (`in.log`), so a replay says the same.
   */
  readonly sending: readonly SendingMessage[];
  /**
   * The messages written to the CLI that it will never answer, and why,
   * oldest first: a CLI stopped or taken back with them still unanswered, a
   * write it refused. Each message written is, at any moment, exactly one
   * of: sending; taken (an entry, `UserEntry.send`, `CommandEntry.send`,
   * that no turn has answered yet); answered by one turn's end
   * (`TurnEndEntry.answers`); or here. None is lost without a name. One the
   * CLI took and never answered is here though it stays an entry. Two
   * name them: the adapter (a `dropped` event: a restart, a refusal), from
   * what was written and what the CLI said (`in.log`), so a replay says the
   * same; and the fold, for a rewind or a switch of session (`rewind`,
   * `resume`): each message whose entry went, or whose answer went with
   * the turn's end it took (`TranscriptFold`). Kept whole.
   */
  readonly dropped: readonly DroppedSend[];
  /**
   * The messages written that the CLI took and has said nothing of yet, for
   * a CLI whose message is drawn as an entry the moment it is written
   * (OpenCode's, Cursor's prompt): until the first word of the turn it
   * started. Always empty for a CLI that echoes what it took (`sending` is
   * that). The adapter's.
   */
  readonly unread: readonly string[];
  /**
   * The CLI process has a turn open: it said something of a turn (its first
   * live line of it) that it has not ended (a result, a turn's end) — and
   * the process that said it was not stopped since (a restart, a rewind, a
   * switch of session). Not set by words only written, nor by a session's
   * past read back. The adapter's, from the lines alone, so a replay says
   * the same.
   */
  readonly turnOpen: boolean;
  /**
   * What the Agent set going that is still working apart from its turn,
   * oldest first. The adapter's, from what its CLI says runs in the
   * background: the conversation's one account of it.
   */
  readonly backgroundTasks: readonly RunningTask[];
  /**
   * The calls running in the foreground of the turn whose work the CLI can
   * move to the background now, oldest first. The adapter's; always empty
   * for a CLI that cannot (Codex).
   */
  readonly foregroundTasks: readonly ForegroundTask[];
  /** The Agent's MCP servers (the adapter's). */
  readonly mcp: McpState;
  /** The MCP sign-in running or run last (DevHub's). */
  readonly mcpSignIn: McpSignIn | undefined;
  /**
   * The Agent's goal as its CLI last reported it, or none (`model/goal.ts`).
   * The adapter's, replaced whole: the CLI holds the goal, this is its word.
   */
  readonly goal: AgentGoal | undefined;
  /**
   * What DevHub will do about the usage limit the last turn stopped at, while
   * that turn's end is the last thing in the conversation (`limitStop`).
   * DevHub's own, like `pending`.
   */
  readonly limitResume: LimitResume | undefined;
  /**
   * The CLI is compacting the conversation now, as part of the turn running
   * (auto, or the person's `/compact`). The adapter's; it ends with the
   * compaction's divider, or with the turn. Only ever true while a turn runs.
   */
  readonly compacting: boolean;
  /**
   * When the turn running now started, in ms since the epoch: the first
   * instant the adapter knows of it (`state`'s `at`). The one thing a
   * readout of how long the turn has run counts from. Undefined while no
   * turn runs, and for a turn whose start nothing recorded (a journal read
   * back whose lines carry no time): no readout then, never a time counted
   * from when it was read.
   */
  readonly turnStartedAt: number | undefined;
  /**
   * DevHub is still reading the conversation's past, so what the entries
   * hold is not all of it yet: the journal read again up to where it was on
   * attaching, or the past of the session `/resume` went on with, until the
   * CLI has it. DevHub's own, set by the one that reads (main's
   * `AgentConversation`); the page says so until it is false.
   */
  readonly restoring: boolean;
  /**
   * The moment this snapshot was read from the conversation, by the clock
   * the instants in it are of (`Conversation.snapshot`). A page whose own
   * clock differs (a phone) counts durations by this one (`sourceClock`).
   * Absent on a transcript nothing read from a conversation.
   */
  readonly asOf?: number;
}

/**
 * DevHub going on with a conversation a usage limit stopped, once the limit
 * has reset: by writing a fixed message (`[agents]
 * resume_after_limit_message`) for the person, at `at`. `unscheduled` is a
 * limit whose reset the CLI did not say, so nothing is written; `failed` is a
 * write that did not happen, and why. Each is one quiet line at the end of
 * the conversation.
 */
export type LimitResume =
  | { readonly kind: "scheduled"; readonly at: number }
  | { readonly kind: "unscheduled"; readonly reason: string }
  | { readonly kind: "failed"; readonly failure: string };

/** What a GUI Agent is told, for the person, once a usage limit it stopped at has reset. */
export const DEFAULT_RESUME_MESSAGE = "続けて";

/** Whether `text` cannot be the message written after a usage limit: empty, or with a null character. */
export function resumeMessageProblem(text: string): boolean {
  return text.trim().length === 0 || text.includes("\0");
}

/**
 * Why a message written to the CLI will never be answered:
 * - `restart`: the CLI was stopped and started again (Restart session) first;
 * - `rewind`: the turns it was part of were taken back;
 * - `resume`: the Agent went on with another session (`/resume`) first;
 * - `session_reloaded`: the CLI opened its session afresh first;
 * - `start_refused`, `steer_refused`: the CLI refused the turn it was to
 *   start, or to join (Codex's `turn/start`, `turn/steer`);
 * - `passed_over`: the CLI took a message written after it, and it not: the
 *   CLI reads its input in order, so it never will (DevHub's account broke).
 */
export const DROP_REASONS = [
  "restart",
  "rewind",
  "resume",
  "session_reloaded",
  "start_refused",
  "steer_refused",
  "passed_over",
] as const;
export type DropReason = (typeof DROP_REASONS)[number];

export interface DroppedSend {
  /** `SendingMessage.id`. */
  readonly send: string;
  readonly reason: DropReason;
}

export interface SendingMessage {
  /** Unique among the messages sending; not the entry id the echo will have. */
  readonly id: string;
  readonly text: string;
  readonly images: readonly ImageRef[];
  readonly origin: SentOrigin;
}

export type PendingId = Brand<string, "PendingId">;

export function pendingId(raw: string): PendingId {
  return raw as PendingId;
}

/**
 * A message the person sent that DevHub has not written to the CLI yet. It
 * is written when the turn running ends, or at once if the person says so
 * (which a running turn takes in as it goes). Until then it can be changed
 * or taken back.
 */
export interface PendingMessage {
  readonly id: PendingId;
  readonly text: string;
  /** The images attached to it, sent with its words. */
  readonly images: readonly ImageRef[];
  /** Why the last try to write it failed, if it did. It is held until the person tries again. */
  readonly failure: string | undefined;
  /**
   * The person has it open to change it: it is not written until they save
   * the change or give it up, or the page that had it open goes away. A
   * message behind it waits too, so the order they were sent in holds.
   */
  readonly editing: boolean;
}

export type ConversationEvent =
  /** Adds the entry, or replaces the entry with the same id whole, in place. */
  | { readonly type: "entry"; readonly entry: TranscriptEntry }
  /** Appends to one text or thinking block of a streaming assistant entry. */
  | {
      readonly type: "text-delta";
      readonly entry: EntryId;
      readonly block: number;
      readonly text: string;
    }
  | { readonly type: "request-opened"; readonly request: PendingRequest }
  | { readonly type: "request-closed"; readonly request: RequestId }
  /** Replaces the session facts whole. */
  | { readonly type: "session"; readonly session: SessionFacts }
  /**
   * `at`: the instant of the line that moved the state, in ms since the
   * epoch — the CLI's own time for it if it gave one, else when DevHub read
   * or wrote the line; absent for a line read back that carries no time.
   */
  | {
      readonly type: "state";
      readonly state: ConversationState;
      readonly at?: number;
    }
  /** Replaces the conversation's usage whole. */
  | { readonly type: "usage"; readonly usage: Usage }
  /** Replaces the messages DevHub holds whole. DevHub's own, not an adapter's. */
  | { readonly type: "pending"; readonly pending: readonly PendingMessage[] }
  /** Replaces the messages written and not yet taken whole. The adapter's. */
  | { readonly type: "sending"; readonly sending: readonly SendingMessage[] }
  /**
   * These messages written will never be answered (`Transcript.dropped`):
   * each leaves `sending` if it is there. The adapter's.
   */
  | {
      readonly type: "dropped";
      readonly sends: readonly string[];
      readonly reason: DropReason;
    }
  /** Replaces the messages taken and not read yet whole (`Transcript.unread`). The adapter's. */
  | { readonly type: "unread"; readonly sends: readonly string[] }
  /** Whether the CLI process has a turn open (`Transcript.turnOpen`). The adapter's. */
  | { readonly type: "turn-open"; readonly open: boolean }
  /** Replaces the tasks working in the background whole. The adapter's. */
  | {
      readonly type: "background-tasks";
      readonly tasks: readonly RunningTask[];
    }
  /** Replaces the work the CLI can move to the background whole. The adapter's. */
  | {
      readonly type: "foreground-tasks";
      readonly tasks: readonly ForegroundTask[];
    }
  /** Replaces the MCP servers' state whole. The adapter's. */
  | { readonly type: "mcp"; readonly mcp: McpState }
  /** Replaces the Agent's goal whole (`Transcript.goal`). The adapter's. */
  | { readonly type: "goal"; readonly goal: AgentGoal | undefined }
  /** Replaces the MCP sign-in whole. DevHub's own, not an adapter's. */
  | { readonly type: "mcp-sign-in"; readonly signIn: McpSignIn | undefined }
  /** Whether DevHub is still reading the past (`Transcript.restoring`). DevHub's own. */
  | { readonly type: "restoring"; readonly restoring: boolean }
  /** Replaces what DevHub will do about a usage limit whole. DevHub's own. */
  | { readonly type: "limit-resume"; readonly resume: LimitResume | undefined }
  /** Whether the CLI is compacting the conversation now. The adapter's. */
  | { readonly type: "compacting"; readonly compacting: boolean }
  /**
   * The CLI took back the turns from a message of the person's on: that
   * message and every entry after it are no longer part of the conversation.
   */
  | { readonly type: "rewound"; readonly from: EntryId }
  /**
   * The CLI took these entries back (a refused partial answer it answered
   * again on another model): they, and any entry under them, are no longer
   * part of the conversation. A notice keeps them folded (`folded`).
   */
  | { readonly type: "retracted"; readonly entries: readonly EntryId[] }
  /**
   * The Agent went on with another session of its CLI (`/resume`): every
   * entry, and the usage, belonged to the one it left. What the other session
   * holds follows as entries.
   */
  | { readonly type: "session-switched"; readonly session: string }
  /**
   * The CLI was stopped and started again on the same session (Restart
   * session): the entries stay, and nothing the CLI that was stopped had
   * going goes on. Each request it asked closes, each call still running was
   * interrupted, each message still streaming ends where it got to, each
   * subagent or background task it started ends nobody knows how, and a
   * message written to it and not yet taken never reached it.
   */
  | { readonly type: "restarted" };

/**
 * An event that cannot be true of the Transcript it was applied to. It is the
 * adapter's bookkeeping that broke, never the CLI's output, so nothing
 * recovers from it in place.
 */
export class TranscriptInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptInvariantError";
  }
}

/**
 * What is said when the fold's ledger of the messages DevHub wrote refused
 * an event that the whole transcript, read afresh (`wholeReadOf`), does not:
 * the ledger is an index of the transcript and never overrides it, so it is
 * rebuilt from the transcript and the event goes through — DevHub's bug in
 * the fold, said loudly (`TranscriptFold.takeLedgerBreaks`).
 */
export function ledgerBreakSaying(refusal: string): string {
  return `the send ledger broke: it refused (${refusal}), which the whole transcript does not; it was rebuilt from the transcript, and the line let through`;
}

const NO_SETTING: Setting = { current: undefined, choices: [] };

/** Why `end` cannot answer `send`, by `read` (the ledger's, or the whole transcript's). */
function answerProblem(
  end: TurnEndEntry,
  send: string,
  read: WholeRead,
): string | undefined {
  const answered = read.answeredBy(send);
  return !read.entered(send)
    ? "which is no entry"
    : read.dropped(send)
      ? "which was dropped"
      : answered !== undefined && answered !== end.id
        ? `which turn ${answered} answered`
        : undefined;
}

export const EMPTY_SESSION: SessionFacts = {
  agentVersion: undefined,
  sessionId: undefined,
  cwd: undefined,
  model: NO_SETTING,
  effort: NO_SETTING,
  mode: NO_SETTING,
  commands: [],
  canRewind: false,
  goals: undefined,
};

/** The Transcript before the first event: nothing said, still connecting. */
export const EMPTY_TRANSCRIPT: Transcript = {
  entries: [],
  requests: [],
  session: EMPTY_SESSION,
  state: { phase: "connecting" },
  usage: undefined,
  pending: [],
  sending: [],
  dropped: [],
  unread: [],
  turnOpen: false,
  backgroundTasks: [],
  foregroundTasks: [],
  mcp: NO_MCP,
  mcpSignIn: undefined,
  goal: undefined,
  limitResume: undefined,
  compacting: false,
  turnStartedAt: undefined,
  restoring: false,
};

/**
 * A conversation whose past nobody has read yet: what main's conversation
 * starts from until it has read its journal, and what a page shows until its
 * attachment answers.
 */
export const UNREAD_TRANSCRIPT: Transcript = {
  ...EMPTY_TRANSCRIPT,
  restoring: true,
};

/**
 * The one fold, as a pure function: returns a new Transcript; the one passed
 * in is not touched. It copies the entries for each event it changes them
 * by, so a loop over a stream folds with `TranscriptFold` instead.
 */
export function applyEvent(
  transcript: Transcript,
  event: ConversationEvent,
): Transcript {
  const fold = new TranscriptFold(transcript, { index: false });
  fold.apply(event);
  return fold.snapshot();
}

/** `applyEvent` over a sequence, in order: a replayed journal, a batch off the wire. */
export function applyEvents(
  transcript: Transcript,
  events: Iterable<ConversationEvent>,
): Transcript {
  const fold = new TranscriptFold(transcript);
  for (const event of events) fold.apply(event);
  return fold.snapshot();
}

/**
 * The fold of a stream of events, at a cost per event that does not grow
 * with the transcript.
 *
 * `applyEvent` has to copy the entries array for every event that touches
 * it and look the entry up by scanning: with a long conversation, each
 * streamed delta cost a copy and a scan of every entry. A `TranscriptFold`
 * owns its entries array between snapshots and changes it in place, and
 * keeps an id → index map beside it, so an event costs a map lookup and a
 * write; a snapshot makes the array the snapshot's for good, and the next
 * event that changes the entries starts a copy of its own (one copy per
 * snapshot, not per event).
 *
 * - `snapshot()` is a Transcript that never changes again: what may be kept,
 *   handed to React, compared by identity with an earlier one (it is the
 *   same object until an event is applied).
 * - `current` is the Transcript now, without that promise: its entries
 *   array may be changed in place by the next `apply`. It is for reading at
 *   once — what a caller works out from it between two events — never for
 *   keeping.
 *
 * `apply` checks everything an event must be true of before it changes
 * anything, so an event that throws `TranscriptInvariantError` leaves the
 * fold as it was.
 */
export class TranscriptFold {
  #transcript: Transcript;
  #entries: TranscriptEntry[];
  /** Whether `#entries` is this fold's alone: not a snapshot's, not the caller's. */
  #owned = false;
  /** Each entry's index in `#entries`; built at the first lookup, when indexing. */
  #index: Map<EntryId, number> | undefined;
  readonly #indexed: boolean;
  /**
   * The account of the messages DevHub wrote (`SendLedger`), built from the
   * transcript the first time an event touches one, and kept from then on.
   */
  #ledgerValue: SendLedger | undefined;
  readonly #keepsLedger: boolean;
  #ledgerBreaks: string[] = [];

  constructor(
    start: Transcript = EMPTY_TRANSCRIPT,
    options: {
      /** `false` looks entries up by scanning from the end instead (one event, no map to build). */
      readonly index?: boolean;
      /**
       * `false` keeps no account of the messages DevHub wrote, and checks
       * nothing of them: for a fold fed only events another fold — the
       * adapter's, which keeps the one account — has already taken. A
       * rewind or a switch of session reads the whole transcript to name
       * what it drops.
       */
      readonly ledger?: boolean;
    } = {},
  ) {
    this.#transcript = start;
    this.#entries = start.entries as TranscriptEntry[];
    this.#indexed = options.index ?? true;
    this.#keepsLedger = options.ledger ?? true;
  }

  /** The transcript now; read it at once, do not keep it (see the class's doc). */
  get current(): Transcript {
    return this.#transcript;
  }

  /** The entry with `id` now, if there is one. */
  entry(id: EntryId): TranscriptEntry | undefined {
    const index = this.#indexOf(id);
    return index < 0 ? undefined : this.#entries[index];
  }

  /**
   * The account of the messages DevHub wrote, now (`SendLedger.account`):
   * the index the conservation walks hold to `sendAccountOf`.
   */
  account(): SendAccount {
    return this.#ledger().account();
  }

  /** The transcript now, never to change again. */
  snapshot(): Transcript {
    this.#owned = false;
    return this.#transcript;
  }

  apply(event: ConversationEvent): void {
    const transcript = this.#transcript;
    switch (event.type) {
      case "entry":
        this.#putEntry(
          event.entry,
          this.#keepsLedger &&
            (sendOf(event.entry) !== undefined ||
              event.entry.kind === "turn-end")
            ? this.#ledger()
            : this.#ledgerValue,
        );
        this.#transcript = { ...transcript, entries: this.#entries };
        return;
      case "text-delta":
        this.#appendDelta(event.entry, event.block, event.text);
        this.#transcript = { ...transcript, entries: this.#entries };
        return;
      case "request-opened":
        this.#transcript = {
          ...transcript,
          requests: this.#openRequest(event.request),
        };
        return;
      case "request-closed":
        this.#transcript = {
          ...transcript,
          requests: closeRequest(transcript.requests, event.request),
        };
        return;
      case "session":
        this.#transcript = { ...transcript, session: event.session };
        return;
      case "state": {
        const running =
          event.state.phase === "ready" && event.state.turn === "running";
        this.#transcript = {
          ...transcript,
          state: event.state,
          // A compaction is part of a turn: no turn running, none going on.
          compacting: running ? transcript.compacting : false,
          // The first instant known of the turn, kept while it runs.
          turnStartedAt: running
            ? (transcript.turnStartedAt ?? event.at)
            : undefined,
        };
        return;
      }
      case "usage":
        this.#transcript = { ...transcript, usage: event.usage };
        return;
      case "pending":
        this.#transcript = { ...transcript, pending: event.pending };
        return;
      case "sending": {
        if (this.#keepsLedger) {
          this.#leaveSending(event.sending);
          this.#ledger().sending(event.sending.map((each) => each.id));
        }
        this.#transcript = { ...transcript, sending: event.sending };
        return;
      }
      case "dropped":
        this.#transcript = this.#drop(transcript, event.sends, event.reason);
        return;
      case "unread":
        this.#transcript = { ...transcript, unread: event.sends };
        return;
      case "turn-open":
        this.#transcript = { ...transcript, turnOpen: event.open };
        return;
      case "restoring":
        this.#transcript = { ...transcript, restoring: event.restoring };
        return;
      case "background-tasks":
        this.#transcript = {
          ...transcript,
          backgroundTasks: this.#backgroundTasks(event.tasks),
        };
        return;
      case "foreground-tasks":
        this.#transcript = {
          ...transcript,
          foregroundTasks: this.#foregroundTasks(event.tasks),
        };
        return;
      case "mcp":
        this.#transcript = { ...transcript, mcp: event.mcp };
        return;
      case "mcp-sign-in":
        this.#transcript = { ...transcript, mcpSignIn: event.signIn };
        return;
      case "goal":
        this.#transcript = { ...transcript, goal: event.goal };
        return;
      case "limit-resume":
        this.#transcript = { ...transcript, limitResume: event.resume };
        return;
      case "compacting": {
        const { state } = transcript;
        if (
          event.compacting &&
          (state.phase !== "ready" || state.turn !== "running")
        ) {
          throw new TranscriptInvariantError(
            "a compaction started while no turn is running",
          );
        }
        this.#transcript = { ...transcript, compacting: event.compacting };
        return;
      }
      case "rewound": {
        // A copy: the rewind may cut the entries in place.
        const before = [...this.#entries];
        const ledger = this.#ledgerKept();
        this.#rewind(event.from);
        ledger?.retain(this.#entries);
        // No turn waits on a call once the turns are taken back.
        this.#transcript = {
          ...this.#dropTaken(transcript, before, "rewind"),
          entries: this.#entries,
          foregroundTasks: [],
        };
        return;
      }
      case "retracted": {
        const ledger = this.#ledgerKept();
        const gone = new Set(event.entries);
        // An entry under a call that goes, goes with it.
        for (const entry of this.#entries) {
          const parent = parentOf(entry);
          if (parent !== null && gone.has(parent)) gone.add(entry.id);
        }
        // A refused answer is the model's: never a message DevHub wrote.
        for (const entry of this.#entries) {
          if (gone.has(entry.id) && sendOf(entry) !== undefined) {
            throw new TranscriptInvariantError(
              `entry ${entry.id}, which message ${sendOf(entry)!} became, was retracted`,
            );
          }
        }
        this.#entries = this.#entries.filter((entry) => !gone.has(entry.id));
        this.#owned = true;
        this.#index = undefined;
        ledger?.retain(this.#entries);
        this.#transcript = {
          ...transcript,
          entries: this.#entries,
          requests: transcript.requests.filter(
            (request) =>
              request.entry === undefined || !gone.has(request.entry),
          ),
          foregroundTasks: transcript.foregroundTasks.filter(
            (task) => !gone.has(task.call),
          ),
        };
        return;
      }
      case "session-switched": {
        const open = transcript.requests[0];
        if (open !== undefined) {
          throw new TranscriptInvariantError(
            `a switch to session ${event.session} while request ${open.id} is open`,
          );
        }
        const running = transcript.backgroundTasks[0];
        if (running !== undefined) {
          throw new TranscriptInvariantError(
            `a switch to session ${event.session} while background task ${running.id} is running`,
          );
        }
        const ledger = this.#ledgerKept();
        const before = this.#entries;
        this.#entries = [];
        this.#owned = true;
        this.#index = undefined;
        ledger?.retain(this.#entries);
        this.#transcript = {
          ...this.#dropTaken(transcript, before, "resume"),
          entries: this.#entries,
          usage: undefined,
          foregroundTasks: [],
          session: { ...transcript.session, sessionId: event.session },
        };
        return;
      }
      case "restarted":
        // The adapter names what the stopped CLI had not taken (`dropped`)
        // before it says the CLI was started again.
        if (transcript.sending.length > 0) {
          throw new TranscriptInvariantError(
            `the CLI was started again with message ${transcript.sending[0]!.id} still sending and not dropped`,
          );
        }
        this.#own();
        for (let index = 0; index < this.#entries.length; index += 1) {
          this.#entries[index] = withProcessEnded(this.#entries[index]!);
        }
        this.#transcript = {
          ...transcript,
          entries: this.#entries,
          requests: [],
          sending: [],
          backgroundTasks: [],
          foregroundTasks: [],
          compacting: false,
        };
        return;
      default:
        unknownEvent(event);
    }
  }

  /**
   * The messages that leave `sending` for `next`: each became an entry, or
   * was dropped. One that went nowhere is the adapter's bookkeeping broken.
   */
  #leaveSending(next: readonly SendingMessage[]): void {
    const kept = new Set(next.map((each) => each.id));
    const left = this.#transcript.sending.filter((each) => !kept.has(each.id));
    if (left.length === 0) return;
    const ledger = this.#ledger();
    const lost = left.find(
      (each) => !ledger.isDropped(each.id) && !ledger.isEntered(each.id),
    );
    if (lost !== undefined) {
      this.#refuse(
        this.#transcript,
        `message ${lost.id} left sending, but no entry is it and it was not dropped`,
        (whole) => !whole.dropped(lost.id) && !whole.entered(lost.id),
      );
    }
  }

  /**
   * The ledger refuses an event: an invariant error when the whole
   * transcript (`wholeReadOf`) says the same (`confirmed`). When it does
   * not, the ledger broke: it is rebuilt from the transcript, the break is
   * kept to be said (`takeLedgerBreaks`), and the event goes through — the
   * transcript is the source, the ledger only its index.
   */
  #refuse(
    transcript: Transcript,
    refusal: string,
    confirmed: (whole: WholeRead) => boolean,
  ): void {
    if (confirmed(wholeReadOf(transcript)))
      throw new TranscriptInvariantError(refusal);
    this.#ledgerValue = SendLedger.of(transcript);
    this.#ledgerBreaks.push(ledgerBreakSaying(refusal));
  }

  /** The ledger breaks since the last call (`#refuse`), each said once; the caller says them. */
  takeLedgerBreaks(): readonly string[] {
    if (this.#ledgerBreaks.length === 0) return [];
    const taken = this.#ledgerBreaks;
    this.#ledgerBreaks = [];
    return taken;
  }

  #drop(
    transcript: Transcript,
    sends: readonly string[],
    reason: DropReason,
  ): Transcript {
    if (sends.length === 0) return transcript;
    const gone = new Set<string>();
    for (const send of sends) {
      if (gone.has(send))
        throw new TranscriptInvariantError(`message ${send} was dropped twice`);
      gone.add(send);
      if (!this.#keepsLedger) continue;
      // Read afresh each time: a break rebuilds it (`#refuse`).
      if (this.#ledger().isDropped(send))
        this.#refuse(transcript, `message ${send} was dropped twice`, (whole) =>
          whole.dropped(send),
        );
      const answered = this.#ledger().answeredBy(send);
      if (answered !== undefined)
        this.#refuse(
          transcript,
          `message ${send} was dropped, but turn ${answered} answered it`,
          (whole) => whole.answeredBy(send) !== undefined,
        );
    }
    const dropped = [
      ...transcript.dropped,
      ...sends.map((send) => ({ send, reason })),
    ];
    this.#ledgerKept()?.drop(sends, dropped);
    return {
      ...transcript,
      sending: transcript.sending.some((each) => gone.has(each.id))
        ? transcript.sending.filter((each) => !gone.has(each.id))
        : transcript.sending,
      dropped,
    };
  }

  /**
   * The messages DevHub wrote that were entries of `before` and are not of
   * the entries now (a rewind, a switch of session took them), or were
   * answered by a turn's end that is not, dropped for `reason` unless they
   * were already.
   */
  #dropTaken(
    transcript: Transcript,
    before: readonly TranscriptEntry[],
    reason: DropReason,
  ): Transcript {
    // The ledger is already `#entries`' (`SendLedger.retain`); without
    // one, the whole transcript with them is read.
    const ledger = this.#ledgerKept();
    const read: WholeRead =
      ledger === undefined
        ? wholeReadOf({ ...transcript, entries: this.#entries })
        : {
            entered: (send) => ledger.isEntered(send),
            dropped: (send) => ledger.isDropped(send),
            answeredBy: (send) => ledger.answeredBy(send),
          };
    const gone = new Set<string>();
    for (const entry of before) {
      // A message whose entry went; or one that stays, whose answer went
      // with the end of the turn that gave it: nothing answers it again.
      const sends =
        entry.kind === "turn-end"
          ? entry.answers
          : [sendOf(entry) ?? []].flat();
      for (const send of sends) {
        if (read.dropped(send) || read.answeredBy(send) !== undefined) continue;
        if (entry.kind === "turn-end" || !read.entered(send)) gone.add(send);
      }
    }
    return this.#drop(transcript, [...gone], reason);
  }

  /**
   * A turn answers only messages the CLI took (entries), not dropped, that
   * no other turn answered.
   */
  #checkAnswers(end: TurnEndEntry): void {
    for (const send of end.answers) {
      const ledger = this.#ledger();
      const problem = answerProblem(end, send, {
        entered: (one) => ledger.isEntered(one),
        dropped: (one) => ledger.isDropped(one),
        answeredBy: (one) => ledger.answeredBy(one),
      });
      if (problem !== undefined)
        this.#refuse(
          this.#transcript,
          `turn ${end.id} answers message ${send}, ${problem}`,
          (whole) => answerProblem(end, send, whole) !== undefined,
        );
    }
  }

  /** The ledger, built from the transcript as it stands if it is not yet. */
  #ledger(): SendLedger {
    if (!this.#keepsLedger)
      throw new Error(
        "this transcript fold keeps no ledger of the messages DevHub wrote",
      );
    this.#ledgerValue ??= SendLedger.of(this.#transcript);
    return this.#ledgerValue;
  }

  /** `#ledger()`, when this fold keeps one. */
  #ledgerKept(): SendLedger | undefined {
    return this.#keepsLedger ? this.#ledger() : undefined;
  }

  /** Make `#entries` this fold's own to change: a copy, once per snapshot. */
  #own(): void {
    if (this.#owned) return;
    this.#entries = [...this.#entries];
    this.#owned = true;
  }

  #indexOf(id: EntryId): number {
    if (!this.#indexed) {
      // Searched from the end: the entries events touch — the one streaming,
      // the tool running — are almost always the last few.
      const entries = this.#entries;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        if (entries[index]!.id === id) return index;
      }
      return -1;
    }
    let map = this.#index;
    if (map === undefined) {
      map = new Map();
      this.#entries.forEach((entry, index) => map!.set(entry.id, index));
      this.#index = map;
    }
    return map.get(id) ?? -1;
  }

  #requireToolEntry(id: EntryId, role: string): void {
    const index = this.#indexOf(id);
    if (index < 0) {
      throw new TranscriptInvariantError(`${role} ${id} is not an entry`);
    }
    const kind = this.#entries[index]!.kind;
    if (kind !== "tool") {
      throw new TranscriptInvariantError(
        `${role} ${id} is a ${kind} entry, not a tool call`,
      );
    }
  }

  /** `ledger`: the fold's, when it is built or `entry` touches it. */
  #putEntry(entry: TranscriptEntry, ledger: SendLedger | undefined): void {
    if (
      ledger !== undefined &&
      entry.kind === "turn-end" &&
      entry.answers.length > 0
    ) {
      this.#checkAnswers(entry);
      // A break rebuilt it.
      ledger = this.#ledger();
    }
    const index = this.#indexOf(entry.id);
    if (index < 0) {
      const parent = parentOf(entry);
      // A child arrives after the call that started it: the parent must
      // already be here, which is also what keeps the tree free of cycles.
      if (parent !== null)
        this.#requireToolEntry(parent, `parent of ${entry.id}`);
      this.#own();
      this.#entries.push(entry);
      this.#index?.set(entry.id, this.#entries.length - 1);
      ledger?.put(entry, undefined);
      return;
    }
    const previous = this.#entries[index]!;
    if (previous.kind !== entry.kind) {
      throw new TranscriptInvariantError(
        `entry ${entry.id} was a ${previous.kind} and cannot become a ${entry.kind}`,
      );
    }
    if (parentOf(previous) !== parentOf(entry)) {
      throw new TranscriptInvariantError(
        `entry ${entry.id} cannot move from parent ${parentOf(previous)} to ${parentOf(entry)}`,
      );
    }
    // Which message DevHub wrote an entry is stays (`Transcript.dropped`).
    if (sendOf(previous) !== undefined && sendOf(previous) !== sendOf(entry)) {
      throw new TranscriptInvariantError(
        `entry ${entry.id} was message ${sendOf(previous)!} and cannot become ${String(sendOf(entry))}`,
      );
    }
    this.#own();
    this.#entries[index] = entry;
    ledger?.put(entry, previous);
  }

  #appendDelta(id: EntryId, block: number, text: string): void {
    const index = this.#indexOf(id);
    if (index < 0) {
      throw new TranscriptInvariantError(
        `text delta for ${id}, which is not an entry`,
      );
    }
    const entry = this.#entries[index]!;
    if (entry.kind !== "assistant") {
      throw new TranscriptInvariantError(
        `text delta for ${id}, which is a ${entry.kind} entry`,
      );
    }
    if (!entry.streaming) {
      throw new TranscriptInvariantError(
        `text delta for ${id}, which is no longer streaming`,
      );
    }
    const target = entry.blocks[block];
    if (target === undefined) {
      throw new TranscriptInvariantError(
        `text delta for block ${block} of ${id}, which has ${entry.blocks.length}`,
      );
    }
    let grown: AssistantBlock;
    switch (target.kind) {
      case "text":
        grown = { ...target, markdown: target.markdown + text };
        break;
      case "thinking":
        grown = { ...target, text: target.text + text };
        break;
      case "plan":
        throw new TranscriptInvariantError(
          `text delta for block ${block} of ${id}, which is a plan`,
        );
    }
    const blocks = [...entry.blocks];
    blocks[block] = grown;
    this.#own();
    this.#entries[index] = { ...entry, blocks };
  }

  #openRequest(request: PendingRequest): readonly PendingRequest[] {
    const { requests } = this.#transcript;
    if (requests.some((pending) => pending.id === request.id)) {
      throw new TranscriptInvariantError(
        `request ${request.id} is already open`,
      );
    }
    if (request.entry !== undefined) {
      this.#requireToolEntry(request.entry, `subject of request ${request.id}`);
    }
    return [...requests, request];
  }

  #backgroundTasks(tasks: readonly RunningTask[]): readonly RunningTask[] {
    const seen = new Set<string>();
    for (const task of tasks) {
      if (seen.has(task.id)) {
        throw new TranscriptInvariantError(
          `background task ${task.id} is listed twice`,
        );
      }
      seen.add(task.id);
      if (task.call !== undefined)
        this.#requireToolEntry(task.call, `call of background task ${task.id}`);
    }
    return tasks;
  }

  #foregroundTasks(
    tasks: readonly ForegroundTask[],
  ): readonly ForegroundTask[] {
    const seen = new Set<string>();
    for (const task of tasks) {
      if (seen.has(task.id)) {
        throw new TranscriptInvariantError(
          `foreground task ${task.id} is listed twice`,
        );
      }
      seen.add(task.id);
      this.#requireToolEntry(task.call, `call of foreground task ${task.id}`);
    }
    return tasks;
  }

  #rewind(from: EntryId): void {
    const transcript = this.#transcript;
    const open = transcript.requests[0];
    if (open !== undefined) {
      throw new TranscriptInvariantError(
        `a rewind to ${from} while request ${open.id} is open`,
      );
    }
    const index = this.#indexOf(from);
    if (index < 0) {
      throw new TranscriptInvariantError(
        `a rewind to ${from}, which is not an entry`,
      );
    }
    const entry = this.#entries[index]!;
    if (entry.kind !== "user" || entry.parent !== null) {
      throw new TranscriptInvariantError(
        `a rewind to ${from}: ${from} is a ${entry.kind} entry, not a message the person sent`,
      );
    }
    const orphan = transcript.backgroundTasks.find((task) => {
      if (task.call === undefined) return false;
      const call = this.#indexOf(task.call);
      return call < 0 || call >= index;
    });
    if (orphan !== undefined) {
      throw new TranscriptInvariantError(
        `a rewind to ${from} takes back ${orphan.call}, which started background task ${orphan.id}, still running`,
      );
    }
    for (let at = index; at < this.#entries.length; at += 1) {
      this.#index?.delete(this.#entries[at]!.id);
    }
    if (this.#owned) this.#entries.length = index;
    else {
      this.#entries = this.#entries.slice(0, index);
      this.#owned = true;
    }
  }
}

function unknownEvent(event: never): never {
  throw new TranscriptInvariantError(
    `unknown conversation event ${JSON.stringify((event as { type?: unknown }).type)}`,
  );
}

/** The message DevHub wrote that `entry` is, if it is one. */
export function sendOf(entry: TranscriptEntry): string | undefined {
  return entry.kind === "user" || entry.kind === "command"
    ? entry.send
    : undefined;
}

export function parentOf(entry: TranscriptEntry): EntryId | null {
  return entry.kind === "turn-end" ? null : entry.parent;
}

/**
 * `entry` once the CLI process that was running it has ended (it was
 * replaced, or the entry is read back from a session file): a call still
 * running was interrupted, a message still streaming ends where it got to,
 * and a subagent or background task it started cannot run now, though how it
 * ended nobody recorded. Anything else is as it was.
 */
export function withProcessEnded(entry: TranscriptEntry): TranscriptEntry {
  switch (entry.kind) {
    case "assistant":
      return entry.streaming ? { ...entry, streaming: false } : entry;
    case "tool": {
      const status = entry.status === "running" ? "interrupted" : entry.status;
      const spawns =
        entry.spawns?.state === "running" || entry.spawns?.state === "idle"
          ? { ...entry.spawns, state: "unknown" as const }
          : entry.spawns;
      const background =
        entry.background?.state === "running"
          ? { state: "unknown" as const, summary: undefined }
          : entry.background;
      return status === entry.status &&
        spawns === entry.spawns &&
        background === entry.background
        ? entry
        : { ...entry, status, spawns, background };
    }
    default:
      return entry;
  }
}

function closeRequest(
  requests: readonly PendingRequest[],
  id: RequestId,
): readonly PendingRequest[] {
  const remaining = requests.filter((pending) => pending.id !== id);
  if (remaining.length === requests.length) {
    throw new TranscriptInvariantError(`request ${id} is not open`);
  }
  return remaining;
}

// ---------------------------------------------------------------------------
// Readings. Pure derivations the reconcile round and the page both take from
// a Transcript, so neither works them out a second time.

/** Whether two lists of background tasks say the same, task for task. */
export function sameRunningTasks(
  one: readonly RunningTask[],
  other: readonly RunningTask[],
): boolean {
  return (
    one.length === other.length &&
    one.every(
      (task, index) =>
        task.id === other[index]!.id &&
        task.kind === other[index]!.kind &&
        task.title === other[index]!.title &&
        task.call === other[index]!.call &&
        task.startedAt === other[index]!.startedAt &&
        sameStoppable(task.stoppable, other[index]!.stoppable),
    )
  );
}

function sameStoppable(
  one: RunningTask["stoppable"],
  other: RunningTask["stoppable"],
): boolean {
  return one === true || other === true
    ? one === other
    : one.reason === other.reason;
}

/** The entries directly under `parent` (`null` for the top level), in display order. */
export function childrenOf(
  transcript: Transcript,
  parent: EntryId | null,
): readonly TranscriptEntry[] {
  return transcript.entries.filter((entry) => parentOf(entry) === parent);
}

/**
 * The usage limit the conversation stands stopped at, if it does: its last
 * top-level entry is the end of a turn a limit stopped (`TurnEndEntry.limit`),
 * and nothing has happened since — no turn running, nothing written and not
 * taken, nothing held, no question open. Anything that moves the
 * conversation on — the person's words, a turn the Agent starts, a restart,
 * a rewind, another session — ends it, which is the one rule that ends a
 * `LimitResume`.
 */
export function limitStop(transcript: Transcript):
  | {
      readonly entry: EntryId;
      readonly resetsAt: number | undefined;
      /** What the CLI said of the failure (`TurnEndEntry.detail`). */
      readonly detail?: string;
    }
  | undefined {
  const { state, requests, pending, sending, entries } = transcript;
  if (state.phase !== "ready" || state.turn !== "none") return undefined;
  if (requests.length > 0 || pending.length > 0 || sending.length > 0)
    return undefined;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (parentOf(entry) !== null) continue;
    if (entry.kind !== "turn-end") return undefined;
    // The adapter's reading of the CLI's own signal first; else a failed
    // turn whose words are the CLI's usage-limit message
    // (`usageLimitSaid`).
    if (
      entry.limit === undefined &&
      (entry.outcome !== "failed" || usageLimitSaid(entry.detail) === undefined)
    )
      return undefined;
    return {
      entry: entry.id,
      resetsAt: entry.limit?.resetsAt,
      ...(entry.detail === undefined ? {} : { detail: entry.detail }),
    };
  }
  return undefined;
}

/**
 * When a usage limit lifts, as a CLI's failure says it (`usageLimitSaid`):
 * an instant, a clock time (the next one after the failure was seen, in
 * the machine's local time), or a span from then.
 */
export type LimitResetSaid =
  | { readonly kind: "at"; readonly at: number }
  | { readonly kind: "clock"; readonly hour: number; readonly minute: number }
  | { readonly kind: "in"; readonly ms: number };

/**
 * Whether a failed turn's words are its CLI's usage-limit message, and when
 * they say it lifts (`reset`, absent: they do not say). The one place a
 * usage limit is read from text, beside the structured readings
 * (`usedUpReset`, the adapters' `LimitStop`), which come first wherever
 * they exist:
 *
 * - Codex: "You've hit your usage limit. … try again at 5:18 AM." (or
 *   "try again in 2 hours 5 minutes");
 * - Claude Code: "Claude AI usage limit reached|1760000000" (the reset in
 *   epoch seconds), "5-hour limit reached ∙ resets 3pm", "You've hit your
 *   limit · resets 5:30am (Asia/Tokyo)".
 *
 * Undefined: not a usage-limit message — the failure stays what it is.
 */
export function usageLimitSaid(
  text: string | undefined,
): { readonly reset?: LimitResetSaid } | undefined {
  if (text === undefined) return undefined;
  const limited =
    /you'?ve hit your (?:usage |session |weekly )?limit/iu.test(text) ||
    /usage limit (?:reached|exceeded)/iu.test(text) ||
    /\b(?:\d+-hour|weekly|session) limit reached\b/iu.test(text);
  if (!limited) return undefined;
  const epoch = /usage limit reached\|(\d{9,11})\b/iu.exec(text);
  if (epoch !== null)
    return { reset: { kind: "at", at: Number(epoch[1]) * 1000 } };
  const clock =
    /(?:try again at|resets(?: at)?)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/iu.exec(
      text,
    );
  if (clock !== null) {
    const raw = Number(clock[1]);
    const minute = clock[2] === undefined ? 0 : Number(clock[2]);
    const half = clock[3]?.toLowerCase();
    // A bare hour with no minutes and no am/pm is not a time.
    if (clock[2] === undefined && half === undefined) return {};
    const hour =
      half === undefined ? raw : (raw % 12) + (half === "pm" ? 12 : 0);
    if (hour > 23 || minute > 59) return {};
    return { reset: { kind: "clock", hour, minute } };
  }
  const span =
    /try again in\s+((?:~?\d+\s*(?:days?|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)/iu.exec(
      text,
    );
  if (span !== null) {
    const units: Record<string, number> = {
      d: 86_400_000,
      h: 3_600_000,
      m: 60_000,
      s: 1_000,
    };
    let ms = 0;
    for (const part of span[1]!.matchAll(/(\d+)\s*([dhms])/giu))
      ms += Number(part[1]) * units[part[2]!.toLowerCase()]!;
    if (ms > 0) return { reset: { kind: "in", ms } };
  }
  return {};
}

/**
 * Whether a provider's refusal, in its own words, says the agent is not
 * signed in: its sign-in is missing, expired or revoked, and only the
 * person signing in again gets past it. The one place it is read from
 * text, beside the structured signals the adapters read first (Claude's
 * `authentication_failed`, Codex's `unauthorized` and `account/read`):
 * each adapter reads a refusal of the provider's (never a tool's output)
 * through it, so a sign-in stop is the same condition
 * (`ConversationFailure` `not_signed_in`) whichever CLI said it, and in
 * whichever words:
 *
 * - Claude Code: "Invalid API key · Please run /login", "OAuth token has
 *   expired. Please obtain a new token or refresh your existing token.",
 *   "API Error: 401 … authentication_error";
 * - Codex: "Your access token could not be refreshed because your refresh
 *   token has expired. Please log out and sign in again.";
 * - OpenCode, Cursor (ACP): "Authentication required", "Unauthorized".
 */
export function signInSaid(text: string | undefined): boolean {
  if (text === undefined) return false;
  return (
    /\b(?:unauthori[sz]ed|unauthenticated|authentication(?:_| )(?:required|failed|error))\b/iu.test(
      text,
    ) ||
    /\bnot (?:signed|logged) in\b/iu.test(text) ||
    /\bplease (?:run \/login|log ?in|sign ?in)\b/iu.test(text) ||
    /\b(?:sign|log) ?in again\b/iu.test(text) ||
    /\binvalid (?:api key|x-api-key|bearer token|access token|credentials?)\b/iu.test(
      text,
    ) ||
    /\b(?:oauth|access|refresh|auth) token (?:has |was |is )?(?:expired|revoked|been revoked|invalid)\b/iu.test(
      text,
    ) ||
    /\brefresh token\b.*\b(?:expired|revoked|already used|invalid)\b/iu.test(
      text,
    )
  );
}

/**
 * The documented command that signs CLI `kind` (a profile's kind) in, in a
 * terminal on the agent's machine: what DevHub tells the person when the
 * provider says the agent is not signed in. DevHub never signs in itself.
 */
export function signInCommand(kind: string): string {
  switch (kind) {
    case "claude":
      return "claude auth login";
    case "codex":
      return "codex login";
    case "opencode":
      return "opencode auth login";
    case "cursor":
      return "cursor-agent login";
    case "acp":
      return "エージェント自身のドキュメントにあるサインイン手順";
    default:
      return `${kind} のサインイン`;
  }
}

/**
 * The words DevHub writes, for the person, into a conversation a failure
 * stopped (`turnStop`), once its CLI is started again on the same session
 * (`AgentConversation.restart`): the turn the failure stopped is gone on
 * with from where it stopped (`after-stop`).
 */
export function resumeAfterStopMessage(kind: TurnStop["kind"]): string {
  return kind === "sign_in"
    ? "サインインが切れて止まっていました。サインインし直したので、止まったところから作業を続けてください。"
    : "失敗して止まっていました。起動し直したので、止まったところから作業を続けてください。";
}

/**
 * A turn a failure stopped, that a CLI started again can go on with: the
 * provider said the agent is not signed in (`sign_in`, `signInStop`), or
 * the last turn failed for any other reason and nothing has happened since
 * (`failed`: the conversation reads `error`, `conversationStatus`) — but not
 * at a usage limit, whose resume is its own (`limitStop`), and not a CLI
 * that refused to start or that DevHub could not read, which stopped no turn.
 */
export interface TurnStop {
  readonly kind: "sign_in" | "failed";
  /** What the provider or the CLI said of it. */
  readonly detail: string;
}

/** The turn a failure stopped, if one stands (`TurnStop`). */
export function turnStop(transcript: Transcript): TurnStop | undefined {
  const signedOut = signInStop(transcript);
  if (signedOut !== undefined) return { kind: "sign_in", ...signedOut };
  if (transcript.state.phase !== "ready") return undefined;
  if (conversationStatus(transcript) !== "error") return undefined;
  if (limitStop(transcript) !== undefined) return undefined;
  for (let index = transcript.entries.length - 1; index >= 0; index -= 1) {
    const entry = transcript.entries[index]!;
    if (entry.kind === "turn-end")
      return { kind: "failed", detail: entry.detail ?? "" };
  }
  return undefined;
}

/**
 * Whether the conversation stands stopped because its provider says the
 * agent is not signed in (`ConversationFailure` `not_signed_in`, whichever
 * adapter read it): the one reading of the condition, until a CLI started
 * again on the session lifts it. Its words, when so.
 */
export function signInStop(
  transcript: Pick<Transcript, "state">,
): { readonly detail: string } | undefined {
  const { state } = transcript;
  return state.phase === "broken" && state.failure.code === "not_signed_in"
    ? { detail: state.failure.detail }
    : undefined;
}

/**
 * When the usage limit a conversation stands stopped at (`limitStop`)
 * lifts, from the best reading there is: the CLI's own on the turn's end;
 * else a window of the same CLI's readout used up (`usedUpReset`, the
 * usage readers' and the agents' reports) and not reset by `now`; else what
 * the failure's words say (`usageLimitSaid`), read against `now`, when the
 * stop was first seen. Undefined: nothing says.
 */
export function limitResetAt(
  stop: { readonly resetsAt: number | undefined; readonly detail?: string },
  windows: readonly RateLimit[] | undefined,
  now: number,
): number | undefined {
  if (stop.resetsAt !== undefined) return stop.resetsAt;
  const read = usedUpReset(
    (windows ?? []).filter(
      (one) => one.resetsAt !== undefined && one.resetsAt > now,
    ),
  );
  if (read !== undefined) return read;
  const reset = usageLimitSaid(stop.detail)?.reset;
  if (reset === undefined) return undefined;
  switch (reset.kind) {
    case "at":
      return reset.at;
    case "in":
      return now + reset.ms;
    case "clock": {
      const at = new Date(now);
      at.setHours(reset.hour, reset.minute, 0, 0);
      if (at.getTime() <= now) at.setDate(at.getDate() + 1);
      return at.getTime();
    }
  }
}

/**
 * The notice an adapter writes when the API refused a request because the
 * organization has no credit left (`creditRefusal`): what `creditStop` reads.
 */

/**
 * Whether an API error is Anthropic's "no credit left": a 400
 * `invalid_request_error` (the CLI says `invalid_request`, or
 * `billing_error`) whose text says the credit balance is too low ("Your
 * credit balance is too low to access the Anthropic API…", Claude Code's
 * "Credit balance too low · Add funds: …").
 */
export function creditRefusal(error: string, text: string): boolean {
  return (
    /invalid_request|billing_error/u.test(error) &&
    /credit balance/iu.test(text)
  );
}

/**
 * Whether the conversation's latest turn was refused for want of API credit:
 * the credit notice is newer than any turn that completed.
 */
export function creditStop(transcript: Transcript): boolean {
  const { entries } = transcript;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (parentOf(entry) !== null) continue;
    if (entry.kind === "turn-end" && entry.outcome === "completed")
      return false;
    if (
      entry.kind === "notice" &&
      entry.text === NOTICE_WORDS.creditExhausted().text
    )
      return true;
  }
  return false;
}

/** Whether the most recent turn ended in failure. False before any turn has ended. */
export function lastTurnFailed(transcript: Transcript): boolean {
  return lastTurnOutcome(transcript) === "failed";
}

/**
 * How the conversation's last turn ended (its `turn-end`): completed,
 * interrupted (the person's stop, or DevHub's), or failed; undefined while
 * no turn has ended.
 */
export function lastTurnOutcome(
  transcript: Pick<Transcript, "entries">,
): TurnOutcome | undefined {
  for (let index = transcript.entries.length - 1; index >= 0; index -= 1) {
    const entry = transcript.entries[index]!;
    if (entry.kind === "turn-end") return entry.outcome;
  }
  return undefined;
}

/**
 * A permission prompt the Agent's CLI waits on, as the orchestrator's board
 * shows it (docs/orchestrator.md "DevHub's own kinds"):
 * the request to answer, what is asked in Markdown, and the CLI's choices.
 */
export interface PermissionAsk {
  readonly request: string;
  /** What is asked: the tool, the command, the files, the CLI's reason. */
  readonly what: string;
  readonly choices: readonly RequestChoice[];
}

/** The most an asked command, input or diff takes on the board. */
const ASK_LIMIT = 4000;

function cut(text: string): string {
  return text.length <= ASK_LIMIT
    ? text
    : `${text.slice(0, ASK_LIMIT)}\n… (${String(text.length - ASK_LIMIT)} 文字省略)`;
}

function fenced(text: string, lang = ""): string {
  const ticks = /`{3,}/u.test(text) ? "~~~~" : "```";
  return `${ticks}${lang}\n${cut(text)}\n${ticks}`;
}

/**
 * A question the Agent asks through its CLI's question tool (Claude's
 * AskUserQuestion, Codex's requestUserInput): for a managed member, its
 * task's leader answers it (docs/orchestrator.md "DevHub's own kinds").
 */
export interface QuestionAsk {
  readonly request: string;
  readonly questions: readonly Question[];
}

/** The first open request that is a question (never a permission prompt). */
export function questionAsk(
  transcript: Pick<Transcript, "requests">,
): QuestionAsk | undefined {
  for (const one of transcript.requests)
    if (one.subject.kind === "question")
      return { request: one.id, questions: one.subject.questions };
  return undefined;
}

/**
 * The answer that declines question request `request` with `words`, for
 * the Agent to read (statiolake/project-items#373: an orchestrated member's
 * question is declined, never left waiting): its CLI's own decline where it
 * offers one that carries words (Claude's AskUserQuestion: a deny, its
 * message `words`); else, where the protocol has none (Codex's
 * requestUserInput takes only answers), `words` as the answer to each
 * question. Undefined: `request` asks no questions.
 */
export function declineQuestions(
  request: PendingRequest,
  words: string,
): RequestAnswer | undefined {
  if (request.subject.kind !== "question") return undefined;
  const decline = request.choices.find(
    (one) => one.tone === "deny" && one.takesText,
  );
  if (decline !== undefined)
    return { kind: "choice", choiceId: decline.id, text: words };
  return {
    kind: "answers",
    values: Object.fromEntries(
      request.subject.questions.map((one) => [one.id, words]),
    ),
  };
}

/**
 * The first open request that is a permission prompt — a tool call, a
 * command or a file change; never a question or an MCP form.
 */
export function permissionAsk(
  transcript: Pick<Transcript, "requests">,
): PermissionAsk | undefined {
  const request = transcript.requests.find(
    (one) =>
      one.subject.kind === "tool" ||
      one.subject.kind === "command" ||
      one.subject.kind === "file-change",
  );
  if (request === undefined) return undefined;
  const { subject } = request;
  const lines: string[] = [];
  switch (subject.kind) {
    case "tool":
      lines.push(`ツール: \`${subject.tool}\` — ${subject.title}`);
      lines.push(fenced(JSON.stringify(subject.input, null, 2), "json"));
      if (subject.reason !== undefined) lines.push(`理由: ${subject.reason}`);
      break;
    case "command":
      lines.push(`コマンド (\`${subject.cwd}\` で):`);
      lines.push(fenced(subject.command, "sh"));
      if (subject.reason !== undefined) lines.push(`理由: ${subject.reason}`);
      break;
    case "file-change":
      lines.push(
        `ファイルの変更: ${subject.files.map((one) => `\`${one.path}\``).join(", ")}`,
      );
      lines.push(
        fenced(subject.files.map((one) => one.unifiedDiff).join("\n"), "diff"),
      );
      break;
    default:
      return undefined;
  }
  return {
    request: request.id,
    what: lines.join("\n\n"),
    choices: request.choices,
  };
}

/**
 * The Agent's status, read off its conversation. A failed turn stays `error`
 * until the next turn starts; a pending request is `waiting` even mid-turn,
 * because somebody has to answer it before the turn goes anywhere.
 *
 * Working is the turn's alone: the adapter says a turn runs from the moment
 * a message is written to the CLI until the CLI's own end of the turn that
 * answers it (Claude's `result`, Codex's `turn/completed`), whatever the CLI
 * printed or did not print in between. What is drawn as sending plays no
 * part in it. DevHub's hold on the person's words counts too, because
 * stopping the CLI (a stop, a continue) loses them: one DevHub holds at the
 * prompt — open to change, or its write failed — waits on the person
 * (`waiting`).
 *
 * With no turn running, what the Agent set going apart from its turn — a
 * command, a subagent, a teammate still at work — is `background`: it is not
 * idle, because stopping it stops them, and it is not working, because it
 * takes the person's next message as an idle Agent does. A failed last turn
 * still says `error` first: that is the one the person has to read.
 */
export function conversationStatus(transcript: Transcript): AgentStatus {
  const { state } = transcript;
  switch (state.phase) {
    case "connecting":
      return "unknown";
    case "broken":
      return "error";
    case "ready":
      if (transcript.requests.length > 0) return "waiting";
      if (state.turn !== "none") return "working";
      if (transcript.pending.length > 0) return "waiting";
      if (lastTurnFailed(transcript)) return "error";
      return transcript.backgroundTasks.length > 0 ? "background" : "idle";
  }
}

/** A `/compact`, with or without its instructions: the CLI's own compaction. */
export function isCompactCommand(text: string | undefined): boolean {
  return text !== undefined && /^\s*\/compact(?:\s|$)/u.test(text);
}

/**
 * Whether the turn running now is upkeep of the conversation rather than
 * work on its task: a turn that only compacts it — DevHub's `/compact` just
 * before the prompt cache goes cold (`CacheKeeper`, origin `auto-compact`:
 * the keep-warm compaction), or the person's own `/compact`. The one
 * predicate (`AgentSnapshot.maintenance`): the orchestrator's escalation
 * notes and `agent.*` events, its 停滞 and the "Finished" notification of
 * the person's own Agents
 * go by the status the Agent had before such a turn, as if it had not run.
 *
 * Read off what started the turn, never its length: the last top-level
 * message since the last turn's end — a `/compact` command (echoed, or drawn
 * when the turn ends) is upkeep, the person's words, an answer or anything
 * else that reached the CLI is work. Until one is drawn, the turn is the
 * oldest message written and not yet taken: Claude prints no echo of a
 * `/compact`, and the turn runs from its write. A compaction the CLI does by
 * itself inside a turn (`compacting`, Claude's auto compact, Codex's
 * `contextCompaction`) is part of that turn's work: whatever started the
 * turn decides. So does a usage-limit resume (`after-limit`): it goes on
 * with the task.
 *
 * The CLI being started on its session again is upkeep too: a `rewinding`
 * turn — a `/resume`, Restart Session, a wake from sleep, the start-up of a
 * rewind — runs until the new CLI has answered its greeting, and does no
 * work (`conversationStatus` still says `working`, for the spinner). What
 * reaches the CLI after it is a turn of its own, and decides for itself.
 */
export function isMaintenanceTurn(transcript: Transcript): boolean {
  const { state, entries } = transcript;
  if (state.phase === "ready" && state.turn === "rewinding") return true;
  if (state.phase !== "ready" || state.turn !== "running") return false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "turn-end") break;
    if (entry.parent !== null) continue;
    if (entry.kind === "user" || entry.kind === "answer") return false;
    if (entry.kind === "command") return isCompactCommand(entry.line);
  }
  const first = transcript.sending[0];
  return first !== undefined && isCompactCommand(first.text);
}

/**
 * Whether the turn running answers a Workspace's group chat: the last
 * top-level message since the last turn's end is the group's (origin
 * `group`), or, until one is drawn, the oldest written and not yet taken
 * is. Such a turn is read in the group (`docs/group-chat.md`): it marks the
 * group's tab, not the Agent's row, and raises no "finished" notification.
 * Decided by origin, as `isMaintenanceTurn` decides upkeep.
 */
export function isGroupTurn(transcript: Transcript): boolean {
  const { state, entries } = transcript;
  if (state.phase !== "ready" || state.turn !== "running") return false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "turn-end") break;
    if (entry.parent !== null) continue;
    if (entry.kind === "user") return entry.origin === "group";
    if (entry.kind === "answer" || entry.kind === "command") return false;
  }
  return transcript.sending[0]?.origin === "group";
}

/**
 * Which context a message sent now lands in, as a key that changes exactly
 * when the model's context starts afresh: another session (a `/resume` to
 * another conversation, a new CLI) or a compaction. A compaction is counted
 * once a `/compact` turn runs (`isMaintenanceTurn`: whatever is sent during
 * it is taken after it, into the compacted context), and not again when its
 * entry is written. A compaction the CLI does by itself (Claude's auto
 * compact, Codex's `contextCompaction`) counts once its entry is written;
 * a subagent's own compaction (`parent`) is not the conversation's. The
 * orchestrator's skill text goes once per key (`EventDispatcher`).
 */
export function contextKey(transcript: Transcript): string {
  const { state, entries } = transcript;
  let compactions = 0;
  for (const entry of entries)
    if (entry.kind === "compaction" && entry.parent === null) compactions += 1;
  let compacting =
    state.phase === "ready" &&
    state.turn === "running" &&
    isMaintenanceTurn(transcript);
  for (let index = entries.length - 1; compacting && index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "turn-end") break;
    if (entry.kind === "compaction" && entry.parent === null)
      compacting = false;
  }
  return `${transcript.session.sessionId ?? "-"}:${String(
    compactions + (compacting ? 1 : 0),
  )}`;
}

/**
 * The status a watcher of work goes by: while a maintenance turn runs
 * (`isMaintenanceTurn`), the one the Agent had before it — idle when none
 * was seen — so it neither starts nor ends anything.
 */
export function workStatus(
  agent: { readonly status: string; readonly maintenance?: boolean },
  before: string | undefined,
): string {
  return agent.maintenance === true && agent.status === "working"
    ? (before ?? "idle")
    : agent.status;
}

/**
 * What the Agent is doing, in its own words: the title of the latest running
 * tool call, else the in-progress step of the latest plan. Outside a turn,
 * what works in the background: the one task's title, or how many there are.
 */
export function conversationActivity(
  transcript: Transcript,
): string | undefined {
  const { state, entries, backgroundTasks } = transcript;
  if (state.phase !== "ready") return undefined;
  if (state.turn !== "running") {
    if (state.turn !== "none" || backgroundTasks.length === 0) return undefined;
    return backgroundTasks.length === 1
      ? backgroundTasks[0]!.title
      : `バックグラウンドタスク ${String(backgroundTasks.length)} 件`;
  }
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "tool" && entry.status === "running") return entry.title;
  }
  const plan = latestPlan(transcript)?.steps;
  return plan?.find((step) => step.status === "in_progress")?.text;
}

/**
 * The Agent's plan as it last stood: the latest plan block of an answer
 * (Codex) or plan a call set (Claude's TodoWrite), and the entry it is on.
 */
export function latestPlan(
  transcript: Transcript,
):
  | { readonly entry: EntryId; readonly steps: readonly PlanStep[] }
  | undefined {
  const { entries } = transcript;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "tool" && entry.plan !== undefined)
      return { entry: entry.id, steps: entry.plan };
    if (entry.kind !== "assistant") continue;
    for (let block = entry.blocks.length - 1; block >= 0; block -= 1) {
      const candidate = entry.blocks[block]!;
      if (candidate.kind === "plan")
        return { entry: entry.id, steps: candidate.steps };
    }
  }
  return undefined;
}

/**
 * How a rewind ended: the conversation was taken back to before the message,
 * or the CLI would not take it back — the conversation has a notice saying
 * why, and nothing was dropped.
 */
export type RewindOutcome = "rewound" | "refused";

/**
 * The messages the conversation can be rewound to before now: the person's
 * top-level messages, those DevHub sent for them after a usage limit
 * included, that the CLI can cut before, when the session can take turns
 * back, nothing is running or waiting, and DevHub holds no message of the
 * person's. Rewinding drops the message and everything after it.
 */
export function rewindTargets(transcript: Transcript): ReadonlySet<EntryId> {
  const { state, session, requests, entries, pending } = transcript;
  if (!session.canRewind || requests.length > 0 || pending.length > 0)
    return NO_TARGETS;
  if (state.phase !== "ready" || state.turn !== "none") return NO_TARGETS;
  return new Set(
    entries.flatMap((entry) =>
      entry.kind === "user" &&
      entry.parent === null &&
      (entry.origin === "person" ||
        entry.origin === "after-limit" ||
        entry.origin === "after-stop") &&
      entry.rewindable
        ? [entry.id]
        : [],
    ),
  );
}

const NO_TARGETS: ReadonlySet<EntryId> = new Set();
