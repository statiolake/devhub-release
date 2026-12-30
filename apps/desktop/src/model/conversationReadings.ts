/**
 * What a conversation says of its Agent: pure derivations the reconcile round
 * and the page both take from a `Transcript`, so neither works them out a
 * second time.
 */

import { headOf } from "./cutText.js";
import { fencedCode } from "./markdownCode.js";
import { sameList } from "./sameList.js";
import type { AgentLimitStop, AgentStop } from "./agentReading.js";
import type { ModelContext } from "./modelContext.js";
import { toolCallLine } from "./toolCallWords.js";
import { denialWithWords } from "./requestChoices.js";
import { usageLimitSaid } from "./providerWords.js";
import { type UsageWindow, usedUpReset } from "./usage.js";
import type { AgentStatus } from "./agentStatus.js";
import { clearOf, standingOf, mayStop } from "./conversationStanding.js";
import {
  type AssistantEntry,
  type Transcript,
  type RunningTask,
  type EntryId,
  type TurnEndEntry,
  type TranscriptEntry,
  turnOf,
  entryParent,
  type UserOrigin,
  type RequestChoice,
  type Question,
  type PendingRequest,
  type RequestAnswer,
  type RequestSubject,
  type PlanStep,
  type PendingMessage,
  isGoing,
  isTold,
  originOf,
  type RequestId,
  isRunning,
  isOwnEntry,
} from "./conversation.js";
import { countedWords } from "./amounts.js";

export function sameRunningTasks(
  one: readonly RunningTask[],
  other: readonly RunningTask[],
): boolean {
  return sameList(
    one,
    other,
    (task, was) =>
      task.id === was.id &&
      task.kind === was.kind &&
      task.title === was.title &&
      task.call === was.call &&
      task.startedAt === was.startedAt &&
      task.ended === was.ended &&
      sameStoppable(task.stoppable, was.stoppable),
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
  return transcript.entries.filter((entry) => entryParent(entry) === parent);
}

/**
 * The usage limit the conversation stands stopped at, if it does: a limit
 * stopped its last turn, and nothing has happened since. Anything that moves
 * the conversation on ends it, which is the one rule that ends a `LimitResume`.
 */
export function limitStop(
  transcript: Transcript,
): Omit<AgentLimitStop, "over"> | undefined {
  if (!clearOf("written", standingOf(transcript))) return undefined;
  const { entries } = transcript;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (!isOwnEntry(entry)) continue;
    if (entry.kind !== "turn-end") return undefined;
    if (entry.stopped?.kind !== "limit") return undefined;
    return {
      entry: entry.id,
      resetsAt: entry.stopped.resetsAt,
      ...(entry.detail === undefined ? {} : { detail: entry.detail }),
    };
  }
  return undefined;
}

/**
 * The words DevHub writes, for the person, into a conversation a failure
 * stopped (`turnStop`), once its CLI is started again.
 */
export function resumeAfterStopMessage(kind: TurnStop["kind"]): string {
  return kind === "sign_in"
    ? "サインインが切れて止まっていました。サインインし直したので、止まったところから作業を続けてください。"
    : "失敗して止まっていました。起動し直したので、止まったところから作業を続けてください。";
}

/**
 * A turn a failure stopped, that a CLI started again can go on with. `sign_in`:
 * `signInStop`. `failed`: the last turn failed for any other reason and nothing
 * has happened since. Not at a usage limit, whose resume is its own
 * (`limitStop`), and not a CLI that refused to start or that DevHub could not
 * read, which stopped no turn.
 */
export interface TurnStop {
  readonly kind: Exclude<AgentStop["kind"], "devhub">;
  readonly detail: string;
}

export function turnStop(transcript: Transcript): TurnStop | undefined {
  const signedOut = signInStop(transcript);
  if (signedOut !== undefined) return { kind: "sign_in", ...signedOut };
  if (!clearOf("held", standingOf(transcript))) return undefined;
  const end = lastEnd(transcript);
  return end?.outcome === "failed" && limitStop(transcript) === undefined
    ? { kind: "failed", detail: end.detail ?? "" }
    : undefined;
}

/**
 * Whether the conversation stands stopped because its provider says the agent
 * is not signed in, whichever adapter read it, until a CLI started again on the
 * session lifts it.
 */
