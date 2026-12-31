import { turnReadable } from "./turns.js";
import { START_ANEW } from "./resumeObstacle.js";
import { ongoingLoss } from "./ongoingWork.js";
import type { RequestId } from "./conversation.js";
import { commandTitle } from "./commands.js";
import {
  type AgentFailure,
  cliStoppedItself,
  sameSignIn,
} from "./agentFailure.js";
import {
  type AgentAsk,
  type AgentLaunch,
  type AgentLaunchStep,
  type OverProfile,
  PLAIN_ASK,
  sameLaunch,
  underWay,
} from "./agentLaunch.js";
import { type AgentMeta, checkedMeta, NO_META, withMeta } from "./agentMeta.js";
import { devhubLabel, checkedAgentName } from "./agentName.js";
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
import { agentTurnDone, type AgentStatus } from "./agentStatus.js";
import { beingClosed, Closable, isClosing } from "./close.js";
import type { PermissionAsk, QuestionAsk } from "./conversationReadings.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import type { AgentId, SessionId, WorkspaceId } from "./ids.js";
import { sameReason } from "./refusal.js";

/**
 * Whether stopping this Agent would interrupt nothing.
 *
 * **One predicate, and this is it**, for whether `close_selection` asks before
 * it stops an Agent and whether closing a Workspace asks about the Agents in
 * it. A question whose answer is always yes is what teaches people to dismiss
 * the ones that matter, so an Agent sitting at its prompt with nothing to lose
 * is stopped without one.
 *
 * Of the readings only `idle` counts (`agentTurnDone`). So `error` asks, whose
 * conversation stopped on something the person has not dealt with, and so does
 * `unknown`: not knowing is not idle, and the question is the safe branch.
 *
 * An Agent that has not started (`Agent.launch`) runs nothing yet, whatever its
 * reading, and one whose CLI stopped itself (`cliStoppedItself`) runs nothing
 * any more: what it said is in the journal.
 */
export function interruptsNothing(
  agent: Pick<Agent, "status"> & Pick<AgentToRestart, "failure" | "launch">,
): boolean {
  return (
    agent.launch !== undefined ||
    agentTurnDone(agent.status) ||
    cliStoppedItself(agent.failure)
  );
}

export function closingInterruptsNothing(
  agent: Parameters<typeof interruptsNothing>[0] &
    Partial<Pick<Agent, "draftEnds">> & {
      readonly reading: Pick<
        AgentRoundReading,
        "loop" | "goal" | "undelivered"
      >;
    },
): boolean {
  return (
    interruptsNothing(agent) &&
    ongoingLoss({ ...agent.reading, draftEnds: agent.draftEnds }) === undefined
  );
}

/** Where an Agent is among its Workspace's rows and tabs, each from 0. */
export interface AgentSpot {
  readonly row?: number;
  readonly tab?: number;
}

/**
 * Whether Restart Session can be done to this Agent, or why not.
 *
 * **The one place that decides it.** The coordinator refuses `restart_agent` by
 * it (the Sidebar's menu, the chord and `/restart` all arrive there), and the
 * Agent pane and the Sidebar offer Try again and Restart Session by it, so what
 * is offered is what would be taken.
 *
 * DevHub follows the same journal across the two CLIs (`docs/agent-gui.md`,
 * "Restarting the session"), so it is refused where DevHub cannot reach the
 * host now, and where DevHub has stopped reading the journal: it would stop at
 * the same line again, since a replay reads the journal from the start.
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
    ? `「${commandTitle("open_cli_in_terminal")}」で続けてください`
    : START_ANEW;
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
 * Missing provider Agents are represented by `exited`; both lists are applied
 * atomically once every identity is known.
 */
export interface AgentReconciliation {
  readonly observations: readonly AgentObservation[];
  readonly exited: readonly AgentId[];
}

export interface AgentRestoreRecord
  extends Pick<Agent, "id" | "workspaceId" | "profile" | "ordinal">,
    Partial<Pick<Agent, "givenName" | "meta" | "managed" | "unread">> {
  /** What it was asked for with, when it had not started; absent: it had. */
  readonly ask?: OverProfile;
}

export function isOrdinal(value: number): boolean {
  return Number.isInteger(value) && value !== 0;
}

function agentRestoreRecord(record: AgentRestoreRecord): AgentRestoreRecord {
  if (!isOrdinal(record.ordinal)) {
    throw invalid(DomainErrorCode.InvalidOrdinal);
  }
  if (record.givenName !== undefined) checkedAgentName(record.givenName);
  if (record.meta === undefined) return record;
  let meta: AgentMeta;
  try {
    meta = checkedMeta(record.meta);
  } catch {
    throw invalid(DomainErrorCode.InvalidMetadata);
  }
  return { ...record, meta };
}

export class Agent extends Closable {
  protected readonly alreadyClosing = DomainErrorCode.AgentClosing;
  /**
   * What the last round read of it.
   *
   * Deliberately not part of `AgentRestoreRecord`. It is a reading that is
   * being taken again 300ms from now, so a value restored from disk would be a
   * sentence the Agent said before DevHub last closed, shown as though it had
   * just said it.
   */
  private readingValue: AgentRoundReading = NOT_READ;

  /**
   * What it is doing, as last read: a reading too, so an Agent made or
   * restored is `unknown` until its first ("idle" would be a reading nobody
   * took).
   */
  private statusValue: AgentStatus = "unknown";
  /**
   * The ids of the actions a person ticked as automatic for this Agent. Not
   * part of `AgentRestoreRecord`: `automaticActions.ts` says why.
   */
  private automaticActionsValue: readonly string[] = [];
  /**
   * Its own key/value pairs (`agentMeta.ts`). Part of `AgentRestoreRecord`,
   * unlike `readingValue`: it is something somebody said, and stays said.
   */
  private metaValue: AgentMeta = NO_META;
  /** Part of `AgentRestoreRecord`, like `meta`. */
  private managedValue = false;

