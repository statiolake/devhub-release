/**
 * An open task as it stands at one moment: the task itself, the agents it
 * takes, its cards, the ledger's rows about it, its escalations and
 * reports, what DevHub's own parts are at for it, and the moment it is read
 * at (`Moment`). Read once (`TaskStates`), and what every rule about the task
 * decides on: each answer is a function of it — who holds it (`holderOf`), what
 * its member does (`memberOf`), its state (`taskStateOf`),
 * what acts next (`nextOf`), whether anything may be told (`judge`), what the
 * pass does (`loopStep`), whether a failed act is still to be done
 * (`actStands`). Never kept nor written: a change goes to the task, and the
 * next reading shows it.
 *
 * Pure.
 */

import { type TaskId } from "./orchestrationIds.js";
import type { AgentId } from "./ids.js";
import { readUsageLimitMarks, type RowKind } from "./condition.js";
import { type ResumeObstacle } from "./resumeObstacle.js";
import { type WorkflowReading, stateIn } from "./projectWorkflow.js";
import { type CardsState } from "./cardTree.js";
import type { Agent } from "./agent.js";
import { mutes } from "./escalationKinds.js";
import { isChildAgent, PARENT_KEY } from "./ownSessions.js";
import {
  escalatedOn,
  isDraft,
  type Escalation,
  isScreened,
} from "./escalations.js";
import {
  failedAct,
  needsPerson,
  shownFailure,
  stillFailing,
  type FailedAct,
  type FailureShown,
  type TaskAct,
} from "./failedAct.js";
import { awaitsMaster, forMaster, unshownOf, raisedFor } from "./forMaster.js";
import {
  agentHoldsBackground,
  agentWatched,
  type MemberState,
  memberStateOf,
} from "./memberState.js";
import type { Plan } from "./plan.js";
import {
  eventInFlight,
  nextRung,
  ROW_RULES,
  told,
  type Row,
  limitAhead,
  lastRungFailed,
  isEvent,
} from "./row.js";
import { taskSubject } from "./subject.js";
import { holderOf, recordOf, type TaskHolder } from "./taskPresence.js";
import { turnReadable } from "./turns.js";
import {
  cleanupHeld,
  type AnswerDelivery,
  type Task,
  type TaskWords,
} from "./tasks.js";
import { holdsNothing, troubleOn, type Trouble } from "./troubles.js";
import {
  isStep,
  stepRule,
  waitMarks,
  type Due,
  type Hold,
  type NextStep,
  cardsHold,
  unreadOn,
} from "./wait.js";
import { talkedWith } from "./taskAgents.js";

/** What every open task of one moment is read beside, all of it read at that time. */
export interface Moment {
  readonly at: number;
  /** The open agents, and each by its id. */
  readonly agents: readonly Agent[];
  readonly live: ReadonlyMap<AgentId, Agent>;
  /** The open agents each open task takes (`agentsByTask`). */
  readonly taken: ReadonlyMap<TaskId, readonly Agent[]>;
  /** The open agents' sessions were read. */
  readonly sessionsRead: boolean;
  readonly plan: Plan;
  /** The agent assigned as the leader, when one is. */
  readonly leader?: AgentId | undefined;
  /** It is not listed yet since DevHub started, or since it was assigned (`TaskTelling.leaderReach`). */
  readonly leaderStarting: boolean;
  /** The mode is off. */
  readonly off: boolean;
  /** This computer has no network (`NetworkWatch.away`). */
  readonly away: boolean;
  /** GitHub's first complete pass was made (`TaskCards.ready`). */
  readonly cardsReady: boolean;
  /** GitHub's rate limit that holds the reads on demand, in words (`CardReads.held`). */
  readonly readsHeld?: string | undefined;
  /** The agents whose background work the watch looked at twice and found still (`WaitChecks`). */
  readonly still: ReadonlySet<AgentId>;
  /** What is in the way of resuming each stopped agent (`Members.resumeObstacles`). */
  readonly obstacles: ReadonlyMap<AgentId, ResumeObstacle>;
  /** The agents that stopped for want of the network (`MemberStops.networkStops`). */
  readonly networkStops: ReadonlySet<AgentId>;
}