export function signInStop(
  transcript: Pick<Transcript, "state">,
): Pick<TurnStop, "detail"> | undefined {
  const { state } = transcript;
  return state.kind === "broken" && state.failure.code === "not_signed_in"
    ? { detail: state.failure.detail }
    : undefined;
}

/**
 * When the usage limit a conversation stands stopped at (`limitStop`)
 * lifts, as its CLI reports it: what it said of the stop itself, else the
 * reset of a window it reports used up and not reset by `now`
 * (`usedUpReset`). `known` is what was read of the same stop before: which
 * window stopped it can be read only until that window has reset, so the
 * first answer stays, but for the CLI's own word come later.
 */
export function limitReset(
  stop: Pick<AgentLimitStop, "resetsAt">,
  windows: readonly UsageWindow[] | undefined,
  now: number | undefined,
  known?: number,
): number | undefined {
  return stop.resetsAt ?? known ?? usedUpReset(windows, now);
}

/**
 * `limitReset`, else what the failure's words say (`usageLimitSaid`), read
 * against `now`, when the stop was first seen; with none known they say
 * nothing. Undefined: nothing says.
 */
export function limitResetAt(
  stop: Pick<AgentLimitStop, "resetsAt" | "detail">,
  windows: readonly UsageWindow[] | undefined,
  now: number | undefined,
): number | undefined {
  const read = limitReset(stop, windows, now);
  if (read !== undefined) return read;
  const reset = usageLimitSaid(stop.detail)?.reset;
  if (reset === undefined || now === undefined) return undefined;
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

/** How long after its reset a limit is taken as over: the CLI's clock and ours differ. */
export const RESET_MARGIN_MS = 30_000;

export function limitOverAt(resetsAt: number): number {
  return resetsAt + RESET_MARGIN_MS;
}

/**
 * Whether a usage limit is over at `now`: from then DevHub writes and starts
 * under it again. One with no reset known is not over by itself. (A window's
 * reading is out of date at the reset itself, with no margin: that decides
 * what is shown, not what is written; `model/usage.ts`.)
 */
export function limitOver(resetsAt: number | undefined, now: number): boolean {
  return resetsAt !== undefined && now >= limitOverAt(resetsAt);
}

export const endedFailed = (transcript: Transcript): boolean =>
  lastEnd(transcript)?.outcome === "failed";

export const waitsForGoodTurn = (
  message: Pick<PendingMessage, "devhub">,
  failed: boolean,
): boolean => message.devhub !== undefined && failed;

export function lastEnd(transcript: Transcript): TurnEndEntry | undefined {
  const { entries } = transcript;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "turn-end") return entry;
  }
  return undefined;
}

export function standingEnd(transcript: Transcript): TurnEndEntry | undefined {
  return turnRuns(transcript) ? undefined : lastEnd(transcript);
}

export function turnRuns({ turnOpen, state }: Transcript): boolean {
  return turnOpen || turnOf(state) === "running";
}

/**
 * Whether there is anything a Stop would stop, also behind what the
 * conversation shows: a turn its CLI has open, a message it has not taken. With
 * none, nothing is said to the CLI.
 */
export function canStop(transcript: Transcript): boolean {
  return (
    mayStop(standingOf(transcript)) ||
    turnRuns(transcript) ||
    transcript.sending.length > 0
  );
}

export function stoppedAt(transcript: Transcript) {
  const limit = limitStop(transcript);
  if (limit !== undefined) return { kind: "limit" as const, ...limit };
  const end = standingEnd(transcript);
  switch (end?.stopped?.kind) {
    case "credit":
      return { kind: "credit" as const, entry: end.id };
    case "cut":
      return { kind: "cut" as const };
    default:
      return undefined;
  }
}

/** The turn end that offers 「続ける」. One the person stopped was meant to end. */
export function goesOnFrom(transcript: Transcript): EntryId | undefined {
  if (
    transcript.state.kind === "broken" ||
    transcript.sending.length > 0 ||
    transcript.pending.some(isGoing)
  )
    return undefined;
  const end = standingEnd(transcript);
  return end?.outcome === "failed" || end?.stopped?.kind === "cut"
    ? end.id
    : undefined;
}

