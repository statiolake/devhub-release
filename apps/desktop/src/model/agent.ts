import {
  type AgentFailure,
  cliStoppedItself,
  sameSignIn,
} from "./agentFailure.js";
import {
  type AgentAsk,
  type AgentLaunch,
  type AgentLaunchStep,
  PLAIN_ASK,
  sameLaunch,
  underWay,
} from "./agentLaunch.js";
import { type AgentMeta, checkedMeta, NO_META, withMeta } from "./agentMeta.js";
import { devhubLabel, isAgentName } from "./agentName.js";
import {
  type AgentPresentation,
  type AgentProfile,
  isFollowedKind,
} from "./agentProfile.js";
import {
  type AgentObservation,
  type AgentRoundReading,
  type AgentStop,
  NOT_READ,
  permissionOf,
  questionOf,
  sameInjection,
  sameLastTurn,
  sameStanding,
  stopOf,
  type TurnFor,
  turnForOf,
} from "./agentReading.js";
import {
  type AgentStatus,
  agentTurnDone,
  type UnreadReason,
} from "./agentStatus.js";
import { beingClosed, Closable, isClosing } from "./close.js";
import type { PermissionAsk, QuestionAsk } from "./conversationReadings.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import type { AgentId, SessionId, WorkspaceId } from "./ids.js";
import { sameReason } from "./refusal.js";

/**
 * Whether stopping this Agent would interrupt nothing.
 *
 * **One predicate, and this is it.** It decides whether `Cmd+Q X` on an Agent
 * asks "Stop this agent?" before stopping it, and it decides whether closing a
 * workspace asks about the Agents in it. A question whose answer is always yes
 * is what teaches people to dismiss the ones that matter, so an Agent sitting
 * at its prompt with nothing to lose is stopped without one.
 *
 * The reading is the reconciler's, and only `idle` counts:
 *
 * - `working`: it is mid-task. Stopping it throws that away.
 * - `background`: its turn is over, but a command, a subagent or a teammate it
 *   started is still working, and stopping the Agent stops that too.
 * - `waiting`: it asked the person something and is holding for the answer.
 * - `error`: its conversation stopped on something the person has not dealt
 *   with.
 * - `unknown`: nobody has read this Agent — one that runs the person's own
 *   command, or one that has not been reconciled yet. Not knowing is not idle,
 *   and the question is the safe branch. See `AgentStatus`.
 *
 * An Agent that has not started (`Agent.launch`) runs nothing yet, whatever
 * its reading.
 *
 * The one `error` that interrupts nothing is a GUI Agent's conversation its
 * CLI stopped itself — signed out, or refusing to start (`cliStoppedItself`):
 * the CLI takes no turn, runs nothing, and what it said is in the journal.
 */
export function interruptsNothing(
  agent: Pick<Agent, "status"> & {
    readonly failure?: Pick<AgentFailure, "code"> | undefined;
    readonly launch?: AgentLaunch | undefined;
  },
): boolean {
  return (
    agent.launch !== undefined ||
    agentTurnDone(agent.status) ||
    cliStoppedItself(agent.failure)
  );
}

/**
 * Whether closing the Agent interrupts nothing: nor does it go on by itself
 * with a loop or a goal (`ongoingWork.ts`), nor is a message still to be
 * delivered to it, nor a draft that nothing brings back (`Agent.draftEnds`),
 * which end with it. A restart leaves those as they are, so it asks by
 * `interruptsNothing` alone.
 */
export function closingInterruptsNothing(
  agent: Parameters<typeof interruptsNothing>[0] & {
    readonly reading: Pick<AgentRoundReading, "loop" | "goal" | "undelivered">;
    readonly draftEnds?: true | undefined;
  },
): boolean {
  return (
    interruptsNothing(agent) &&
    agent.reading.loop === undefined &&
    agent.reading.goal === undefined &&
    agent.reading.undelivered === undefined &&
    agent.draftEnds === undefined
  );
}

/** Where an Agent is among its Workspace's rows and tabs, each from 0. */
export interface AgentSpot {
  readonly row?: number;
  readonly tab?: number;
}