/** Words for a task's member that DevHub is carrying: which of them. */
export type MemberRunField = "instruction" | "event" | "resume";

export interface TaskMoment {
  readonly task: Task;
  readonly now: Moment;
  /** The open agents it takes. */
  readonly taken: readonly Agent[];
  /** The ledger's rows about it. */
  readonly rows: readonly Row[];
  /** Those of `rows` a leader turn says now (`ForkPool.carries`): counted when it is over. */
  readonly carried: ReadonlySet<Row>;
  /** The words for its member no leader turn carries (`MemberWords.wordsWaiting`). */
  readonly words: readonly TaskWords[];
  /** The person's answers no leader turn carries (`Answers.answersDue`). */
  readonly answers: readonly AnswerDelivery[];
  /** Its escalations not closed. */
  readonly escalations: readonly Escalation[];
  /** The open reports on it, or about it on another task. */
  readonly troubles: readonly Trouble[];
  /** Its clean-up runs (`TaskEndings`). */
  readonly cleaning: boolean;
  /** What DevHub is carrying to its member (`MemberRuns.fields`). */
  readonly runs: ReadonlySet<MemberRunField>;
  /** A run of it is accepted, running, or handed over and not seen yet (`MemberRuns.working`). */
  readonly running: boolean;
  /** Its member's HEAD: read a first time, and being read again (`CardHeads`). */
  readonly head: { readonly read: boolean; readonly reading: boolean };
  /** What its cards say of it (`TaskCards.loopCards`). */
  readonly cards: CardsState;
  /** Where it stands in its Project's workflow, when it is in one. */
  readonly workflow?: WorkflowReading | undefined;
  /** The failed read that keeps a card of it unread (`CardReads.unreadFailure`). */
  readonly unreadFailure?: FailedAct | undefined;
  /**
   * A leader turn about it: running, or accepted and waiting. `no_profile`:
   * one waits, and no profile can run it.
   */
  readonly leaderTurn?: "going" | "no_profile" | undefined;
  /** The screener reads its escalation now (`model/screener.ts`). */
  readonly screener: boolean;
  /** Its cards are to be read again before what is due about it is told (`CardRereads.of`). */
  readonly reread?: Reread | undefined;
  /** What shows it moving was read from GitHub. */
  readonly factsRead: boolean;
  /** The step the passes found due, and for how long. */
  readonly stood?: Stood | undefined;
}

/** A re-read of cards before something is told. */
export interface Reread {
  /** It is on its way. */
  readonly reading: boolean;
  /** GitHub's rate limit is what the last one failed on. */
  readonly limited: boolean;
}

/** How long the passes have found one step due and not done. */
export interface Stood {
  /** The step (`waitMarks`). */
  readonly on: string;
  /** For how long, as the passes counted it. */
  readonly ms: number;
}

/**
 * What its member does: working, asking, stopped on someone — off its open
 * GUI agents, and DevHub's part in it. The one reading of working and
 * waiting.
 */
export function memberOf(moment: TaskMoment): MemberState {
  const { taken, now } = moment;
  const members = new Set<string>(taken.map((one) => one.id));
  // A member's children are its work, as its CLI's own subagents are.
  const children = now.agents.filter(
    ({ meta }) => isChildAgent(meta) && members.has(meta[PARENT_KEY] ?? ""),
  );
  return memberStateOf([...taken, ...children].filter(turnReadable), {
    runs: moment.running,
    // A turn just ended, its commits being read: the nag waits for the
    // fingerprint that includes them.
    headRead: moment.head.reading,
    off: isOff(moment),
    // Stopped, waiting on someone (a usage limit's reset, a failure): what
    // is on its way to it is no work.
    stands:
      limitAhead(moment.rows, moment.now.at) !== undefined ||
      stoppedAmong(moment.taken) !== undefined,
  });
}

