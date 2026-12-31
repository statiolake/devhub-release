import type { OngoingWork } from "./ongoingWork.js";
import type { ModelContext } from "./modelContext.js";
import type { AgentProfileKind } from "./agentProfile.js";
import type { AgentFailure } from "./agentFailure.js";
import type { AgentStatus } from "./agentStatus.js";
import type { SessionRuns, TurnOutcome, EntryId } from "./conversation.js";
import type { PermissionAsk, QuestionAsk } from "./conversationReadings.js";
import type { AgentId } from "./ids.js";
import { type Reason, sameReason } from "./refusal.js";
import type { PromptCache } from "./usage.js";

/** How a GUI Agent's last turn ended (`lastEnd`), whether another runs since or not. */
export interface AgentLastTurn {
  readonly outcome: TurnOutcome;
  /** What stopped it, while its conversation stands there (`stoppedAt`). */
  readonly stopped?:
    | ({ readonly kind: "limit" } & AgentLimitStop)
    /** Of the turn that ended with `entry`: what is done about it is done once. */
    | { readonly kind: "credit"; readonly entry: EntryId }
    | { readonly kind: "cut" };
}

export function sameLastTurn(
  a: AgentLastTurn | undefined,
  b: AgentLastTurn | undefined,
): boolean {
  const limits = [a, b].map((lastTurn) => limitStopOf({ lastTurn }));
  const credits = [a, b].map((lastTurn) => creditStopOf({ lastTurn }));
  return (
    a?.outcome === b?.outcome &&
    a?.stopped?.kind === b?.stopped?.kind &&
    credits[0] === credits[1] &&
    limits[0]?.entry === limits[1]?.entry &&
    limits[0]?.resetsAt === limits[1]?.resetsAt &&
    limits[0]?.over === limits[1]?.over
  );
}

export function limitStopOf({
  lastTurn,
}: {
  readonly lastTurn?: Pick<AgentLastTurn, "stopped"> | undefined;
}): AgentLimitStop | undefined {
  const stopped = lastTurn?.stopped;
  return stopped?.kind === "limit" ? stopped : undefined;
}

export function creditStopOf({
  lastTurn,
}: Parameters<typeof limitStopOf>[0]): EntryId | undefined {
  const stopped = lastTurn?.stopped;
  return stopped?.kind === "credit" ? stopped.entry : undefined;
}

/** The usage limit an Agent is held by now: it stands stopped there, and the limit has not reset. */
export function limitHolding(
  reading: Parameters<typeof limitStopOf>[0],
): AgentLimitStop | undefined {
  const stop = limitStopOf(reading);
  return stop?.over === false ? stop : undefined;
}

/** Whether an Agent's program ended in the middle of its last turn. */
export function turnCut({
  lastTurn,
}: Parameters<typeof limitStopOf>[0]): boolean {
  return lastTurn?.stopped?.kind === "cut";
}

/**
 * A GUI Agent's conversation standing stopped at a usage limit (`limitStop` in
 * `conversationReadings.ts`). `resetsAt` is undefined where nothing says when
 * the limit resets; `over` is as the conversation knows it
 * (`LimitResumer.limit`).
 */
export interface AgentLimitStop {
  readonly entry: EntryId;
  readonly resetsAt: number | undefined;
  readonly over: boolean;
  /** What the CLI said of the failure (`TurnEndEntry.detail`). */
  readonly detail?: string;
}

/**
 * A GUI Agent's conversation stopped by a failure, waiting on someone to
 * get it going again (`agentStop` in `main/agent/conversation/reading.ts`,
 * the one reading): it is neither at work nor at its prompt. A usage limit
 * is not one of these: it has its own reading (`AgentLimitStop`), whose
 * reset ends it.
 *
 * - `sign_in`: the provider says the agent is not signed in; the person
 *   signs in again, then 再試行.
 * - `failed`: the provider or the CLI's process failed it — a turn that
 *   failed, a CLI that refused to start, a machine that failed DevHub —
 *   the person's to try again (再試行).
 * - `devhub`: DevHub itself failed on what the CLI said (it could not read
 *   it, or its own code threw): DevHub's fault, a trouble.
 */
export interface AgentStop {
  readonly kind: "sign_in" | "failed" | "devhub";
  readonly reason: Reason;
}

export function stopWords(
  kind: AgentStop["kind"],
  cli: AgentProfileKind,
): string {
  switch (kind) {
    case "sign_in":
      return `${cli} のサインイン切れ`;
    case "failed":
      return `${cli} の失敗`;
    case "devhub":
      return "DevHub の不具合";
  }
}

/**
 * How a GUI Agent's conversation stands (`standingOf`), with what only a
 * conversation that stands so has: what it asks, why it stopped, whose the
 * turn is. The last word main has of it: what may be done to the conversation
 * is decided by the engine, on its own.
 *
 * `unread`: it is starting, or nothing follows it (`stop`: DevHub's own
 * failure).
 */
export type AgentStanding = (
  | { readonly kind: "unread"; readonly stop?: AgentStop }
  | { readonly kind: "broken"; readonly stop: AgentStop }
  | {
      /** With neither, by an MCP server's form. */
      readonly kind: "asked";
      readonly permission?: PermissionAsk;
      readonly question?: QuestionAsk;
      readonly turnFor?: TurnFor;
    }
  | { readonly kind: "changing" }
  | { readonly kind: "turn" | "going"; readonly turnFor?: TurnFor }
  | { readonly kind: "held" }
  | {
      readonly kind: "written" | "background" | "rest";
      /** Its last turn failed, and nothing has gone on since. */
      readonly stop?: AgentStop;
    }
) & {
  /**
   * Its past is being read again after a restart of DevHub: it stands so on
   * the way to now, so it is not read yet, and what it shows is no work.
   */
  readonly rereading?: true;
};