/**
 * What Restart Session is for this Agent: available, or refused with why.
 *
 * **The one place that decides it.** The coordinator refuses `restart_agent`
 * by it (the Sidebar's menu, the chord and `/restart` all arrive there), and
 * the Agent pane and the Sidebar offer Try again and Restart Session by it,
 * so what is offered is what would be taken.
 *
 * For an Agent with a conversation it is the host stopping the CLI and
 * starting it again, with DevHub following the same journal across the two.
 * So it is refused where DevHub cannot reach the host now, and where DevHub has
 * stopped reading the journal — it would stop at the same line again, since a
 * replay reads the journal from the start. Nor is one that is closing, or whose
 * close failed: closing it again is what is left. Every other Agent can be
 * restarted, and a CLI that stopped itself (`cliStoppedItself`) is the case
 * it is most for. One that runs the person's own command has no session to go
 * on with: its command is started again from the beginning in its terminal.
 */
export type AgentRestart =
  | { readonly kind: "available" }
  | { readonly kind: "refused"; readonly reason: string };

/** What says whether an Agent can be restarted: the Agent, or what a page is sent of it. */
export interface AgentToRestart extends Pick<Agent, "name" | "close"> {
  readonly profile: Pick<AgentProfile, "kind">;
  readonly failure?: Pick<AgentFailure, "code"> | undefined;
  readonly launch?: AgentLaunch | undefined;
}

export function agentRestart(agent: AgentToRestart): AgentRestart {
  if (beingClosed(agent)) {
    return {
      kind: "refused",
      reason: `「${agent.name}」は${isClosing(agent) ? "閉じているところです" : "閉じようとして失敗したままです。もう一度閉じてください"}。再起動できるのは動いているエージェントのセッションだけです。`,
    };
  }
  if (agent.launch !== undefined) {
    return {
      kind: "refused",
      reason:
        agent.launch.kind === "failed"
          ? `「${agent.name}」は起動できていないため、再起動するセッションがありません。表示される場所で起動を再試行するか、閉じてください。`
          : `「${agent.name}」はまだ起動中です。起動が終わってから再起動してください。`,
    };
  }
  /** What to do instead, where a restarted CLI could not be followed. */
  const instead = isFollowedKind(agent.profile.kind)
    ? "「このエージェントの CLI をターミナルで開く」で続けてください"
    : "新しいエージェントを始めてください";
  switch (agent.failure?.code) {
    case "conversation_host_lost":
      return {
        kind: "refused",
        reason: `いまは「${agent.name}」のホストに接続できず、CLI を再起動するのはそのホストです。DevHub は毎回再接続を試みるので、戻ったら再起動してください。`,
      };
    case "conversation_protocol_mismatch":
      return {
        kind: "refused",
        reason: `「${agent.name}」の会話は読み取れない行で読み込みを止めており、再起動しても同じところで止まります。代わりに、${instead}。`,
      };
    case "conversation_failed":
      return {
        kind: "refused",
        reason: `「${agent.name}」の会話の追跡を止めたため、再起動した CLI を追跡できません。表示される場所で追跡を再試行するか、${instead}。`,
      };
    default:
      return { kind: "available" };
  }
}

/**
 * A complete provider reconciliation. Missing provider Agents are represented
 * by `exited`; both lists are applied atomically once every identity is known.
 */
export interface AgentReconciliation {
  readonly observations: readonly AgentObservation[];
  readonly exited: readonly AgentId[];
}

/** Validated, provider-free restoration record for an existing Agent. */
export interface AgentRestoreRecord {
  readonly id: AgentId;
  readonly workspaceId: WorkspaceId;
  readonly profile: AgentProfile;
  readonly ordinal: number;
  /** The name a person gave it. See `Agent.givenName`. */
  readonly givenName?: string;
  /** Its own key/value pairs (`agentMeta.ts`); absent is none. */
  readonly meta?: AgentMeta;
  /** Under the orchestrator's management. See `Agent.managed`; absent is not. */
  readonly managed?: boolean;
  /** Why this Agent is unread, or nothing if it has been read. */
  readonly unread?: UnreadReason;
  /** What it was asked for with, when it had not started; absent: it had. */
  readonly ask?: Pick<AgentAsk, "extraArgs" | "resume" | "model">;
}