/** Its member works: its agent at it, or a run accepted for it. */
export function memberWorks(moment: TaskMoment): boolean {
  return memberOf(moment).working.size > 0;
}

/**
 * Its close or drop was decided and nothing left in a worktree holds it, or
 * its clean-up runs: its work is over. Nothing moves it, nothing goes to its
 * member. One held at leftovers is the leader's (`cleanup_leftovers`).
 */
export function isEnding({
  task,
  cleaning,
}: Pick<TaskMoment, "task" | "cleaning">): boolean {
  return (
    cleaning ||
    (task.cleanupHold !== undefined && cleanupHeld(task) === undefined)
  );
}

/** The mode leaves task `task` alone: off, and it is not pinned. */
export function offFor(task: Task, off: boolean): boolean {
  return off && task.pinned !== true;
}

/** The mode leaves it alone. A terminal's task is nobody's to hold back: nothing goes to it. */
export function isOff({
  task,
  now,
}: Pick<TaskMoment, "task" | "now">): boolean {
  return offFor(task, now.off) && holderOf(task, now).kind !== "terminal";
}

/**
 * The words for its member the next pass sends: those waiting, with a member
 * they reach, live or by resuming it, even in off. Not words on their way
 * already (its run says that), nor for a member stopped by a failure, which
 * could take none: they stay on the task until it can.
 */
export function wordsDue(moment: TaskMoment): readonly TaskWords[] {
  return memberReached(moment) &&
    !moment.runs.has("instruction") &&
    stoppedAmong(moment.taken) === undefined
    ? moment.words
    : [];
}

/** Whether `agent` stands stopped by a failure (`AgentStop`), of those whose turns DevHub reads. */
export function standsStopped(agent: Agent): boolean {
  return agent.stop !== undefined && turnReadable(agent);
}

/** The one of a task's agents `taken` that stands stopped by a failure (`AgentStop`). */
export function stoppedAmong(taken: readonly Agent[]): Agent | undefined {
  return taken.find(standsStopped);
}

/** Whether the person muted row `row` of the task. */
function isMuted({ task }: TaskMoment, row: Row): boolean {
  return (task.suppressed ?? []).some((mute) => mutes(mute, row));
}

/** The notices read off the invariant each pass (`LeaderNotices.conditions`): nothing before GitHub's first complete pass. */
export const READ_NOTICES = [
  "wait_unrecorded",
  "workflow_unmatched",
] as const satisfies readonly RowKind[];

/**
 * The kinds of its notices whose rule cannot read its condition now: a
 * member's question before the open agents' sessions and the member's own
 * conversation are read; the invariant's before GitHub's first complete pass;
 * the loop's own while its member or cards are not read (`loopReads`). A row
 * of such a kind is cleared only by its rule reading the condition false: it
 * is kept as it stands, its number and count, and neither given nor raised
 * meanwhile.
 */
export function notReadKinds(moment: TaskMoment): ReadonlySet<RowKind> {
  const { task, now, taken, head, factsRead } = moment;
  const out = new Set<RowKind>();
  if (!now.sessionsRead || taken.some((one) => one.notRead))
    out.add("question");
  if (!now.cardsReady) for (const kind of READ_NOTICES) out.add(kind);
  const record = recordOf(holderOf(task, now));
  // Idle until its loop comes again: whether that moves the task is read
  // after the run, not between two of them.
  if (
    record !== undefined &&
    now.live.get(record.agentId)?.reading.injection.loopAt !== undefined
  )
    out.add("no_progress");
  if (!loopReads(moment))
    for (const kind of ["start_member", "no_progress"] as const) out.add(kind);
  // Its cards' facts and its member's HEAD are `no_progress`'s marks: one not
  // read now is not the task moving, so its row stands as it is.
  if (!factsRead || (task.agents.length > 0 && !head.read))
    out.add("no_progress");
  return out;
}