/**
 * What a turn is for, where that is not the Agent's work: `upkeep` of the
 * conversation (`isMaintenanceTurn`), or an answer to the Workspace's `group`
 * chat (`isGroupTurn`).
 */
export type TurnFor = "upkeep" | "group";

export function sameStanding(
  a: AgentStanding | undefined,
  b: AgentStanding | undefined,
): boolean {
  return (
    a?.kind === b?.kind &&
    a?.rereading === b?.rereading &&
    turnForOf(a) === turnForOf(b) &&
    permissionOf(a)?.requestId === permissionOf(b)?.requestId &&
    questionOf(a)?.requestId === questionOf(b)?.requestId &&
    sameStop(stopOf(a), stopOf(b))
  );
}

function sameStop(a: AgentStop | undefined, b: AgentStop | undefined): boolean {
  return a === undefined || b === undefined
    ? a === b
    : a.kind === b.kind && sameReason(a.reason, b.reason);
}

export function turnForOf(
  standing: AgentStanding | undefined,
): TurnFor | undefined {
  if (standing?.kind === "changing" || standing?.rereading === true)
    return "upkeep";
  return standing !== undefined && "turnFor" in standing
    ? standing.turnFor
    : undefined;
}

export function permissionOf(
  standing: AgentStanding | undefined,
): PermissionAsk | undefined {
  return standing?.kind === "asked" ? standing.permission : undefined;
}

export function questionOf(
  standing: AgentStanding | undefined,
): QuestionAsk | undefined {
  return standing?.kind === "asked" ? standing.question : undefined;
}

export function stopOf(
  standing: AgentStanding | undefined,
): AgentStop | undefined {
  return standing !== undefined && "stop" in standing
    ? standing.stop
    : undefined;
}

/**
 * What a round reads of an Agent beside its status, its health and its
 * failure, which the model has rules of its own for. An Agent holds the last
 * one as it is (`Agent.observe`).
 */
export interface AgentRoundReading
  extends Pick<OngoingWork, "loop" | "goal" | "undelivered"> {
  /**
   * What the Agent says it is doing, or nothing if it has not said. A GUI
   * Agent's conversation says it; a `custom` Agent's is the title its program
   * gave its terminal.
   */
  readonly activity: string | undefined;
  /**
   * As its conversation last reported it; absent for an Agent with nothing to
   * say about one.
   */
  readonly promptCache?: PromptCache | undefined;
  /** How its conversation stands; absent for an Agent in a terminal. */
  readonly standing?: AgentStanding;
  /** No CLI is running: stopped as idle, or its program ended. */
  readonly asleep?: true;
  /**
   * The context a message sent now lands in (`modelContext` in
   * `conversationReadings.ts`); absent for an Agent with none.
   */
  readonly modelContext?: ModelContext;
  /**
   * How much its conversation holds, in tokens (down to a whole
   * `CONTEXT_STEP`, so it is news only now and then), and the model's window
   * where the CLI said it; absent until its first response.
   */
  readonly context?: { readonly tokens: number; readonly window?: number };
  readonly runs?: SessionRuns;
  readonly lastTurn?: AgentLastTurn | undefined;
  readonly injection: AgentInjection;
}

export interface AgentObservation extends AgentRoundReading {
  readonly agentId: AgentId;
  readonly status: AgentStatus;
  /**
   * A failure that is a reading, not a refusal: true of the Agent for as long
   * as the round keeps finding it, and gone the first round that does not.
   *
   * A GUI Agent's conversation can be unreadable or broken for many rounds
   * running; a terminal Agent's rounds never carry one.
   */
  readonly failure: AgentFailure | undefined;
}

/**
 * What DevHub has to say to an Agent and has not said yet, as far as its row
 * and whoever had it said need to know. What each message waits for is the
 * conversation's own to say, where they are listed (`Transcript.pending`).
 */
export interface AgentInjection {
  readonly queued: number;
  /**
   * Words are on their way to it: some of these go by themselves (none do
   * once its program ended: they wait for somebody's next word to it), or
   * what is written is not yet taken by a turn.
   */
  readonly coming?: true;
  /** Why the last write of one did not arrive, until one is written, taken back or added. */
  readonly failed?: string;
  /**
   * A GUI Agent's conversation's `written` (`ConversationFacts.written`),
   * read with the status in the same reading: a write's receipt is folded
   * into the status once this reaches it. Absent for an Agent with none.
   */
  readonly written?: number;
  /** `ConversationFacts.silentSince`; absent while none so waits. */
  readonly silentSince?: number;
  /** `ConversationFacts.loopAt`; absent while no loop runs. */
  readonly loopAt?: number;
}

/**
 * Whether words written at `receipt` (the conversation's `written` after them)
 * are read in a reading that stands at `read` (`AgentInjection.written`): from
 * there the Agent's status says what it does with them.
 */
export function readBack(read: number | undefined, receipt: number): boolean {
  return (read ?? 0) >= receipt;
}

export function sameInjection(a: AgentInjection, b: AgentInjection): boolean {
  return (
    a.queued === b.queued &&
    a.coming === b.coming &&
    a.failed === b.failed &&
    a.written === b.written &&
    a.silentSince === b.silentSince &&
    a.loopAt === b.loopAt
  );
}

export const NO_INJECTION: AgentInjection = { queued: 0 };

export const NOT_READ: AgentRoundReading = {
  activity: undefined,
  standing: { kind: "unread" },
  injection: NO_INJECTION,
};