function agentRestoreRecord(record: AgentRestoreRecord): AgentRestoreRecord {
  if (!Number.isInteger(record.ordinal) || record.ordinal === 0) {
    throw invalid(DomainErrorCode.InvalidOrdinal);
  }
  if (record.givenName !== undefined && !isAgentName(record.givenName)) {
    throw invalid(DomainErrorCode.InvalidDisplayName);
  }
  if (record.meta === undefined) return record;
  let meta: AgentMeta;
  try {
    meta = checkedMeta(record.meta);
  } catch {
    throw invalid(DomainErrorCode.InvalidMetadata);
  }
  return { ...record, meta };
}

/** Agent resource owned by exactly one Workspace. */
export class Agent extends Closable {
  protected readonly alreadyClosing = DomainErrorCode.AgentClosing;
  /**
   * What the last round read of it.
   *
   * Deliberately not part of `AgentRestoreRecord`. It is a reading
   * that is being taken again 300ms from now, so a value restored from disk
   * would be a sentence the Agent said before DevHub last closed, shown as
   * though it had just said it. The row is wordless until the reconciler reads
   * one, which is the same thing `status` does with `unknown`.
   */
  private readingValue: AgentRoundReading = NOT_READ;

  /**
   * What it is doing, as last read: a reading too, so an Agent made or
   * restored is `unknown` until its first ("idle" would be a reading nobody
   * took).
   */
  private statusValue: AgentStatus = "unknown";
  /**
   * The ids of the actions a person ticked as automatic for this Agent: sent
   * on their own when their Smart Button would appear (`automaticActions.ts`).
   *
   * Not part of `AgentRestoreRecord`, like `readingValue`: it is an instruction
   * given for this run of DevHub, and an Agent that went on acting on its own
   * after a restart would be acting on a word nobody has said since.
   */
  private automaticActionsValue: readonly string[] = [];
  /**
   * Its own key/value pairs: what a person or an agent said about it that
   * DevHub has no field for (`agentMeta.ts`). Part of `AgentRestoreRecord`,
   * unlike `readingValue`: it is something somebody said, and stays said.
   */
  private metaValue: AgentMeta = NO_META;
  /**
   * Whether the orchestrator manages this Agent: its activity is the
   * orchestrator's to watch (`docs/orchestrator.md`, "Managed agents"), and
   * DevHub holds it to the invariant. Set where it was started — the
   * orchestrator's `--managed`, never the window's New Agent or Assign Issue —
   * and set by `agent manage` (only DevHub clears it). Part of
   * `AgentRestoreRecord`, like `meta`: something somebody said about it.
   */
  private managedValue = false;

  /**
   * The refusal this Agent's pane is still showing, or nothing.
   *
   * There is no dismiss, and there is deliberately no timer. It is retired by
   * the one event that makes it untrue — the next reconcile that actually read
   * this Agent — so a pane that says the runtime would not answer stops saying
   * it the moment the runtime answers, and goes on saying it until then. A
   * failure a person could dismiss while the condition held would be a failure
   * they could hide from themselves.
   */
  private failureValue: AgentFailure | undefined;
  /** Where its launch stands, until it has started. See `AgentLaunch`. */
  private launchValue: AgentLaunch | undefined;
  private askValue: AgentAsk | undefined;
  private sessionValue: SessionId | undefined;
  /** See `draftEnds`. */
  private writtenValue = false;
  /** Its status when it last did anything but upkeep. See `workStatus`. */
  private workStatusValue: AgentStatus = "unknown";
  /** The question DevHub is declining, by its request. See `declining`. */
  private decliningValue: string | undefined;