/**
 * A permission prompt the Agent's CLI waits on, as the orchestrator's board
 * shows it (`docs/orchestrator.md`, "The kinds").
 */
export interface PermissionAsk {
  readonly request: RequestId;
  readonly what: string;
  readonly choices: readonly RequestChoice[];
}

/** The most an asked command, input or diff takes on the board. */
const ASK_LIMIT = 4000;

function cut(text: string): string {
  return text.length <= ASK_LIMIT
    ? text
    : `${headOf(text, ASK_LIMIT)}\n… (${String(text.length - ASK_LIMIT)} 文字省略)`;
}

export function fenced(text: string, lang = ""): string {
  return fencedCode(cut(text), lang);
}

/**
 * A question the Agent asks through its CLI's question tool (Claude's
 * AskUserQuestion, Codex's requestUserInput).
 */
export interface QuestionAsk {
  readonly request: RequestId;
  readonly questions: readonly Question[];
}

/** The heading of a question its CLI gave none. */
export const A_QUESTION = "質問";

export function questionHeading(
  question: Pick<Question, "header"> | undefined,
): string {
  return question?.header || A_QUESTION;
}

export function askHeading(ask: Pick<QuestionAsk, "questions">): string {
  return questionHeading(ask.questions[0]);
}

export function questionAsk(
  transcript: Pick<Transcript, "requests">,
): QuestionAsk | undefined {
  for (const one of transcript.requests)
    if (one.subject.kind === "question")
      return { request: one.id, questions: one.subject.questions };
  return undefined;
}

/**
 * The answer that declines question request `request` with `words`, for the
 * Agent to read: its CLI's own decline where it offers one that carries words
 * (Claude's AskUserQuestion: a deny); else, where the protocol has none
 * (Codex's requestUserInput takes only answers), `words` as the answer to each
 * question.
 */
export function declineQuestions(
  request: PendingRequest,
  words: string,
): RequestAnswer | undefined {
  if (request.subject.kind !== "question") return undefined;
  const decline = denialWithWords(request.choices);
  if (decline !== undefined)
    return { kind: "choice", choiceId: decline.id, text: words };
  return {
    kind: "answers",
    values: Object.fromEntries(
      request.subject.questions.map((one) => [one.id, words]),
    ),
  };
}

function actLines(
  subject: Exclude<
    RequestSubject,
    { readonly kind: "question" | "elicitation" }
  >,
): readonly string[] {
  const { heading } = subject;
  switch (subject.kind) {
    case "tool": {
      const { target } = subject;
      if (target === undefined)
        return [
          `ツール: \`${subject.tool}\` — ${subject.title}`,
          fenced(JSON.stringify(subject.input, null, 2), "json"),
        ];
      return [
        heading ?? subject.title,
        target.as === "document" ? target.text : fenced(target.text),
      ];
    }
    case "command":
      return [
        heading ??
          (subject.cwd === undefined
            ? "コマンド:"
            : `コマンド (\`${subject.cwd}\` で):`),
        fenced(subject.command, "sh"),
      ];
    case "file-change": {
      const paths = subject.files.map((one) => `\`${one.path}\``).join(", ");
      return [
        ...(heading === undefined
          ? [`ファイルの変更: ${paths}`]
          : [heading, paths]),
        fenced(subject.files.map((one) => one.unifiedDiff).join("\n"), "diff"),
      ];
    }
  }
}

const PERMISSIONS = {
  tool: true,
  command: true,
  "file-change": true,
  question: false,
  elicitation: false,
} as const satisfies Readonly<Record<RequestSubject["kind"], boolean>>;

type PermissionKind = {
  [Kind in RequestSubject["kind"]]: (typeof PERMISSIONS)[Kind] extends true
    ? Kind
    : never;
}[RequestSubject["kind"]];

export function isPermission<
  Asked extends { readonly kind: RequestSubject["kind"] },
>(asked: Asked): asked is Asked & { readonly kind: PermissionKind } {
  return PERMISSIONS[asked.kind];
}