  /**
   * The refusal this Agent's pane is still showing, or nothing.
   *
   * There is no dismiss, and there is deliberately no timer. It is retired by
   * the one event that makes it untrue — the next reconcile that actually read
   * this Agent, or its launch going on — so a pane that says the runtime would
   * not answer stops saying it the moment the runtime answers, and goes on
   * saying it until then. A failure a person could dismiss while the condition
   * held would be a failure they could hide from themselves.
   */
  private failureValue: AgentFailure | undefined;
  private launchValue: AgentLaunch | undefined;
  private askValue: AgentAsk | undefined;
  private sessionValue: SessionId | undefined;
  private writtenValue = false;
  /** Its status when it last did anything but upkeep. See `workStatus`. */
  private workStatusValue: AgentStatus = "unknown";
  private decliningValue: RequestId | undefined;

  private constructor(
    readonly id: AgentId,
    private workspaceIdValue: WorkspaceId,
    private profileValue: AgentProfile,
    /** Its number among its Workspace's Agents of its profile. */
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
     * worth a glow. The value is the status that earned it, one it
     * went into while nobody was watching, so the unread dot is drawn in
     * that status's colour, and
     * `undefined` is read.
     */
    private unreadValue: AgentStatus | undefined,
  ) {
    super();
  }

  static create(
    id: AgentId,
    owner: WorkspaceId,
    profile: AgentProfile,
    ordinal: number,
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

  /** Another CLI is refused (`switchProblem`). */
  switchProfile(profile: AgentProfile, ordinal: number): void {
    if (profile.kind !== this.profileValue.kind) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (!isOrdinal(ordinal)) {
      throw invalid(DomainErrorCode.InvalidOrdinal);
    }
    this.profileValue = profile;
    this.ordinalValue = ordinal;
  }

  /**
   * What it is called, everywhere and to everyone. Its number renames nobody
   * who was there first (`docs/ui-glossary.md`).
   */
  get name(): string {
    return this.givenNameValue ?? devhubLabel(this.profile, this.ordinal);
  }

  get givenName(): string | undefined {
    return this.givenNameValue;
  }

  get named(): boolean {
    return this.givenNameValue !== undefined;
  }

  get meta(): AgentMeta {
    return this.metaValue;
  }

  /** Whether anything changed (`withMeta`). */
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

  get managed(): boolean {
    return this.managedValue;
  }

  /**
   * Whether anything changed. A terminal Agent kept managed from before one was
   * refused is the controller's to take out, said (`releaseTerminalAgents`).
   */
  setManaged(managed: boolean): boolean {
    if (this.managedValue === managed) return false;
    if (managed && !turnReadable(this))
      throw invalid(DomainErrorCode.TerminalAgentUnmanageable);
    this.managedValue = managed;
    return true;
  }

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

  setSession(sessionId: SessionId): void {
    this.sessionValue = sessionId;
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

  get sending(): boolean {
    return this.readingValue.injection.coming === true;
  }

  /** Its conversation is not read as it is now: it starts, is read again, or is followed by nothing. */
  get notRead(): boolean {
    const { standing } = this.readingValue;
    return standing?.kind === "unread" || standing?.rereading === true;
  }

  get permission(): PermissionAsk | undefined {
    return permissionOf(this.readingValue.standing);
  }

  get question(): QuestionAsk | undefined {
    return questionOf(this.readingValue.standing);
  }

  get stop(): AgentStop | undefined {
    return stopOf(this.readingValue.standing);
  }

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
      this.question?.requestId === this.decliningValue
    );
  }

  /** Its question, while somebody is to be told of it. */
  get openQuestion(): QuestionAsk | undefined {
    return this.declining ? undefined : this.question;
  }

  /** DevHub is declining its question `request`; undefined: no longer, declined or not. */
  declineQuestion(requestId: RequestId | undefined): void {
    this.decliningValue = requestId;
  }

  get reading(): AgentRoundReading {
    return this.readingValue;
  }

  /**
   * A round read it; whether that is news to the window, which is told no
   * `modelContext` nor `context`. What reads the same is kept as it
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
        one !== "modelContext" && one !== "context" && was[one] !== now[one],
    );
  }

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

  get failure(): AgentFailure | undefined {
    return this.failureValue;
  }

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
   * A raising site clears none itself: a rule applied at each of them is a rule
   * the next one forgets.
   */
  clearFailure(): boolean {
    if (this.failureValue === undefined) return false;
    this.failureValue = undefined;
    return true;
  }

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

  launchFailed(failure: AgentFailure): void {
    this.launchValue = { kind: "failed" };
    this.failureValue = failure;
  }

  get ask(): AgentAsk | undefined {
    return this.askValue;
  }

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

  get unread(): AgentStatus | undefined {
    return this.unreadValue;
  }

  setUnread(unread: AgentStatus | undefined): boolean {
    if (this.unreadValue === unread) return false;
    this.unreadValue = unread;
    return true;
  }

  rename(name: string): boolean {
    checkedAgentName(name);
    // The same words are news when they were DevHub's until now: a person
    // who types "Claude 2" over the label "Claude 2" has named it.
    if (this.givenNameValue === name) return false;
    this.givenNameValue = name;
    return true;
  }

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