  private constructor(
    readonly id: AgentId,
    private workspaceIdValue: WorkspaceId,
    /**
     * The profile its CLI runs from. It changes only by a switch of profile
     * (`switchProfile`): another profile of the same CLI, on the same
     * session, the Agent, its pane and its conversation kept.
     */
    private profileValue: AgentProfile,
    /** Its number among its Workspace's Agents of its profile; a switch of profile numbers it again. */
    private ordinalValue: number,
    /**
     * The name a person gave it (`rename`, or the start asked with one);
     * absent, it is called by its profile's (`devhubLabel`).
     */
    private givenNameValue: string | undefined,
    /**
     * The Agent wanted you and nobody has looked yet, and why.
     *
     * It is a fact about the *person*, not about the Agent, which is why it is
     * a field of its own rather than a fifth status: an Agent can be waiting and
     * read (you are looking at it now), or idle and unread (it finished, you
     * never came). Collapsing the two would lose the second, which is the one
     * worth a glow. The value is the reason — see `UnreadReason` — and
     * `undefined` is read.
     */
    private unreadValue: UnreadReason | undefined,
  ) {
    super();
  }

  static create(
    id: AgentId,
    owner: WorkspaceId,
    profile: AgentProfile,
    ordinal: number,
    /** The first step of its launch, which has just been asked for. */
    step: AgentLaunchStep,
    ask: AgentAsk = PLAIN_ASK,
  ): Agent {
    const agent = Agent.restore(
      agentRestoreRecord({
        id,
        workspaceId: owner,
        profile,
        ordinal,
      }),
    );
    agent.launchValue = underWay(step, ask);
    agent.askValue = ask;
    return agent;
  }

  static restore(record: AgentRestoreRecord): Agent {
    const validated = agentRestoreRecord(record);
    const agent = new Agent(
      validated.id,
      validated.workspaceId,
      validated.profile,
      validated.ordinal,
      validated.givenName,
      validated.unread,
    );
    if (validated.meta !== undefined) agent.metaValue = validated.meta;
    agent.managedValue = validated.managed === true;
    if (validated.ask !== undefined) {
      agent.askValue = { ...validated.ask, stays: true, earlierRun: true };
      agent.launchFailed({ code: "not_started" });
    }
    return agent;
  }

  get workspaceId(): WorkspaceId {
    return this.workspaceIdValue;
  }

  /** It is another Workspace's from now on, numbered there. */
  moveTo(owner: WorkspaceId, ordinal: number): void {
    this.workspaceIdValue = owner;
    this.ordinalValue = ordinal;
  }

  get profile(): AgentProfile {
    return this.profileValue;
  }

  get ordinal(): number {
    return this.ordinalValue;
  }

  /**
   * Run from another profile of the same CLI from now on (a switch of
   * profile: `restart_agent` with a profile), numbered `ordinal` among its
   * Workspace's Agents of that profile. Another CLI is refused: a session
   * goes on only under the CLI that keeps it.
   */
  switchProfile(profile: AgentProfile, ordinal: number): void {
    if (profile.kind !== this.profileValue.kind) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (!Number.isInteger(ordinal) || ordinal === 0) {
      throw invalid(DomainErrorCode.InvalidOrdinal);
    }
    this.profileValue = profile;
    this.ordinalValue = ordinal;
  }

  /**
   * What it is called, everywhere and to everyone: the name a person gave
   * it, or its profile's with its number. The first of a profile has no
   * number, and one that comes beside it does ("Claude", "Claude 2"), so a
   * newcomer renames nobody.
   */
  get name(): string {
    return this.givenNameValue ?? devhubLabel(this.profile, this.ordinal);
  }

  /** The name a person gave it, if one did. See `givenNameValue`. */
  get givenName(): string | undefined {
    return this.givenNameValue;
  }

  /** Whether a person gave it its name. */
  get named(): boolean {
    return this.givenNameValue !== undefined;
  }

  /** Its own key/value pairs. See `metaValue`. */
  get meta(): AgentMeta {
    return this.metaValue;
  }

  /** Set one pair, or remove it with no value; whether anything changed. */
  setMeta(key: string, value: string | undefined): boolean {
    let next: AgentMeta;
    try {
      next = withMeta(this.metaValue, key, value);
    } catch {
      throw invalid(DomainErrorCode.InvalidMetadata);
    }
    if (next === this.metaValue) return false;
    this.metaValue = next;
    return true;
  }

  /** Whether the orchestrator manages it. See `managedValue`. */
  get managed(): boolean {
    return this.managedValue;
  }

