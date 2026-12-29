/**
 * The leader's check of what an Agent reported, before the person is told
 * (`docs/orchestrator.md`, "Screening: the screener, then the leader"): one
 * record for an escalation (`Escalation`) and a trouble (`Trouble`), judged
 * by one pair of verdicts (`escalation screen`, `trouble screen`): `answer`,
 * the leader settles it itself with its words to who raised it; `release`, it
 * goes to the person as written.
 *
 * What differs is not the check but what waits on it. An escalation is a
 * question: it stands before nobody until it is released, for as long as
 * that takes. A trouble says that DevHub is wrong: it stands at once, a
 * blocking one holding its task, only the person's alert waiting, and no
 * longer than `TROUBLE_SCREENING_MS`, since the leader works through the very
 * thing the report may be about.
 *
 * Pure.
 */
import { isOneOf } from "./oneOf.js";
import { agentIdWritten } from "./ids.js";
import type { AgentId } from "./ids.js";

/** Who raised it: a task's member, the leader (or an outside caller), or DevHub. */
const RAISED_BY = ["member", "leader", "devhub"] as const;
export type RaisedBy = (typeof RAISED_BY)[number];

export function isRaisedBy(value: unknown): value is RaisedBy {
  return isOneOf(RAISED_BY, value);
}

/** The verdicts of the leader's check. */
export const SCREEN_VERDICTS = ["answer", "release"] as const;

export type ScreenVerdict = (typeof SCREEN_VERDICTS)[number];

/** A verdict as it is given, and why; an answer with the leader's words to who raised it. */
export type ScreenJudgement =
  | {
      readonly verdict: "answer";
      readonly text: string;
      readonly reason: string;
    }
  | { readonly verdict: "release"; readonly reason: string };

/** Something done to a report: when, and by whom. */
export interface ReportAct {
  readonly at: number;
  readonly by: ReportActor;
}

/** A report let through its check to the person: by whom, why. */
export interface ScreenRelease extends ReportAct {
  readonly reason: string;
}

/** The check an Agent's report is put to; `released` once it went to the person. */
export interface Screening {
  readonly released?: ScreenRelease;
}

/** What an escalation and a trouble both say of where they come from. */
export interface Reported {
  readonly origin: RaisedBy;
  /**
   * The Agent that raised it. Absent: an outside caller (`OUTSIDE_RAISER`), or
   * DevHub.
   */
  readonly raisedBy?: AgentId;
  /** Absent: it goes to the person unchecked. */
  readonly screening?: Screening;
}

/**
 * Who may do something to a report without being an Agent: `outside`, a
 * caller that is none; `screener`, the screener that sent it straight to the
 * person; DevHub; and `leader` and `person`, which reports kept before an
 * Agent's id was say.
 */
const NO_AGENT = ["outside", "screener", "devhub", "leader", "person"] as const;

/** Who did something to a report, as it is kept. */
export type ReportActor = AgentId | (typeof NO_AGENT)[number];

/** `value` as who did something to a report; undefined: it names nobody. */
export function reportActorWritten(value: unknown): ReportActor | undefined {
  return NO_AGENT.find((one) => one === value) ?? agentIdWritten(value);
}

/** `agentId`, or with none the outside caller, as a report keeps who did something to it. */
export function actorOf(agentId: AgentId | undefined): ReportActor {
  return agentId ?? "outside";
}

/** A caller that is no Agent, in words. */
export const OUTSIDE_RAISER = "外部の呼び出し元";

/** Who raised `one`, an Agent's id or, with none, the outside caller, as a message names it. */
export function raiserOf(one: Pick<Reported, "raisedBy">): string {
  return one.raisedBy ?? OUTSIDE_RAISER;
}

/** Whether `one` was put to the leader's check and not released since. Whether it still stands is its own state's. */
export function unreleased(one: Pick<Reported, "screening">): boolean {
  return one.screening !== undefined && one.screening.released === undefined;
}
