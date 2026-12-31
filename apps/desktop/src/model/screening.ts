/**
 * The leader's check of what an Agent reported, before the person is told
 * (`docs/orchestrator.md`, "Screening: the screener, then the leader"): one
 * record for an escalation (`Escalation`) and a trouble (`Trouble`). What waits
 * on it differs between them (there too).
 */
import { isOneOf } from "./oneOf.js";
import { type AgentId, readId } from "./ids.js";
import { isRecord } from "./record.js";

/** `leader` is an outside caller too. */
const RAISED_BY = ["member", "leader", "devhub"] as const;
export type RaisedBy = (typeof RAISED_BY)[number];

export function isRaisedBy(value: unknown): value is RaisedBy {
  return isOneOf(RAISED_BY, value);
}

/**
 * `answer`: the leader settles it itself, with its words to who raised it.
 * `release`: it goes to the person as written.
 */
export const SCREEN_VERDICTS = ["answer", "release"] as const;

export type ScreenVerdict = (typeof SCREEN_VERDICTS)[number];

export type ScreenJudgement =
  | {
      readonly kind: "answer";
      readonly text: string;
      readonly reason: string;
    }
  | { readonly kind: "release"; readonly reason: string };

export interface ReportAct {
  readonly at: number;
  readonly by: ReportActor;
}

export interface ScreenRelease extends ReportAct {
  readonly reason: string;
}

/** `released` once it went to the person. */
export interface Screening {
  readonly released?: ScreenRelease;
}

/** What an escalation and a trouble both say of where they come from. */
export interface Reported {
  readonly origin: RaisedBy;
  /** Absent: an outside caller (`OUTSIDE_RAISER`), or DevHub. */
  readonly raisedBy?: AgentId;
  /** Absent: it goes to the person unchecked. */
  readonly screening?: Screening;
}

/**
 * Who may do something to a report without being an Agent. `screener`: it sent
 * the report straight to the person. `leader` and `person` are said by reports
 * kept before an Agent's id was.
 */
const NO_AGENT = ["outside", "screener", "devhub", "leader", "person"] as const;

export type ReportActor =
  | { readonly kind: "agent"; readonly agentId: AgentId }
  | { readonly kind: (typeof NO_AGENT)[number] };

/** Undefined: it names nobody. */
export function reportActorWritten(value: unknown): ReportActor | undefined {
  if (!isRecord(value)) return undefined;
  const { kind } = value;
  if (kind === "agent") {
    const agentId = readId<AgentId>(value["agentId"]);
    return agentId === undefined ? undefined : { kind, agentId };
  }
  return isOneOf(NO_AGENT, kind) ? { kind } : undefined;
}

export function actorOf(agentId: AgentId | undefined): ReportActor {
  return agentId === undefined
    ? { kind: "outside" }
    : { kind: "agent", agentId };
}

/** As a line for an Agent or the log names them. */
export function actorNamed(by: ReportActor): string {
  return by.kind === "agent" ? by.agentId : by.kind;
}

export const OUTSIDE_RAISER = "外部の呼び出し元";

export function raiserOf(one: Pick<Reported, "raisedBy">): string {
  return one.raisedBy ?? OUTSIDE_RAISER;
}

/**
 * Whether `one` was put to the leader's check and not released since. Whether
 * it still stands is its own state's.
 */
export function unreleased(one: Pick<Reported, "screening">): boolean {
  return one.screening !== undefined && one.screening.released === undefined;
}