export function permissionAsk(
  transcript: Pick<Transcript, "requests">,
): PermissionAsk | undefined {
  const request = transcript.requests.find((one) => isPermission(one.subject));
  if (request === undefined) return undefined;
  const { subject } = request;
  if (!isPermission(subject)) return undefined;
  const lines = [
    ...actLines(subject),
    ...(subject.notes ?? []).map((note) => `${note.text}${note.path ?? ""}`),
    ...(subject.reason === undefined ? [] : [`理由: ${subject.reason}`]),
  ];
  return {
    request: request.id,
    what: lines.join("\n\n"),
    choices: request.choices,
  };
}

/**
 * The Agent's status, read off its conversation. A pending request is `waiting`
 * even mid-turn, because somebody has to answer it before the turn goes
 * anywhere.
 *
 * Working is the turn's alone: from a message written to the CLI until the
 * CLI's own end of the turn that answers it, whatever it printed in between
 * (`docs/agent-gui.md`, "What you can do in the GUI, and what you can't"). What
 * DevHub holds for the Agent counts too, because stopping the CLI (a stop, a
 * continue) loses it: one held at the prompt waits on the person, and one on
 * its way there is the turn it is about to start.
 *
 * With no turn running, what the Agent set going apart from its turn is
 * `background` (`AGENT_STATUSES` says why it is neither idle nor working). A
 * failed last turn still says `error` first: that is the one the person has to
 * read.
 */
export function conversationStatus(transcript: Transcript): AgentStatus {
  switch (standingOf(transcript)) {
    case "unread":
      return "unknown";
    case "broken":
      return "error";
    case "asked":
    case "held":
      return "waiting";
    case "changing":
    case "turn":
    case "going":
      return "working";
    case "written":
    case "background":
    case "rest":
      if (endedFailed(transcript)) return "error";
      return transcript.backgroundTasks.length > 0 ? "background" : "idle";
  }
}

export const COMPACT_COMMAND = "/compact";

export function isCompactCommand(text: string | undefined): boolean {
  return text?.trimStart().split(/\s/u, 1)[0] === COMPACT_COMMAND;
}

interface TurnStarter {
  readonly origin: UserOrigin | undefined;
  readonly line: string | undefined;
}

export const BACKGROUND_TASKS = "バックグラウンドタスク";
export const backgroundTasksCounted = (count: number): string =>
  countedWords(BACKGROUND_TASKS, count);

/**
 * What has been written since the last turn ended, the newest first; with
 * `before`, what the turn whose end is that entry wrote.
 */
export function* ofThisTurn(
  { entries }: Transcript,
  before = entries.length,
): Generator<Exclude<TranscriptEntry, TurnEndEntry>> {
  for (let index = before - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "turn-end") return;
    yield entry;
  }
}

/**
 * What started the turn that runs, or is about to: the last top-level message
 * since the last turn's end. Until one is drawn, it is the oldest message
 * written and not yet taken (Claude prints no echo of a `/compact`, and the
 * turn runs from its write); before the write, the message on its way
 * (`HeldState` `going`).
 */
function turnStarter(transcript: Transcript): TurnStarter | undefined {
  const { state, pending, sending } = transcript;
  if (standingOf(transcript) === "going") {
    const going = pending.find(isGoing)!;
    return { origin: originOf(going), line: going.text };
  }
  if (turnOf(state) !== "running") return undefined;
  for (const entry of ofThisTurn(transcript)) {
    if (!isOwnEntry(entry)) continue;
    if (entry.kind === "user") return { origin: entry.origin, line: undefined };
    if (entry.kind === "answer") return { origin: undefined, line: undefined };
    if (entry.kind === "command")
      return { origin: undefined, line: entry.line };
  }
  const first = sending[0];
  return first && { origin: first.origin, line: first.text };
}

/**
 * Whether the turn running now is upkeep of the conversation
 * (`docs/orchestrator.md`, "A maintenance turn is not work"). Whoever watches for work goes by the
 * status the Agent had before such a turn, as if it had not run
 * (`Agent.turnFor`).
 *
 * Read off what started the turn, never its length: a compaction the CLI does
 * by itself inside a turn is part of that turn's work, and a usage-limit resume
 * (`after-limit`) goes on with the task.
 */
export function isMaintenanceTurn(transcript: Transcript): boolean {
  return (
    turnOf(transcript.state) === "rewinding" ||
    isCompactCommand(turnStarter(transcript)?.line)
  );
}