/**
 * Whether the loop's own condition can be read now: not while its member
 * is not read yet (`sessionsNotRead`) or its cards are not. A row of it
 * already standing is then kept as it is, neither cleared nor told.
 */
export function loopReads(moment: TaskMoment): boolean {
  return (
    holderOf(moment.task, moment.now).kind !== "sessionsNotRead" &&
    heldPastMode(moment)?.kind !== "unread"
  );
}

/**
 * Its rows that can go on from where they stand: their condition is read
 * (`notReadKinds`: not read is never "none"), no turn in the pool says them,
 * and none has gone up the ladder to the person (`raisedFor`): its escalation
 * is where it is now.
 */
export function goingOn(moment: TaskMoment): readonly Row[] {
  if (moment.rows.length === 0) return [];
  const notRead = notReadKinds(moment);
  return moment.rows.filter(
    (one) =>
      !notRead.has(one.kind) &&
      !moment.carried.has(one) &&
      !raisedFor(one, moment.escalations, moment.troubles),
  );
}

/**
 * Its event in flight (`eventInFlight`, docs/orchestrator.md, "One event at a
 * time"): of its rows that can go on, not one the person muted. `reached`:
 * whether its member can be told, when that is known already.
 */
export function eventOf(
  moment: TaskMoment,
  reached: boolean = memberReached(moment),
): Row | undefined {
  return eventInFlight(
    goingOn(moment).filter((one) => !isMuted(moment, one)),
    reached,
  );
}

/** An event of it that stands muted. */
export function mutedOf(moment: TaskMoment): Row | undefined {
  return moment.rows.find(
    (one) =>
      isEvent(one) && nextRung(one) !== undefined && isMuted(moment, one),
  );
}

/**
 * What of its member is the leader's in a turn of its own and can go on now:
 * its question (not given while the leader is still starting), its screening.
 * To the leader while untold (`requestsDue`), to the person once that turn
 * settled nothing (`exhausted`).
 */
export function requestsOf(moment: TaskMoment): readonly Row[] {
  return goingOn(moment).filter(
    (one) =>
      ROW_RULES[one.kind].via === "screening" ||
      (ROW_RULES[one.kind].via === "question" &&
        (told(one) || !moment.now.leaderStarting)),
  );
}

/**
 * Its member left background work behind an ended turn, and the watch has not
 * done with it: it has once every agent holding some was looked at again and
 * had done nothing since. Its member stands idle on it then, so `no_progress`
 * holds as of any idle member, and the ladder goes on.
 */
export function backgroundWatched({ taken, now }: TaskMoment): boolean {
  return taken.some(
    (one) =>
      turnReadable(one) && agentHoldsBackground(one) && !now.still.has(one.id),
  );
}

/** GitHub's rate limit holds the read its next step rests on. */
function readLimited(moment: TaskMoment): boolean {
  return eventOf(moment) === undefined
    ? moment.now.readsHeld !== undefined
    : moment.reread?.limited === true;
}

/** Whether something of it is due to the leader whatever the mode: the person's answer or words, or a turn about it. */
function givenInEveryMode(moment: TaskMoment): boolean {
  return (
    moment.answers.length > 0 ||
    (moment.words.length > 0 && heldByNone(moment)) ||
    moment.leaderTurn !== undefined
  );
}

/**
 * Its failure `failed` as every line about it reads it: `held` when it is a
 * leader turn the mode keeps from being tried again — sent before the
 * turn-off, never taken —, which is told again on the turn-on.
 */
export function asShown(
  moment: TaskMoment,
  failed: FailedAct | undefined,
): FailureShown | undefined {
  return failed?.act === "leader_turn" &&
    offFor(moment.task, moment.now.off) &&
    !givenInEveryMode(moment)
    ? { ...failed, held: true }
    : failed;
}

/**
 * The failure it waits on: of one that is ending, its clean-up's; else the
 * one it shows (`shownFailure`). One whose time passed with nobody trying it
 * again explains no waiting: what stands then is read as if it had not
 * failed, and bounded as any step (`nextOf`).
 */
