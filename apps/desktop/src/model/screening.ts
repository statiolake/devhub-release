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
import type { AgentId } from "./ids.js";

/** Who raised it: a task's member, the leader (or an outside caller), or DevHub. */
const RAISED_BY = ["member", "leader", "devhub"] as const;
export type RaisedBy = (typeof RAISED_BY)[number];

export function isRaisedBy(value: unknown): value is RaisedBy {
  return RAISED_BY.some((one) => one === value);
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

/** The check an Agent's report is put to; `released` once it went to the person. */
export interface Screening {
  readonly released?: {
    readonly at: number;
    /** `actorOf`, the screener (`SCREENER_BY`), or `devhub`. */
    readonly by: string;
    readonly reason: string;
  };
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

/** Who did something to a report, as it is kept: an Agent's id, or this for a caller that is no Agent. */
export const OUTSIDE_ACTOR = "outside";

/** `agentId`, or with none the outside caller, as a report keeps who did something to it. */
export function actorOf(agentId: AgentId | undefined): string {
  return agentId ?? OUTSIDE_ACTOR;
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