  /**
   * Put it under the orchestrator's management, or take it out; whether
   * anything changed. A terminal Agent is never put there: DevHub cannot
   * read what its turns did (`model/turns.ts`, `turnReadable`). One kept
   * managed from before is the controller's to take out, said
   * (`releaseTerminalAgents`).
   */
  setManaged(managed: boolean): boolean {
    if (this.managedValue === managed) return false;
    if (managed && this.presentation !== "gui")
      throw invalid(DomainErrorCode.TerminalAgentUnmanageable);
    this.managedValue = managed;
    return true;
  }

  /** How it is shown: its profile's kind says (`presentationOf`). */
  get presentation(): AgentPresentation {
    return this.profileValue.presentation;
  }

  get status(): AgentStatus {
    return this.statusValue;
  }

  /**
   * The status whoever watches its work goes by: while a maintenance turn
   * runs (`isMaintenanceTurn`), the one it had before it, so that turn
   * neither starts nor ends anything.
   */
  get workStatus(): AgentStatus {
    return this.inUpkeep ? this.workStatusValue : this.statusValue;
  }

  private get inUpkeep(): boolean {
    return this.turnFor === "upkeep" && this.statusValue === "working";
  }

  /**
   * The CLI session it runs, as its CLI named it or its launch asked for it
   * (`SessionMetaKeeper`); undefined while neither has.
   */
  get session(): SessionId | undefined {
    return this.sessionValue;
  }

  setSession(session: SessionId): void {
    this.sessionValue = session;
  }

  /** The person has written something to it and not sent it (main's `Drafts`, which says so). */
  get written(): boolean {
    return this.writtenValue;
  }

  setWritten(written: boolean): boolean {
    if (this.writtenValue === written) return false;
    this.writtenValue = written;
    return true;
  }

  /**
   * What is written to it and not sent may end with it: a draft goes on with
   * the CLI's session (`docs/drafts.md`), and none is known. Its CLI has named
   * none, or its conversation, which says so, is not read yet.
   */
  get draftEnds(): true | undefined {
    return this.written && this.session === undefined ? true : undefined;
  }

  /** Whether words are on their way to it (`AgentInjection.coming`). */
  get sending(): boolean {
    return this.readingValue.injection.coming === true;
  }

  /** Its conversation is not read as it is now: it starts, is read again, or is followed by nothing. */
  get notRead(): boolean {
    const { standing } = this.readingValue;
    return standing?.at === "unread" || standing?.rereading === true;
  }

  /** The permission prompt it waits on. */
  get permission(): PermissionAsk | undefined {
    return permissionOf(this.readingValue.standing);
  }

  /** The question it asks through its CLI's question tool. */
  get question(): QuestionAsk | undefined {
    return questionOf(this.readingValue.standing);
  }

  /** Its conversation stands stopped by a failure. */
  get stop(): AgentStop | undefined {
    return stopOf(this.readingValue.standing);
  }

  /** What its turn is for, where that is not its work. */
  get turnFor(): TurnFor | undefined {
    return turnForOf(this.readingValue.standing);
  }

  /**
   * DevHub is declining its question: it waits on it for a moment yet, and
   * nobody is told of it.
   */
  get declining(): boolean {
    return (
      this.decliningValue !== undefined &&
      this.question?.request === this.decliningValue
    );
  }

  /** DevHub is declining its question `request`; undefined: no longer, declined or not. */
  declineQuestion(request: string | undefined): void {
    this.decliningValue = request;
  }

  /** What the last round read of it. See `readingValue`. */
  get reading(): AgentRoundReading {
    return this.readingValue;
  }

  /**
   * A round read it; whether that is news to the window, which is told no
   * `contextKey` nor `context`. What reads the same is kept as it
   * was: a prompt or a question is one request, the same id the same one.
   */
  observe(next: AgentRoundReading): boolean {
    const was = this.readingValue;
    const now: AgentRoundReading = {
      ...next,
      runs:
        was.runs?.model === next.runs?.model &&
        was.runs?.effort === next.runs?.effort
          ? was.runs
          : next.runs,
      standing: sameStanding(was.standing, next.standing)
        ? was.standing
        : next.standing,
      lastTurn: sameLastTurn(was.lastTurn, next.lastTurn)
        ? was.lastTurn
        : next.lastTurn,
      injection: sameInjection(was.injection, next.injection)
        ? was.injection
        : next.injection,
    };
    this.readingValue = now;
    if (!this.inUpkeep) this.workStatusValue = this.statusValue;
    return (
      Object.keys({ ...was, ...now }) as (keyof AgentRoundReading)[]
    ).some(
      (one) =>
        one !== "contextKey" && one !== "context" && was[one] !== now[one],
    );
  }