export function failureOf(moment: TaskMoment): FailureShown | undefined {
  const { task, now } = moment;
  return asShown(
    moment,
    stillFailing(
      isEnding(moment)
        ? failedAct(task.failedActs, "cleanup")
        : shownFailure(task.failedActs),
      now.at,
    ),
  );
}

/**
 * Whether `act`, which failed, is still something to do for it: the member's
 * question not answered, the event not settled, the task not ended.
 */
export function actStands(moment: TaskMoment, act: TaskAct): boolean {
  if (act === "cleanup") return isEnding(moment);
  // Ended: nothing of its work is done any more but its end.
  if (isEnding(moment)) return false;
  const { task, now, words, runs, rows, taken } = moment;
  const event = eventOf(moment);
  const rung = event && nextRung(event);
  // What only the mode's running gives: the person's words and answers go in
  // off too.
  const on = !offFor(task, now.off);
  switch (act) {
    case "words":
      return words.length > 0 && heldByNone(moment);
    case "send":
      return (
        runs.size > 0 ||
        (words.length > 0 && !heldByNone(moment)) ||
        (on && rung === "member")
      );
    case "leader_turn":
      return (
        givenInEveryMode(moment) ||
        // Off, one sent before the turn-off that nobody took is kept, and
        // tried again on (`asShown`: held).
        rows.some(lastRungFailed) ||
        (on &&
          (rung === "leader" ||
            rows.some((one) => {
              const { via, writer } = ROW_RULES[one.kind];
              return (
                writer === undefined &&
                (via === "screening" || via === "question") &&
                nextRung(one) === "leader"
              );
            })))
      );
    case "read":
      return on && (moment.reread !== undefined || !now.cardsReady);
    case "question":
      return on && taken.some((one) => one.question !== undefined);
    case "screening":
      return on && moment.escalations.some((one) => isScreened(one));
    case "wait_check":
      return on && taken.some(agentWatched);
  }
}

/** Its requests not given to the leader yet. */
export function requestsDue(moment: TaskMoment): readonly Row[] {
  return requestsOf(moment).filter((one) => !told(one));
}

/** Its requests the leader's turns did not settle: the person's now. */
export function exhausted(moment: TaskMoment): readonly Row[] {
  return requestsOf(moment).filter((one) => nextRung(one) === "master");
}

/** The person talks with its member directly (`TaskAgent.directTalk`). */
export function inDirectTalk(moment: TaskMoment): boolean {
  return talkedWith(moment.task).length > 0;
}

/** Words sent to a member that holds a task so reach it. */
export function isReached({ kind }: TaskHolder): boolean {
  return kind === "live" || kind === "resumable";
}

/** Words sent to its member reach it: now, or by resuming its session. */
export function memberReached(moment: TaskMoment): boolean {
  return isReached(holderOf(moment.task, moment.now));
}

/** No member holds it, nor can be resumed. */
export function heldByNone(moment: TaskMoment): boolean {
  return holderOf(moment.task, moment.now).kind === "none";
}

/** What of its own holds it, but for who holds it: its close, its member stopped, the plan, its cards. */
function ownHold(moment: TaskMoment): Hold | undefined {
  const { task, now, rows, taken, cards, workflow } = moment;
  const cleanup = cleanupHeld(task);
  if (cleanup !== undefined) return { kind: "cleanup", what: cleanup.what };
  const limit = limitAhead(rows, now.at);
  if (limit !== undefined)
    return {
      kind: "usage",
      cli: readUsageLimitMarks(limit.marks)?.cli ?? "?",
      ...(limit.until === undefined ? {} : { resetsAt: limit.until }),
    };
  const stopped = stoppedAmong(taken);
  if (stopped?.stop !== undefined)
    return {
      kind: "stopped",
      cli: stopped.profile.kind,
      why: stopped.stop.kind,
      ...(now.away && now.networkStops.has(stopped.id)
        ? { network: true as const }
        : {}),
    };
  if (now.plan.taskState(task.id) === "waiting") return { kind: "gated" };
  // A `waiting` workflow state with nothing recorded as waited on — no gate
  // before the task (that keeps it waiting above): not a hold ("Each step",
  // `is_waiting()`). DevHub raises `wait_unrecorded` to the leader, and the
  // loop still drives the task: its events and instructions reach its member,
  // resumed if need be.
  if (cards.kind === "blocked" && stateIn(workflow)?.work === "waiting")
    return undefined;
  return cardsHold(cards, () => unreadOn(moment.unreadFailure, now));
}