/**
 * Whether the turn running, or about to, answers a Workspace's group chat
 * (`docs/group-chat.md`).
 */
export function isGroupTurn(transcript: Transcript): boolean {
  return turnStarter(transcript)?.origin === "group";
}

const isOwnCompaction = (entry: TranscriptEntry): boolean =>
  entry.kind === "compaction" && isOwnEntry(entry);

/**
 * Which context a message sent now lands in, which changes exactly when the
 * model's context starts afresh: another session (a `/resume` to another
 * conversation, a new CLI) or a compaction. A compaction is counted once a
 * `/compact` turn runs (`isMaintenanceTurn`: whatever is sent during it is
 * taken after it, into the compacted context), and not again when its entry is
 * written. A compaction the CLI does by itself (Claude's auto compact, Codex's
 * `contextCompaction`) counts once its entry is written; a subagent's own
 * compaction (`parent`) is not the conversation's.
 */
export function modelContext(transcript: Transcript): ModelContext {
  const { state, entries } = transcript;
  let compactions = 0;
  for (const entry of entries) if (isOwnCompaction(entry)) compactions += 1;
  const compacting =
    turnOf(state) === "running" &&
    isMaintenanceTurn(transcript) &&
    ![...ofThisTurn(transcript)].some(isOwnCompaction);
  const session = transcript.session.sessionId;
  return {
    ...(session === undefined ? {} : { session }),
    compactions: compactions + (compacting ? 1 : 0),
  };
}

/** That it has ended comes first, since a long title is cut. */
export function runningTaskWords(
  task: Pick<RunningTask, "title" | "ended">,
): string {
  return task.ended === true
    ? `終わったが、エージェントは結果をまだ受け取っていない: ${task.title}`
    : task.title;
}

export function conversationActivity(
  transcript: Transcript,
): string | undefined {
  const { state, entries, backgroundTasks } = transcript;
  if (turnOf(state) !== "running") {
    if (turnOf(state) !== "none" || backgroundTasks.length === 0)
      return undefined;
    return backgroundTasks.length === 1
      ? runningTaskWords(backgroundTasks[0]!)
      : backgroundTasksCounted(backgroundTasks.length);
  }
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (isRunning(entry)) return toolCallLine(entry, transcript.session.cwd);
  }
  const plan = latestPlan(transcript)?.steps;
  return plan?.find((step) => step.status === "in_progress")?.text;
}

/**
 * The Agent's plan as it last stood, and the entry it is on: Codex's is a block
 * of an answer, Claude's is set by its TodoWrite call.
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
 * What the Agent answered with in each turn, by the last piece of it: it says
 * one answer in several pieces, with its work between them. A subagent's
 * pieces are one answer of its own.
 */
export function turnAnswers(
  entries: readonly TranscriptEntry[],
): ReadonlyMap<EntryId, readonly AssistantEntry[]> {
  const answers = new Map<EntryId, readonly AssistantEntry[]>();
  /** The answer of the turn under way, by whose it is. */
  const open = new Map<EntryId | null, AssistantEntry[]>();
  const end = (whose: EntryId | null) => {
    const pieces = open.get(whose);
    if (pieces !== undefined) answers.set(pieces.at(-1)!.id, pieces);
    open.delete(whose);
  };
  for (const entry of entries) {
    if (entry.kind === "turn-end" || isTold(entry)) end(null);
    else if (
      entry.kind === "assistant" &&
      entry.blocks.some((block) => block.kind === "text")
    ) {
      const pieces = open.get(entry.parent);
      if (pieces === undefined) open.set(entry.parent, [entry]);
      else pieces.push(entry);
    }
  }
  for (const whose of [...open.keys()]) end(whose);
  return answers;
}

/**
 * The messages the conversation can be rewound to before now, those DevHub sent
 * for the person included. Rewinding drops the message and everything after it.
 */
export function rewindTargets(transcript: Transcript): ReadonlySet<EntryId> {
  const { session, entries } = transcript;
  if (!session.canRewind || !clearOf("held", standingOf(transcript)))
    return NO_TARGETS;
  return new Set(
    entries.flatMap((entry) =>
      isTold(entry) &&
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
