/**
 * The conversation of a GUI Agent, normalized: one shape for Claude and Codex.
 *
 * A protocol adapter turns what its CLI prints into `ConversationEvent`s, and
 * one fold (`transcriptFold.ts`) makes them a `Transcript`. These are the
 * shapes; what is read off one is `conversationReadings.ts`.
 *
 * Nothing here does I/O, and nothing here knows which CLI is on the other end.
 * The page draws what is here without asking which adapter produced it.
 */

import { isOneOf } from "./oneOf.js";
import { randomHex } from "./randomHex.js";
import type { SessionId } from "./ids.js";
import type { Brand } from "./brand.js";
import type { JsonValue } from "./jsonValue.js";
import type { Usage } from "./usage.js";
import type { FormField } from "./elicitationForm.js";
import type { GoalControls, AgentGoal } from "./goal.js";
import type { AsideControls, Aside, AsideOutcome } from "./aside.js";
import type { ShownLoop } from "./agentLoop.js";
import { MESSAGE_PICTURES } from "./pictures.js";

export type EntryId = Brand<string, "EntryId">;
export type RequestId = Brand<string, "RequestId">;

export function entryId(raw: string): EntryId {
  return raw as EntryId;
}

export function requestId(raw: string): RequestId {
  return raw as RequestId;
}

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

/** An image a CLI gave by its own bytes. */
export const imageOfBytes = (mediaType: string, base64: string): ImageRef => ({
  mediaType,
  source: { kind: "data", base64 },
  label: "image",
});

/** An image a CLI named by where it is: called that. */
export const imageAtUrl = (url: string): ImageRef => ({
  mediaType: "image/*",
  source: { kind: "url", url },
  label: url,
});

/** An image a CLI named by its file on the Agent's machine: called that. */
export const imageAtPath = (path: string): ImageRef => ({
  mediaType: "image/*",
  source: { kind: "file", path },
  label: path,
});

/**
 * An image on its way to an Agent: its own bytes, never a place they are at.
 * The page's machine is not the Agent's, so nothing else would reach it.
 */
export interface SentImage extends ImageRef {
  readonly source: Extract<ImageSource, { kind: "data" }>;
}

export const isSentImage = (image: ImageRef): image is SentImage =>
  image.source.kind === "data";

/**
 * Images a page says the person attached, checked: each its own bytes, of a
 * kind a model takes. Anything else is refused, with what was wrong. The one
 * check: past it an image is a `SentImage`, which every CLI is written as.
 */