/**
 * What holds the task whatever the mode (`holdOf` but for that and the
 * network): what the loop's own conditions are read under, the mode only
 * stopping their telling. A terminal before anything else; a member not
 * followed last — nothing goes to it, so the task says so rather than
 * reading 放置.
 */
export function heldPastMode(moment: TaskMoment): Hold | undefined {
  const { kind } = holderOf(moment.task, moment.now);
  if (kind === "terminal") return { kind };
  return ownHold(moment) ?? (kind === "unfollowed" ? { kind } : undefined);
}

/**
 * What holds the task (`is_waiting()`), first that applies: a terminal; the
 * mode; this computer's network, where nothing else does, or what the network
 * itself does (its cards not read, its member stopped with it); else what of
 * its own does.
 */
export function holdOf(moment: TaskMoment): Hold | undefined {
  const held = heldPastMode(moment);
  if (held?.kind === "terminal") return held;
  if (isOff(moment)) return { kind: "off" };
  if (
    moment.now.away &&
    (held === undefined ||
      held.kind === "unread" ||
      (held.kind === "stopped" && held.network === true))
  )
    return { kind: "network" };
  return held;
}

/** Whether the loop leaves the task alone, saying nothing of it: off, or a terminal's. */
export function leftAlone(moment: TaskMoment): boolean {
  const hold = holdOf(moment)?.kind;
  return hold === "off" || hold === "terminal";
}

/** Its member asked while off: the question waits for the mode to come on, then goes to the leader. */
export function questionQueued(moment: TaskMoment): boolean {
  return memberOf(moment).asks.question && isOff(moment);
}

/**
 * Something of it is before the person: what stands on it (`forMaster`), or
 * its member's CLI asks them. A question asked in off is queued, not theirs
 * to answer yet; a permission prompt is theirs in every mode.
 */
export function beforePerson(
  moment: TaskMoment,
  { trying = false }: Supposing = {},
): boolean {
  const { asks } = memberOf(moment);
  return (
    (!isEnding(moment) &&
      (asks.prompt || (asks.question && !questionQueued(moment)))) ||
    awaitsMaster(
      forMaster(moment.task.id, moment.escalations, reportsOn(moment, trying)),
    )
  );
}

/**
 * Whether an escalation is open on it — the one predicate for it ("One
 * escalation per task"), whoever raised it: pending or a draft
 * (`escalatedOn`), its member's CLI waiting on the person (even before DevHub
 * raises it), or a report on it — but for one that it stands still
 * (`holdsNothing`): what stands still is tried on under that, and it goes
 * once the task moves. Wider than `beforePerson`: a draft and a screening
 * hold what is told, and nobody is asked for them.
 */
export function escalated(moment: TaskMoment): boolean {
  const { asks } = memberOf(moment);
  return (
    asks.prompt ||
    asks.question ||
    escalatedOn(moment.escalations) ||
    forMaster(moment.task.id, [], reportsOn(moment, true)).troubles.length > 0
  );
}

/** What a rule is asked under, beside the task as it stands. */
export interface Supposing {
  /**
   * As the pass goes on with it: past the reports that it stands still
   * (`reportsOn`), and past a re-read of its cards going on (what is due is
   * due meanwhile).
   */
  readonly trying?: boolean;
  /** The step it stands on and for how long, but for what the last pass counted. */
  readonly stood?: Stood | undefined;
}