  /** The actions ticked as automatic for it. See `automaticActionsValue`. */
  get automaticActions(): readonly string[] {
    return this.automaticActionsValue;
  }

  setAutomaticAction(actionId: string, automatic: boolean): boolean {
    const has = this.automaticActionsValue.includes(actionId);
    if (has === automatic) return false;
    this.automaticActionsValue = automatic
      ? [...this.automaticActionsValue, actionId]
      : this.automaticActionsValue.filter((id) => id !== actionId);
    return true;
  }

  /** The refusal this Agent is still showing, or nothing. */
  /** The CLI it runs, by the name a page has it by: one rule reads either (`AgentToRestart`). */
  get failure(): AgentFailure | undefined {
    return this.failureValue;
  }

  /** An operation on this Agent was refused. Shown until a reconcile succeeds. */
  fail(failure: AgentFailure): boolean {
    if (
      this.failureValue?.code === failure.code &&
      sameReason(this.failureValue.reason, failure.reason) &&
      this.failureValue.retryable === failure.retryable &&
      sameSignIn(this.failureValue.signIn, failure.signIn)
    ) {
      return false;
    }
    this.failureValue = failure;
    return true;
  }

  /**
   * A reconcile read this Agent, so whatever it last refused is no longer news.
   *
   * The whole lifetime rule, in one place. Nothing else clears a failure,
   * because a rule applied at each raising site is a rule the next raising
   * site forgets.
   */
  clearFailure(): boolean {
    if (this.failureValue === undefined) return false;
    this.failureValue = undefined;
    return true;
  }

  /** Where its launch stands; undefined once it has started. */
  get launch(): AgentLaunch | undefined {
    return this.launchValue;
  }

  /**
   * Its launch goes on, at `step`: what its pane said of an earlier step, or
   * of the launch that failed before this one, is over.
   */
  launchAt(step: AgentLaunchStep): boolean {
    const next = underWay(step, this.askValue);
    if (sameLaunch(this.launchValue, next) && this.failureValue === undefined)
      return false;
    this.launchValue = next;
    this.failureValue = undefined;
    return true;
  }

  /** Its launch failed: it stays, saying why, to be tried again or closed. */
  launchFailed(failure: AgentFailure): void {
    this.launchValue = { kind: "failed" };
    this.failureValue = failure;
  }

  /** What it was asked for with; undefined once it has started. */
  get ask(): AgentAsk | undefined {
    return this.askValue;
  }

  /** Whoever asked for it has gone on: it stays however its launch ends. */
  launchStays(): void {
    if (this.askValue !== undefined)
      this.askValue = { ...this.askValue, stays: true };
  }

  /** It has started, running `profile`: its command as its machine has it. */
  launched(profile: AgentProfile): void {
    this.launchValue = undefined;
    this.askValue = undefined;
    this.failureValue = undefined;
    this.profileValue = profile;
  }

  get unread(): UnreadReason | undefined {
    return this.unreadValue;
  }

  setUnread(unread: UnreadReason | undefined): boolean {
    if (this.unreadValue === unread) return false;
    this.unreadValue = unread;
    return true;
  }

  rename(name: string): boolean {
    if (!isAgentName(name)) {
      throw invalid(DomainErrorCode.InvalidDisplayName);
    }
    // The same words are news when they were DevHub's until now: a person
    // who types "Claude 2" over the label "Claude 2" has named it.
    if (this.givenNameValue === name) return false;
    this.givenNameValue = name;
    return true;
  }

  /** Back to the name DevHub gives it, which nobody gave it. */
  resetName(): boolean {
    if (this.givenNameValue === undefined) return false;
    this.givenNameValue = undefined;
    return true;
  }

  setStatus(status: AgentStatus): boolean {
    if (this.statusValue === status) {
      return false;
    }
    this.statusValue = status;
    return true;
  }
}