export function attachedImages(value: unknown): readonly SentImage[] {
  if (!Array.isArray(value)) throw new Error("attached images are not a list");
  return value.map((each: unknown, index) => {
    const image = each as Partial<ImageRef> | null;
    const source = image?.source as
      | { readonly kind?: unknown; readonly base64?: unknown }
      | undefined;
    if (
      typeof image?.mediaType !== "string" ||
      !MESSAGE_PICTURES.some((kind) => kind.mediaType === image.mediaType) ||
      typeof image.label !== "string" ||
      source?.kind !== "data" ||
      typeof source.base64 !== "string" ||
      source.base64 === ""
    ) {
      throw new Error(
        `attached image ${index} is not the own bytes of an image a CLI takes (${MESSAGE_PICTURES.map(({ name }) => name).join(", ")})`,
      );
    }
    return {
      mediaType: image.mediaType,
      source: { kind: "data", base64: source.base64 },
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

/** Whether `entry` is a message to the Agent: words, or a command line. */
export const isMessage = (
  entry: TranscriptEntry,
): entry is UserEntry | CommandEntry =>
  entry.kind === "user" || entry.kind === "command";

/**
 * Who had DevHub queue a message for an Agent (`main/agent/conversation/heldRecord.ts`):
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
 * that the pane says whose words they are (`UserView.tsx`); and DevHub's
 * goal keeper sending an Agent back to work (`goal`, `goalKeeper.ts`).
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
  "goal",
  "loop",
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
  return isOneOf(SENT_ORIGINS, value);
}

/**
 * Whom a line of DevHub's says it was written for. A journal outlives the
 * names: words for one there is no more are the person's, as nothing else is
 * known of them.
 */
export function sentOrigin(word: unknown): SentOrigin {
  return isSentOrigin(word) ? word : "person";
}

export type UserOrigin = SentOrigin | "other";

/**
 * Whose a user message is. `sent`: whom DevHub wrote it for, where the message
 * says so. Any other is the person's where it is of a session's past read back
 * (`past`), typed at the CLI's own terminal, and nobody's else: DevHub alone
 * writes to a CLI it follows.
 */
export function userOrigin(
  sent: SentOrigin | undefined,
  past: boolean,
): UserOrigin {
  return sent ?? (past ? "person" : "other");
}

/** Which entry of the transcript it is, and the call it is under: a subagent's, whose own context can be compacted too (Codex). */
interface EntryPlace {
  readonly id: EntryId;
  readonly parent: EntryId | null;
}

export interface UserEntry extends EntryPlace {
  readonly kind: "user";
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
export interface AnswerEntry extends EntryPlace {
  readonly kind: "answer";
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

/** An answer as it reads, drawn and copied alike. */
export interface AnswerSaid {
  /** What was chosen, then what was `written` instead or beside. */
  readonly given: readonly {
    readonly text: string;
    readonly written: boolean;
  }[];
  /** Said in place of what was given, where there is none to say. */
  readonly none: string | undefined;
  readonly note: string | undefined;
}

export function answerSaid(answer: QuestionAnswer): AnswerSaid {
  if (answer.secret)
    return { given: [], none: "回答は非表示", note: undefined };
  const given = [
    ...answer.chosen.map((text) => ({ text, written: false })),
    ...(answer.written === undefined
      ? []
      : [{ text: answer.written, written: true }]),
  ];
  return {
    given,
    none: given.length === 0 ? "回答なし" : undefined,
    note: answer.notes === undefined ? undefined : `メモ: ${answer.notes}`,
  };
}

/** An answer on a line: the question, and what was given, or that nothing is to say. */
export function answerLine(answer: QuestionAnswer): string {
  const { given, none } = answerSaid(answer);
  return `${answer.question} → ${none ?? given.map((one) => one.text).join(" / ")}`;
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

export interface AssistantEntry extends EntryPlace {
  readonly kind: "assistant";
  readonly blocks: readonly AssistantBlock[];
  /** Deltas land only while this is true. */
  readonly streaming: boolean;
}

/**
 * What the Agent said in `entry`, word for word, its thinking and its plans
 * left out; "" when it said nothing.
 */
export function saidIn(entry: AssistantEntry): string {
  return entry.blocks
    .flatMap((block) => (block.kind === "text" ? [block.markdown] : []))
    .filter((each) => each.trim() !== "")
    .join("\n");
}

/** The Agent's own words in `entry`, trimmed; undefined for a subagent's, an entry without any and one of another kind. */
export function ownWords(entry: TranscriptEntry): string | undefined {
  if (entry.kind !== "assistant" || entry.parent !== null) return undefined;
  return saidIn(entry).trim() || undefined;
}

/** Whether `entry` is a message the Agent itself was told, not one a subagent was. */
export function isTold(entry: TranscriptEntry): entry is UserEntry {
  return entry.kind === "user" && entry.parent === null;
}

/** What the person said to the Agent itself in `entry`; undefined for anything DevHub, a template or another Agent said, or a subagent was told. */
export function personText(entry: TranscriptEntry): string | undefined {
  return isTold(entry) && entry.origin === "person" ? entry.text : undefined;
}

/** Whether `entry` is the conversation's own, not a subagent's. */
export function isOwnEntry(entry: TranscriptEntry): boolean {
  return !("parent" in entry) || entry.parent === null;
}

export const TOOL_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "denied",
  "interrupted",
] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];

/** The one thing a tool's call acts on, exactly, as its adapter reads it from the call's input. */
export interface CallTarget {
  readonly text: string;
  /**
   * `path`: a file or folder, said from the Agent's folder. `document`:
   * Markdown written for the person (a plan put before them), drawn as that.
   */
  readonly as: "text" | "command" | "path" | "document";
  /** The call asks for its command to run in the background. */
  readonly background?: true;
}

/** Whether `entry` is a call still running. */
export function isRunning(entry: TranscriptEntry): entry is ToolEntry {
  return entry.kind === "tool" && entry.status === "running";
}

/** A tool call that started a subagent, whose entries are drawn under it. */
export function isSpawn(
  entry: TranscriptEntry | undefined,
): entry is ToolEntry & { readonly spawns: object } {
  return entry?.kind === "tool" && entry.spawns !== undefined;
}

/** Whether `entry`'s work goes on beside the turn: the turn does not wait for it. */
export function ranInBackground(
  entry: Pick<ToolEntry, "background" | "target">,
): boolean {
  return entry.background !== undefined || entry.target?.background === true;
}

/** What a call is called: the tool's word (`Edit`), if one stands before it, and what the call is of (`src/x.ts`). */
export interface CallTitle {
  readonly verb?: string | undefined;
  readonly target: string;
}

/** A call's title in one line: `Bash: npm test`, `Edit: src/x.ts`. */
export const callTitleText = ({ verb, target }: CallTitle): string =>
  verb === undefined ? target : `${verb}: ${target}`;

export interface ToolEntry extends EntryPlace {
  readonly kind: "tool";
  readonly tool: string;
  readonly title: CallTitle;
  /** As the CLI has it, to be shown whole; what DevHub reads of it is `target` and the fields below. */
  readonly input: JsonValue;
  readonly target?: CallTarget | undefined;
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
   * Why the call was refused: by the CLI's own permission check (a rule,
   * auto mode's classifier), who refused it and why; by the person, the
   * words they gave with it, when they gave any.
   */
  readonly denial: Denial | undefined;
  /**
   * Set on a call that runs a workflow (Claude's Workflow tool): its phases
   * and agents as the CLI last reported them, live and after a resume.
   */
  readonly workflow?: WorkflowRun | undefined;
}

/** A call's entry: what every call has, and what more there is to say of this one. */
export function toolEntry(
  call: Pick<
    ToolEntry,
    "id" | "parent" | "tool" | "title" | "input" | "status"
  > &
    Partial<Omit<ToolEntry, "kind">>,
): ToolEntry {
  return {
    kind: "tool",
    output: undefined,
    spawns: undefined,
    background: undefined,
    outsideSandbox: false,
    plan: undefined,
    change: undefined,
    asked: undefined,
    denial: undefined,
    ...call,
  };
}

/** A multi-agent workflow a call started, as its CLI reports it. */
export interface WorkflowRun {
  /** The script's own name (`meta.name`). */
  readonly name: string | undefined;
  /** What it is for, in its own words. */
  readonly description: string | undefined;
  readonly state: StartedWorkState;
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

/** In the order a phase's counts are said. */
export const WORKFLOW_AGENT_STATES = [
  "running",
  "queued",
  "done",
  "failed",
  "skipped",
  "unknown",
] as const;

export interface WorkflowAgent {
  readonly index: number;
  readonly label: string;
  readonly phase: number | undefined;
  /**
   * `queued`: waiting for a slot; `skipped`: the script passed it over;
   * `unknown`: it was queued or running when the CLI that ran it ended.
   */
  readonly state: (typeof WORKFLOW_AGENT_STATES)[number];
  /** Claude's own id of it (a subagent's), never one of DevHub's Agents'. */
  readonly subagentId: string | undefined;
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

/**
 * How a workflow's agent stands, in a word: not a `WorkState`, since a script
 * queues its agents and passes them over.
 */
export const WORKFLOW_AGENT_WORDS: Readonly<
  Record<WorkflowAgent["state"], string>
> = {
  queued: "待機中",
  running: "実行中",
  done: "完了",
  failed: "失敗",
  skipped: "スキップ",
  unknown: "不明",
};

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

/** How a call's work is going, in a word. */
export const WORK_STATE_WORDS: Readonly<Record<WorkState, string>> = {
  running: "処理中",
  succeeded: "完了",
  failed: "失敗",
  denied: "拒否",
  interrupted: "中断",
  idle: "待機",
  unknown: "不明",
};

/**
 * How work a call started goes, apart from the call: a subagent, a workflow,
 * a command in the background. `interrupted`: it was stopped, by the person,
 * its Agent or its CLI, which is no failure of its own. `idle`: alive and
 * waiting to be told something (a Claude teammate between tasks). `unknown`:
 * nothing says how it stands, which is what one whose CLI has ended is unless
 * its end was recorded. An adapter reads its CLI's word for it once, into
 * this.
 */
export type StartedWorkState = Exclude<WorkState, "denied">;

/** Whether such work is over: it will not run again. Idle work may. */
export const WORK_ENDED: Readonly<Record<StartedWorkState, boolean>> = {
  running: false,
  idle: false,
  succeeded: true,
  failed: true,
  interrupted: true,
  unknown: true,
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
  return started;
}

export interface BackgroundTask {
  readonly state: StartedWorkState;
  /** The CLI's one line about how it ended, once it has. */
  readonly summary: string | undefined;
}

/**
 * What kind of task works in the background. An adapter reads its CLI's kinds
 * into these, and the person is told in a word for each (`TASK_KINDS`,
 * `BackgroundTasks.tsx`). `cloud`: an Agent of the vendor's, on its machines.
 * `other`: a kind DevHub has no word for.
 */
export type RunningTaskKind =
  | "shell"
  | "subagent"
  | "teammate"
  | "workflow"
  | "cloud"
  | "other";

/**
 * Something the Agent set going that runs on its own, apart from its turn: a
 * command run in the background, a subagent started in the background, a
 * teammate at work, a watcher. It stays in `Transcript.backgroundTasks` while
 * it works and leaves when it ends (or, for a subagent that can be told
 * something again, when it goes idle) — with no turn running, once the Agent
 * has been told of the end too: a CLI that starts a turn on the result has
 * more to do until then.
 *
 * How the work of a call goes is on its entry (`workState`) and not said
 * here. An adapter makes the list anew after each line. Where the CLI tells
 * of no list, a place in it is read off the entry (a Codex subagent, a Claude
 * teammate). Claude Code tells of its own list apart from each task's news,
 * and the two can disagree for a while: what it lists is here as it says it,
 * but for one whose entry is `idle`. No entry has the rest: a task no call
 * started, the CLI's name for it, whether it can be stopped, and an end the
 * Agent has not been told of.
 */
export interface RunningTask {
  /** The CLI's own name for the task; unique among those running. */
  readonly id: string;
  readonly kind: RunningTaskKind;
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
   * It is known to have ended, and the Agent not to have been told of it
   * yet: nothing of it runs any more. Absent: it works, as far as the CLI
   * says.
   */
  readonly ended?: true;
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

/** How grave what a notice of the conversation says is; a notice of DevHub's own has `NoticeLevel`. */
export type EntryLevel = "info" | "warning" | "error";

export interface NoticeEntry extends EntryPlace {
  readonly kind: "notice";
  readonly level: EntryLevel;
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
export interface CompactionEntry extends EntryPlace {
  readonly kind: "compaction";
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
  /** What stopped the turn, where it is more than its `outcome`: the adapter's to say. */
  readonly stopped: TurnStopped | undefined;
  /**
   * The messages DevHub wrote that this turn answered (`UserEntry.send`),
   * oldest first: those it took in. Empty for a turn the CLI started by
   * itself. A message is answered by one turn at most, and once answered is
   * never dropped (`Transcript.dropped`).
   */
  readonly answers: readonly string[];
}

/** Why a turn stopped, for one that something is done about by its cause. */
export type TurnStopped =
  /**
   * A usage or rate limit of the CLI's plan, never an API key's own. `resetsAt`: when it resets, in
   * epoch ms, where the CLI said so of this stop itself, with it or after the
   * turn ended (on the same entry then). Undefined: the CLI's windows say it
   * (`limitReset`).
   */
  | { readonly kind: "limit"; readonly resetsAt: number | undefined }
  /** The API account has no credit left. */
  | { readonly kind: "credit" }
  /** Its program was gone in the middle of it: nobody goes on with it by itself. */
  | { readonly kind: "cut" };

export type TurnOutcome = "completed" | "interrupted" | "failed";

export type AssistantBlock =
  | { readonly kind: "text"; readonly markdown: string }
  | { readonly kind: "thinking"; readonly text: string }
  | { readonly kind: "plan"; readonly steps: readonly PlanStep[] };

/** The blocks that are words, which stream. */
export type ProseKind = Exclude<AssistantBlock["kind"], "plan">;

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

/** What is said of output the CLI saved (`persisted`): its own sentence, and the file's path where the sentence does not name it. */
export function persistedNote({
  note,
  path,
}: Extract<ToolOutputPart, { kind: "persisted" }>): {
  readonly note: string;
  readonly path?: string;
} {
  return path === undefined || note.includes(path) ? { note } : { note, path };
}

export interface FileDiff {
  readonly path: string;
  readonly unifiedDiff: string;
}

export interface SubagentInfo {
  readonly label: string;
  readonly prompt: string;
  readonly model: string | undefined;
  readonly state: StartedWorkState;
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

/**
 * What an adapter can say of a permission besides what it acts on: the
 * person decides on the sentence, the exact act, and what else changes what
 * allowing it means.
 */
export interface RequestWords {
  /** What the act is for, a sentence: the Agent's own, or what the tool does. */
  readonly heading?: string;
  readonly notes?: readonly RequestNote[];
  /** Why it is asked rather than allowed. */
  readonly reason: string | undefined;
}

export interface RequestNote {
  readonly text: string;
  /** A file or folder said after `text`, from the Agent's folder where that is known. */
  readonly path?: string;
  /** It makes the act riskier than it looks. */
  readonly warning?: boolean;
}

/** What a server asks the person: its words, and a page to open or fields to fill. */
export interface ElicitationAsked {
  readonly server: string;
  readonly message: string;
  /** The page to visit, for a URL elicitation; its form then has no fields. */
  readonly url: string | undefined;
  readonly fields: readonly FormField[];
}

export type RequestSubject =
  | (Pick<ToolEntry, "tool" | "input"> & {
      /** What the call is called, as the person is asked about it. */
      readonly title: string;
      readonly kind: "tool";
      /** Absent: the adapter knows no more of the call than its input, which is shown whole. */
      readonly target?: CallTarget;
    } & RequestWords)
  | ({
      readonly kind: "command";
      readonly command: string;
      /** Undefined: the CLI does not say, and it is the Agent's own. */
      readonly cwd: string | undefined;
    } & RequestWords)
  | ({
      readonly kind: "file-change";
      readonly files: readonly FileDiff[];
    } & RequestWords)
  | { readonly kind: "question"; readonly questions: readonly Question[] }
  /**
   * An MCP server asking the person something through the Agent. It is
   * always answered by accepting its form — no fields at all for a plain
   * confirmation, or for a page to visit (`url`) — or by the adapter's other
   * choices: accepting and remembering it, when the CLI offers that, then
   * decline and cancel. Both CLIs' follow one rule
   * (`main/agent/conversation/elicitation.ts`).
   */
  | ({ readonly kind: "elicitation" } & ElicitationAsked);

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
  /** Whether choosing it opens a text field (a reason, a further instruction): at most one of a request's does. */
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
  /** Claude's session_id / Codex's threadId: what the CLI's own resume takes. */
  readonly sessionId: SessionId | undefined;
  readonly cwd: string | undefined;
  readonly model: AgentSetting;
  readonly effort: AgentSetting;
  readonly mode: AgentSetting;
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
   * (`model/goal.ts`); undefined for a CLI that has no goal and none DevHub
   * keeps. The adapter says, from what the CLI told it.
   */
  readonly goals: GoalControls | undefined;
  /**
   * How a side question (`model/aside.ts`) is answered from this session;
   * undefined for a CLI whose conversation cannot be forked, which answers
   * none. The adapter says, from what the CLI told it.
   */
  readonly aside: AsideControls | undefined;
}

/**
 * The model and the effort a session shows, from the list of its CLI's. A
 * model in use that the whole list does not name is a choice of its own,
 * first in the list; it has no efforts DevHub could offer, and the effort
 * says so, unless the adapter knows them another way (`efforts`).
 */
export function modelSettings(
  program: string,
  model: {
    /** The model in use, as the CLI names it. */
    readonly inUse: string | undefined;
    /** The choice it is; undefined: none of `choices`. */
    readonly choice: string | undefined;
    /** What the CLI lists; undefined until it has listed them. */
    readonly choices: AgentSetting["choices"] | undefined;
  },
  effort: Pick<AgentSetting, "current"> & {
    /** What the model in use takes; undefined: not known. */
    readonly choices: AgentSetting["choices"] | undefined;
  },
): Pick<SessionFacts, (typeof RUNS_ON)[number]> {
  const { inUse, choice, choices } = model;
  const own = choices !== undefined && choice === undefined ? inUse : undefined;
  return {
    model: {
      current: choice ?? inUse,
      choices: [
        ...(own === undefined ? [] : [{ id: own, label: own }]),
        ...(choices ?? []),
      ],
    },
    effort: {
      current: effort.current,
      choices: effort.choices ?? [],
      ...(own === undefined || effort.choices !== undefined
        ? {}
        : {
            unchangeable: `${program} のモデル一覧に ${own} がないため、その推論の強さはここでは分かりません`,
          }),
    },
  };
}

/** What a session runs on: the two of its settings a launch names. */
export const RUNS_ON = ["model", "effort"] as const;

/** The settings a session offers choices for, as `SessionFacts` names them, in the order they are drawn. */
export const SETTING_NAMES = [...RUNS_ON, "mode"] as const;

export type SettingName = (typeof SETTING_NAMES)[number];

/** What the running session is asked with: Stop, and each of its settings. */
export type SessionControl = "stop" | SettingName;

/** One thing asked of the running session that its CLI has not done yet (`Transcript.asked`). */
export interface SessionAsk {
  readonly control: SessionControl;
  /**
   * What the setting changes to, an id as its choices have it, once the turn
   * running has ended: the CLI takes it up only then, which can be minutes,
   * and the control says so. Absent when nothing is in its way.
   */
  readonly afterTurn?: string;
}

export interface AgentSetting {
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
export function agentSettingLabel(setting: AgentSetting): string | undefined {
  const { current } = setting;
  return current === undefined
    ? undefined
    : choiceLabel(setting.choices, current);
}

/** How the choice `id` of `choices` reads: its label, or `id` as it is. */
export const choiceLabel = (
  choices: AgentSetting["choices"],
  id: string,
): string => choices.find((choice) => choice.id === id)?.label ?? id;

/**
 * The model and the effort a session runs on, as its pickers say them
 * (`agentSettingLabel`). A CLI or a model with no effort has none; one that has
 * said neither yet has neither.
 */
export interface SessionRuns {
  readonly model?: string;
  readonly effort?: string;
}

export function sessionRuns(session: SessionFacts): SessionRuns | undefined {
  const model = agentSettingLabel(session.model);
  const effort = agentSettingLabel(session.effort);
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
   * The CLI's own, which acts only as the message's first word (`/compact`):
   * inside a sentence its name is a word like any other, where a skill's or a
   * custom command's tells the Agent to use it.
   */
  readonly firstOnly?: true;
  /**
   * `message`: sent as the text of a user message. `resume`: DevHub's picker
   * of the Workspace's earlier sessions, one of which this Agent then goes on
   * with (`/resume`). `restart`: DevHub's Restart session, which stops the
   * Agent's CLI and starts it again on the same session (`/restart`).
   * `mcp`: DevHub's MCP panel, the Agent's MCP servers and what can be done
   * about each (`/mcp`). `goal`: the Agent's goal (`/goal <objective>`,
   * `/goal clear`, …), read by `model/goal.ts` and asked for at once
   * as a goal request, never held as a message. `aside`: a question on the
   * side (`/btw <question>`, `model/aside.ts`). `loop`: the Agent's loop
   * (`/loop 10m <instruction>`, `model/agentLoop.ts`). Otherwise the header picker for that setting, which
   * DevHub opens instead of sending (`/model`).
   */
  readonly route:
    | "message"
    | "resume"
    | "restart"
    | "mcp"
    | "goal"
    | "aside"
    | "loop"
    | "model"
    | "effort"
    | "mode";
}

/** The word a command is typed as: `/compact`, `$skill`. */
export function commandWord(
  command: Pick<SlashCommand, "trigger" | "name">,
): string {
  return `${command.trigger}${command.name}`;
}

/** Whether a command's name may stand inside a message, and so is offered and marked there; DevHub's own are read only as its first word. */
export function mayStandInside(command: SlashCommand): boolean {
  return command.route === "message" && command.firstOnly !== true;
}

/** Whether a command of `route` takes words after its name: chosen, it is completed into the field. */
export function routeTakesWords(
  route: SlashCommand["route"],
): route is "message" | "goal" | "aside" | "loop" {
  return (
    route === "message" ||
    route === "goal" ||
    route === "aside" ||
    route === "loop"
  );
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

/** What the panel lists, and its button that reaches a server again: the words a refusal of either is told in, too. */
export const MCP_LIST = "MCP サーバーの一覧";
export const MCP_RECONNECT = "再接続";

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
   * Where it is configured, in the person's words (「自分の設定」,
   * 「このプロジェクト」, a plugin's name); undefined when the CLI does not say.
   */
  readonly source: string | undefined;
  /** The actions the adapter offers for it now, in the order they are drawn. */
  readonly actions: readonly McpAction[];
}

/** A plugin the CLI said did not load, and why. */
export interface PluginLoadError {
  readonly plugin: string;
  readonly message: string;
}

/** What the person asks of one MCP server. */
export interface McpServerRequest {
  readonly server: string;
  readonly action: Exclude<McpAction, "sign-in">;
}

/**
 * The Agent's MCP servers as its CLI last reported them, and DevHub's
 * requests about them. The adapter's, replaced whole (`mcp` events).
 */
export interface McpState {
  /** Undefined until the CLI has said which servers it has. */
  readonly servers: readonly McpServer[] | undefined;
  /** Plugins the CLI said did not load, and why. */
  readonly pluginErrors: readonly PluginLoadError[];
  /** The person's MCP requests the CLI has not answered yet. */
  readonly working: readonly McpServerRequest[];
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
        readonly reason: string;
      }
    | undefined;
  /** Why it failed, when it did. */
  readonly failure: string | undefined;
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

/** `failure` as a line says it: its code, and its own words. */
export function brokenWords({ code, detail }: ConversationFailure): string {
  return `${code}: ${detail}`;
}

export type ConversationState =
  /** Attaching to the host, handshaking, or replaying the journal. */
  | { readonly phase: "connecting" }
  /**
   * `rewinding`: the CLI is being brought to its session's state (a rewind, a
   * `/resume`, Restart Session, a wake from sleep), mostly by a start
   * again. What the person sends is held until the CLI has answered.
   */
  | {
      readonly phase: "ready";
      readonly turn: ConversationTurn;
    }
  /** Takes no more input. The Transcript up to here stays readable. */
  | { readonly phase: "broken"; readonly failure: ConversationFailure };

/** Whether a CLI that is there runs a turn, or is being brought to its session's state. */
export type ConversationTurn = "none" | "running" | "rewinding";

/** The turn of a CLI that is there; undefined while none is. */
export function turnOf(state: ConversationState): ConversationTurn | undefined {
  return state.phase === "ready" ? state.turn : undefined;
}

/** Whether the CLI has greeted and is not being started again: it takes a message now, a running turn too. */
export function isUp(state: ConversationState): boolean {
  const turn = turnOf(state);
  return turn === "none" || turn === "running";
}

export interface Transcript {
  /** Display order. Subagent entries are here too; `parent` makes the tree. */
  readonly entries: readonly TranscriptEntry[];
  /** Unanswered requests only. */
  readonly requests: readonly PendingRequest[];
  readonly session: SessionFacts;
  readonly state: ConversationState;
  readonly usage: Usage | undefined;
  /**
   * The messages DevHub has for the Agent and has not written to the CLI yet,
   * in the order they go: the person's first, then DevHub's own
   * (`PendingMessage.devhub`), each oldest first. Every one is here from the
   * moment it is sent, one on its way to an idle Agent
   * (`HeldState` `going`) and one that waits (a turn running, still
   * connecting) alike. The CLI has not seen them. What they keep from
   * happening meanwhile is `heldFirst`'s to say.
   */
  readonly pending: readonly PendingMessage[];
  /**
   * The Agent's program ended, and nobody has had a word for it since: what
   * waited was sent into something that may no longer be so. Nothing goes on
   * by itself, neither these nor what DevHub does there later (going on after
   * a usage limit, a move to another account): it goes with somebody's next
   * word to the Agent (a message, one sent now, a restart).
   */
  readonly unasked: boolean;
  /**
   * Why what is held may not be written though the Agent is idle: what its
   * CLI runs on may not be asked for more (`MayWrite`), with what the person
   * can do about it. As it was last asked; none is kept across a start.
   */
  readonly withheld: string | undefined;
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
   * same; and the fold, for a rewind or a switch of session (`left`): each
   * message whose entry went, or whose answer went with
   * the turn's end it took (`TranscriptFold`). Kept whole.
   */
  readonly dropped: readonly DroppedSend[];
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
   * The Agent's goal, or none (`model/goal.ts`), replaced whole: as its CLI
   * last reported it (the adapter's), or DevHub's own (`goalKeeper.ts`).
   */
  readonly goal: AgentGoal | undefined;
  /**
   * The side questions asked of this session and their answers, oldest
   * first (`model/aside.ts`). DevHub's own, like `pending`, but for the
   * answer of a CLI that is asked itself (`aside-answer`); gone with the
   * session they were asked of.
   */
  readonly asides: readonly Aside[];
  /** What DevHub sends the Agent again and again, or none (`model/agentLoop.ts`). DevHub's own. */
  readonly loop: ShownLoop | undefined;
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
   * What the person asked of the session that its CLI has not done yet, each
   * by the control it is asked with: the turn to stop, until it has ended; a
   * setting to change, until the CLI has answered. The adapter's. The
   * session's own values say what is so (`session`, `state`); this says what
   * is on its way, and the control asked with is Busy for it
   * (`docs/design-language.md`, "Response"). Empty once the CLI is gone.
   */
  readonly asked: readonly SessionAsk[];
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
 * limit nothing is written after (its reset is not known, the Agent's program
 * ended), and why; `told` is one gone on with when the Orchestrator has a
 * place for it, while the Agent is an open task's member; `failed` is a
 * write that did not happen, and why. Each is one quiet line at the end of
 * the conversation.
 */
export type LimitResume =
  | { readonly kind: "scheduled"; readonly at: number }
  | { readonly kind: "unscheduled"; readonly reason: string }
  | { readonly kind: "told" }
  | { readonly kind: "failed"; readonly failure: string };

/**
 * Why a message written to the CLI will never be answered:
 * - `cli_gone`: the CLI it was written to ended, or was replaced, first;
 * - `left`: the turns it was part of were taken back, or their session left;
 * - `refused`: the CLI refused the turn it was to start, or to join (Codex's
 *   `turn/start`, `turn/steer`). It did not arrive: one DevHub held is held
 *   again, and written as another send;
 * - `passed_over`: the CLI took a message written after it, and it not: the
 *   CLI reads its input in order, so it never will (DevHub's account broke).
 */
export const DROP_REASONS = [
  "cli_gone",
  "left",
  "refused",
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
  readonly images: readonly SentImage[];
  readonly origin: SentOrigin;
}

/** The words of a message, and whose they are, before it is sent. */
export type MessageWords = Omit<SendingMessage, "id">;

export type PendingId = Brand<string, "PendingId">;

export function pendingId(raw: string): PendingId {
  return raw as PendingId;
}

/**
 * The id of a message about to be sent. Whoever sends it makes it (the page,
 * for the person's), so that the message is the same one before DevHub has
 * answered and after, and one asked for twice is held once.
 */
export function newPendingId(): PendingId {
  return pendingId(`held:${randomHex()}`);
}

/**
 * A message for the Agent that DevHub has not written to the CLI yet: held
 * from the moment it is sent. It goes at once when nothing is in its way
 * (`going`), else when the turn running ends, or at once if the person says
 * so (which a running turn takes in as it goes). While it waits the person can
 * take it back, and change it where it is theirs.
 */
export interface PendingMessage {
  readonly id: PendingId;
  readonly text: string;
  /** The images attached to it, sent with its words. */
  readonly images: readonly SentImage[];
  readonly state: HeldState;
  /** It is DevHub's, not the person's: whose, and what of it is so of DevHub's alone. */
  readonly devhub?: DevhubWords;
}

/** Whose a held message is: the person's where it is none of DevHub's. */
export function originOf({
  devhub,
}: Pick<PendingMessage, "devhub">): DevhubWords["origin"] | "person" {
  return devhub?.origin ?? "person";
}

/** What a held message waits for, while nobody is at it. */
export type WaitingState =
  /** Its turn. */
  | { readonly kind: "waiting" }
  /** DevHub's: the person's word on its wording. Nothing waits behind it. */
  | { readonly kind: "review" }
  /** DevHub's, whose write was refused, so it did not arrive: it is tried again by itself. */
  | { readonly kind: "again"; readonly failure: string }
  /** The person's decision: it did not go, or may have, and why. */
  | { readonly kind: "stands"; readonly failure: string };

/**
 * Who has a held message open to change it: the window's document, or the
 * phone of a sign-in (`WebSession.id`), whose pages come and go with its line.
 */
export type HeldEditor = "window" | `phone:${string}`;

export type HeldState =
  | WaitingState
  /**
   * The person has it open to change it: it is not written until they save
   * the change or give it up (`from` again), or `by`, who has it open, goes
   * away: another's going ends nothing of it. A message behind it waits too, so the order they were sent in
   * holds.
   */
  | {
      readonly kind: "open";
      readonly by: HeldEditor;
      readonly from: WaitingState;
    }
  /**
   * It is on its way: DevHub is writing it (`writing`: its write has begun,
   * and may have arrived), or is about to with nothing in its way (it may
   * first wake a sleeping CLI for it). It is drawn where it will land, as a
   * message being sent, not among those that wait. `from`: what it is again
   * if it does not go after all.
   */
  | {
      readonly kind: "going";
      readonly writing: boolean;
      readonly from: WaitingState;
    };

export const WAITING: WaitingState = { kind: "waiting" };

/** What is so of a held message of DevHub's (`PendingMessage.devhub`). */
export interface DevhubWords {
  /** Who had it said, as the conversation labels it once it is written. */
  readonly origin: InjectedOrigin;
  /**
   * Whoever had it said keeps it too, and says it again after a restart of
   * DevHub: kept on disk here as well, it would be said twice.
   */
  readonly owned?: true;
}

/** What `message` waits for once nobody is at it: not on its way, nor open. */
export function waitsFor({ state }: PendingMessage): WaitingState {
  return state.kind === "open" || state.kind === "going" ? state.from : state;
}

/** Why `message` did not go, if it was tried. */
export function heldFailure(message: PendingMessage): string | undefined {
  const waits = waitsFor(message);
  return "failure" in waits ? waits.failure : undefined;
}

export function isGoing({ state }: PendingMessage): boolean {
  return state.kind === "going";
}

/** Whether `message` waits for the person to decide about it: it did not go, or may have, and is not tried again by itself. */
export function standsHeld(message: PendingMessage): boolean {
  return waitsFor(message).kind === "stands";
}

/**
 * What keeps `message` from being written until the person has done with it:
 * they have it open, or have not agreed to its wording. Undefined: it may be
 * written, now or when its turn comes.
 */
export function heldBack({
  state,
}: PendingMessage): "open" | "review" | undefined {
  return state.kind === "open" || state.kind === "review"
    ? state.kind
    : undefined;
}

/**
 * Whether the wording of `message`, DevHub's, waits to be agreed to: until it
 * is, it is no word for the Agent, nothing waits behind it, and it is not kept
 * across a restart of DevHub.
 */
export function underReview({ state }: PendingMessage): boolean {
  return state.kind === "review";
}

/** The first of `pending` that is a word for the Agent: none under review. */
export function firstAgreed(
  pending: readonly PendingMessage[],
): PendingMessage | undefined {
  return pending.find((each) => !underReview(each));
}

/** Whether the person can have `message` written now, not waiting for the Agent's turn to end. */
export function goesNow(
  message: PendingMessage,
  conversation: ConversationState,
): boolean {
  return isUp(conversation) && heldBack(message) === undefined;
}

/**
 * Whether what is held comes before anything else the conversation could do:
 * a message of the person's, whatever it waits for, and one of DevHub's that
 * is on its way or stands. The Agent is not idle then: it is not put to
 * sleep, taken back to an earlier message, sent a loop's words or gone on
 * with after a limit. DevHub's that only wait for a prompt do not, as nobody
 * looks to the Agent for them.
 */
export function heldFirst(pending: readonly PendingMessage[]): boolean {
  return pending.some(
    (each) => each.devhub === undefined || isGoing(each) || standsHeld(each),
  );
}

/** A message the person took back, and before which it stood: what putting it back needs. */
export interface RemovedPending {
  readonly message: PendingMessage;
  readonly before: PendingId | undefined;
}

/** A message of the person's as it is sent, named by whoever sends it (`newPendingId`). */
export type SentMessage = Pick<PendingMessage, "id" | "text" | "images">;

/**
 * DevHub has the message, on disk: the transcript shows it held at
 * `revision`, or has shown it by then. Undefined when the engine that was
 * asked ended (`agentEngine/client.ts`): it is in what the next one shows.
 */
export interface HeldReceipt {
  readonly revision: number | undefined;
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
  /** Whether what is held waits for somebody's next word (`Transcript.unasked`). */
  | { readonly type: "unasked"; readonly unasked: boolean }
  /** Why what is held may not be written now (`Transcript.withheld`). DevHub's own. */
  | { readonly type: "withheld"; readonly withheld: string | undefined }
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
      /**
       * The CLI answered the write itself with a refusal, so they did not
       * arrive: why, as a held message says it (`heldFailure`).
       */
      readonly refused?: string;
    }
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
  /** Replaces the Agent's goal whole (`Transcript.goal`). The adapter's, or DevHub's keeper's. */
  | { readonly type: "goal"; readonly goal: AgentGoal | undefined }
  /** Replaces the side questions whole (`Transcript.asides`). DevHub's own. */
  | { readonly type: "asides"; readonly asides: readonly Aside[] }
  /** Replaces the Agent's loop whole (`Transcript.loop`). DevHub's own. */
  | { readonly type: "loop"; readonly loop: ShownLoop | undefined }
  /**
   * What became of the side question a CLI was asked (`AsideControls` "request").
   * The adapter's; a question that is there no more has no use for it.
   */
  | {
      readonly type: "aside-answer";
      readonly id: string;
      readonly outcome: AsideOutcome;
    }
  /** Replaces the MCP sign-in whole. DevHub's own, not an adapter's. */
  | { readonly type: "mcp-sign-in"; readonly signIn: McpSignIn | undefined }
  /** Whether DevHub is still reading the past (`Transcript.restoring`). DevHub's own. */
  | { readonly type: "restoring"; readonly restoring: boolean }
  /** Replaces what DevHub will do about a usage limit whole. DevHub's own. */
  | { readonly type: "limit-resume"; readonly resume: LimitResume | undefined }
  /** Whether the CLI is compacting the conversation now. The adapter's. */
  | { readonly type: "compacting"; readonly compacting: boolean }
  /** Replaces what the CLI was asked and has not done whole (`Transcript.asked`). The adapter's. */
  | { readonly type: "asked"; readonly asked: readonly SessionAsk[] }
  /**
   * The CLI took back the turns from a message of the person's on: that
   * message and every entry after it are no longer part of the conversation.
   */
  | { readonly type: "rewound"; readonly from: EntryId }
  /**
   * These entries are taken back: a refused partial answer the CLI answered
   * again on another model, which a notice keeps folded (`folded`), or a
   * notice of DevHub's that turned out not to be so. They, and any entry under
   * them, are no longer part of the conversation.
   */
  | { readonly type: "retracted"; readonly entries: readonly EntryId[] }
  /**
   * The Agent went on with another session of its CLI (`/resume`): every
   * entry, and the usage, belonged to the one it left. What the other session
   * holds follows as entries.
   */
  | { readonly type: "session-switched"; readonly session: SessionId }
  /**
   * The CLI is gone, stopped to sleep, ended, or started again on the same
   * session (Restart session): the entries stay, and nothing it had going
   * goes on. Each request it asked closes, each call still running was
   * interrupted, each message still streaming ends where it got to, each
   * subagent or background task it started ends nobody knows how, and a
   * message written to it and not yet taken never reached it.
   */
  | { readonly type: "restarted" };

const NO_SETTING: AgentSetting = { current: undefined, choices: [] };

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
  aside: undefined,
};

/** One list, so that a transcript with nothing asked is drawn as the one before it. */
export const NOTHING_ASKED: readonly SessionAsk[] = [];

/** The Transcript before the first event: nothing said, still connecting. */
export const EMPTY_TRANSCRIPT: Transcript = {
  entries: [],
  requests: [],
  session: EMPTY_SESSION,
  state: { phase: "connecting" },
  usage: undefined,
  pending: [],
  unasked: false,
  withheld: undefined,
  sending: [],
  dropped: [],
  turnOpen: false,
  backgroundTasks: [],
  foregroundTasks: [],
  mcp: NO_MCP,
  mcpSignIn: undefined,
  goal: undefined,
  asides: [],
  loop: undefined,
  limitResume: undefined,
  compacting: false,
  asked: NOTHING_ASKED,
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

export function entryParent(entry: TranscriptEntry): EntryId | null {
  return entry.kind === "turn-end" ? null : entry.parent;
}

/** The ids `gone` and those of every entry under one of them (`entries`, in transcript order): an entry goes with its parent. */
export function withThoseUnder(
  gone: Iterable<EntryId>,
  entries: readonly TranscriptEntry[],
): ReadonlySet<EntryId> {
  const all = new Set(gone);
  for (const entry of entries) {
    const parent = entryParent(entry);
    if (parent !== null && all.has(parent)) all.add(entry.id);
  }
  return all;
}

/**
 * How a rewind ended: the conversation was taken back to before the message,
 * or the CLI would not take it back — the conversation has a notice saying
 * why, and nothing was dropped.
 */
export type RewindOutcome = "rewound" | "refused";