/**
 * The reports that count for the task: every one, or, `trying` it on, but
 * for those that it stands still (`holdsNothing`).
 */
export function reportsOn(
  { task, troubles }: TaskMoment,
  trying: boolean,
): readonly Trouble[] {
  return trying
    ? troubles.filter((one) => !holdsNothing(one, task.id))
    : troubles;
}

/** Its escalation that is not before the person yet, and what brings it on. */
function escalationStep(moment: TaskMoment): NextStep | undefined {
  const one = unshownOf(moment.escalations);
  if (one === undefined) return undefined;
  if (isDraft(one)) return { kind: "draft" };
  // The screener's to read first; what it hands on is the leader's to judge.
  return one.screener === undefined || moment.now.leader !== undefined
    ? { kind: "screening" }
    : { kind: "no_leader", screening: true };
}

/**
 * What the task waits on next, when nobody has it (docs/orchestrator.md,
 * "放置 is said with what acts next"). Total: there is always an answer, and
 * every one ends — by itself, by DevHub's next pass, or, overdue, by the
 * person. The order is the pass's (`loopStep`): what it would do first. A
 * bound is on DevHub carrying a step out, never on an agent reacting to one.
 */
export function nextOf(
  moment: TaskMoment,
  { trying = false, stood = moment.stood }: Supposing = {},
): Due {
  const failed = failureOf(moment);
  const leader = moment.now.leader !== undefined;
  const limited = readLimited(moment);
  const retry = (one: FailureShown): Due => ({
    on: { kind: "retry", failed: one },
    overdue: needsPerson(one),
  });
  const step = (on: NextStep): Due => ({
    on,
    overdue:
      stood !== undefined &&
      stood.on === waitMarks(on) &&
      stood.ms >= stepRule(on).limit,
  });
  if (failed !== undefined && needsPerson(failed)) return retry(failed);
  if (moment.leaderTurn === "no_profile" && !isEnding(moment))
    return { on: { kind: "no_profile" }, overdue: true };
  if (failed !== undefined) return retry(failed);
  const found = ((): Due => {
    if (isEnding(moment)) return step({ kind: "closing" });
    if (moment.answers.length > 0)
      return step({ kind: leader ? "words" : "no_leader" });
    if (wordsDue(moment).length > 0) return step({ kind: "words" });
    const escalation = escalationStep(moment);
    if (escalation !== undefined) return step(escalation);
    if (moment.task.tracking === true) return step({ kind: "closing" });
    // Nothing is told of a task whose cards are not read.
    const hold = holdOf(moment);
    if (hold?.kind === "unread")
      return hold.on.kind === "retry"
        ? retry(hold.on.failed)
        : isStep(hold.on)
          ? step(hold.on)
          : { on: hold.on, overdue: false };
    const event = eventOf(moment);
    const rung = event && nextRung(event);
    if (event !== undefined && rung !== undefined) {
      if (limited) return step({ kind: "rate_limit" });
      if (rung === "leader" && !leader) return step({ kind: "no_leader" });
      return step({ kind: "tell", rung, event: event.kind });
    }
    if (mutedOf(moment) !== undefined)
      return { on: { kind: "muted" }, overdue: false };
    if (!moment.now.sessionsRead) return step({ kind: "sessions" });
    if (backgroundWatched(moment)) return step({ kind: "background" });
    if (!moment.factsRead)
      return step({ kind: limited ? "rate_limit" : "github" });
    return step({ kind: "pass" });
  })();
  // Before the person already, on another task: not told twice.
  return (found.overdue || found.on.kind === "pass") &&
    reportedElsewhere(moment, trying)
    ? { on: { kind: "reported" }, overdue: false }
    : found;
}

/** Whether a report about the task stands on another one. */
function reportedElsewhere(moment: TaskMoment, trying: boolean): boolean {
  const { task } = moment;
  return reportsOn(moment, trying).some(
    (one) =>
      !troubleOn(one, task.id) &&
      one.condition?.subject === taskSubject(task.id),
  );
}
