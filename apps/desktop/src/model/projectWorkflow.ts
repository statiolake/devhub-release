/**
 * What a Project's workflow (`configTables/workflows.ts`) comes to for a task:
 * the state its facts match, the moves its approvals hold, and where DevHub
 * may put it.
 *
 * Pure.
 */

import { listed } from "./cutText.js";
import {
  APPROVED,
  type DoneMode,
  type StateCondition,
  type WorkflowEntry,
  type WorkflowField,
  type WorkflowState,
} from "./configTables/workflows.js";

export function primaryEntryPoint(
  states: readonly WorkflowState[],
): WorkflowState | undefined {
  return states.find((state) => state.primary_entry_point === true);
}

export interface WorkflowPlacement {
  /** Null: in no lane. */
  readonly lane: string | null;
  /** Lower-cased (`loginKey`) and sorted: two placements are one where these are equal. */
  readonly assignees: readonly string[];
}

export function placementWords({ lane, assignees }: WorkflowPlacement): string {
  return `レーン ${lane ?? "なし"}、担当者 ${listed(assignees)}`;
}

export interface WorkflowPlacementChange {
  readonly entry: WorkflowEntry;
  readonly expected: WorkflowPlacement;
  readonly onProject: boolean;
}

export type WorkflowFacts = Readonly<
  Partial<Record<WorkflowField, string | boolean | readonly string[]>>
>;

export type WorkflowReading =
  | { readonly kind: "matched"; readonly state: WorkflowState }
  | {
      readonly kind: "ambiguous";
      readonly candidates: readonly WorkflowState[];
    }
  | { readonly kind: "unmatched" }
  | { readonly kind: "notRead" };

export function isAmbiguousWith(
  reading: WorkflowReading,
  name: string,
): boolean {
  return (
    reading.kind === "ambiguous" &&
    reading.candidates.some((one) => one.name === name)
  );
}

/** Undefined: in none, in several, or not read. */
export function stateIn(
  reading: WorkflowReading | undefined,
): WorkflowState | undefined {
  return reading?.kind === "matched" ? reading.state : undefined;
}

/** Undefined: not known yet. */
export type StepApproval = (step: string) => boolean | undefined;

export interface WorkflowAsked {
  readonly states: readonly WorkflowState[];
  readonly facts: WorkflowFacts;
  readonly approved: StepApproval;
}

/** `reading` is the facts' own, or the state chosen where they fit several. */
export interface WorkflowRead extends WorkflowAsked {
  readonly reading: WorkflowReading;
}

export interface PendingStep {
  readonly step: string;
  /**
   * `enter`: into `state`, by its `approval`; `leave`: out of `state`, where
   * the task is, by its `exit_approval`.
   */
  readonly gates: "enter" | "leave";
  readonly state: string;
}

/** Undefined: the master confirms it, or it is not done there. */
export function doneUnasked({
  done,
}: WorkflowState): Exclude<DoneMode, "confirm"> | undefined {
  return done === "confirm" ? undefined : done;
}

export function isQuiet({ work }: WorkflowState): boolean {
  return work === "deferred" || work === "paused";
}

/** `step` while it is still to be approved. */
function heldBy(
  step: string | undefined,
  approved: StepApproval,
): string | undefined {
  return step !== undefined && approved(step) !== true ? step : undefined;
}

/** The step a move of the task into state `to` waits for; undefined: none. */
export function moveHeldBy(
  { states, reading, approved }: Omit<WorkflowRead, "facts">,
  to: string,
): PendingStep | undefined {
  const next = states.find((state) => state.name === to);
  const entry = next && heldBy(next.approval, approved);
  if (entry !== undefined) return { step: entry, gates: "enter", state: to };
  if (reading.kind !== "matched" || reading.state.name === to) return undefined;
  const exit = heldBy(reading.state.exit_approval, approved);
  return exit === undefined
    ? undefined
    : { step: exit, gates: "leave", state: reading.state.name };
}

/**
 * The steps of a task's workflow it may not pass yet. A step leaving a state
 * the task is not in gates nothing now. Empty while the reading is not known.
 */
export function pendingSteps({
  states,
  reading,
  approved,
}: Omit<WorkflowRead, "facts">): readonly PendingStep[] {
  if (reading.kind === "notRead") return [];
  const here = stateIn(reading);
  const leaving = here && heldBy(here.exit_approval, approved);
  return [
    ...(here === undefined || leaving === undefined
      ? []
      : [{ step: leaving, gates: "leave" as const, state: here.name }]),
    ...states.flatMap((state) => {
      const step =
        state === here ? undefined : heldBy(state.approval, approved);
      return step === undefined
        ? []
        : [{ step, gates: "enter" as const, state: state.name }];
    }),
  ];
}

/**
 * A move on GitHub that a guard of the workflow forbids
 * (`docs/orchestrator.md`, "Guarded moves").
 */
export interface WorkflowBreach {
  readonly kind: PendingStep["gates"];
  /** The state entered, or the one left. */
  readonly state: WorkflowState;
  readonly step: string;
}

/**
 * `from`: the state the task was last read in without a breach; undefined: none
 * recorded. What is not read, or an approval not known, breaches nothing. Two
 * states in one lane, before and after a step, are a choice of the approval, so
 * a move into a gated state is a breach only while no other state matches.
 */
export function workflowBreach(
  { states, facts, approved, reading }: WorkflowRead,
  from: string | undefined,
): WorkflowBreach | undefined {
  if (reading.kind === "notRead") return undefined;
  const left =
    from === undefined ? undefined : states.find((one) => one.name === from);
  if (left?.exit_approval !== undefined) {
    const stays =
      reading.kind === "matched"
        ? reading.state.name === left.name
        : isAmbiguousWith(reading, left.name);
    if (!stays && approved(left.exit_approval) === false)
      return { kind: "leave", state: left, step: left.exit_approval };
  }
  if (reading.kind !== "unmatched") return undefined;
  for (const state of states) {
    if (state.approval === undefined || approved(state.approval) !== false)
      continue;
    if (
      state.when.every(
        (condition) => matches(condition, facts, approved) === true,
      )
    )
      return { kind: "enter", state, step: state.approval };
  }
  return undefined;
}

/** A state with no conditions is that of a card in none of the others. */
const isFallback = ({ when }: WorkflowState): boolean => when.length === 0;

export function readWorkflow({
  states,
  facts,
  approved,
}: WorkflowAsked): WorkflowReading {
  const found: WorkflowState[] = [];
  for (const state of states) {
    if (isFallback(state)) continue;
    const approval =
      state.approval === undefined ? true : approved(state.approval);
    if (approval === false) continue;
    const conditions = state.when.map((condition) =>
      matches(condition, facts, approved),
    );
    if (conditions.includes(false)) continue;
    if (conditions.includes(undefined) || approval === undefined)
      return { kind: "notRead" };
    found.push(state);
  }
  if (found.length > 1) return { kind: "ambiguous", candidates: found };
  const state =
    found[0] ??
    states.find(
      (one) => isFallback(one) && heldBy(one.approval, approved) === undefined,
    );
  if (state !== undefined) return { kind: "matched", state };
  return { kind: "unmatched" };
}

export function workflowEntries({
  states,
  facts,
  approved,
}: WorkflowAsked): readonly (WorkflowState & {
  readonly entry: WorkflowEntry;
})[] {
  return states.flatMap((state) => {
    const entry = state.entry;
    if (entry === undefined || facts["issue.state"] !== "open") return [];
    if (heldBy(state.approval, approved) !== undefined) return [];
    const after: WorkflowFacts = {
      ...facts,
      ...(entry.lane === undefined ? {} : { "issue.lane": entry.lane }),
      ...(entry.assign_to_me === true
        ? {
            "issue.assigned": true,
            "issue.assigned_to_me": true,
            // The viewer's login is not known here, so neither is who is
            // assigned after the write.
            "issue.assignees": undefined,
          }
        : {}),
    };
    const applied = stateIn(readWorkflow({ states, facts: after, approved }));
    return applied?.name === state.name ? [{ ...state, entry }] : [];
  });
}

/**
 * The states a task its workflow has settled in none can be settled in: those
 * its `reading` fits, else those it can be entered in.
 */
export function workflowCandidates(
  workflow: WorkflowAsked,
  reading: WorkflowReading,
): readonly WorkflowState[] {
  if (reading.kind === "matched") return [];
  return reading.kind === "ambiguous"
    ? reading.candidates
    : workflowEntries(workflow);
}

function matches(
  condition: StateCondition,
  facts: WorkflowFacts,
  approved: StepApproval,
): boolean | undefined {
  const asked = (holds: boolean) => holds !== (condition.not === true);
  if (condition.fact === APPROVED) {
    // A workflow is refused without `contains` here.
    const held = approved(condition.contains ?? "");
    if (held === undefined) return undefined;
    return asked(held);
  }
  const actual = facts[condition.fact];
  if (actual === undefined) return undefined;
  let matched: boolean;
  if (condition.starts_with !== undefined) {
    matched =
      typeof actual === "string" && actual.startsWith(condition.starts_with);
  } else if (condition.contains !== undefined) {
    matched = Array.isArray(actual) && actual.includes(condition.contains);
  } else {
    matched = actual === condition.equals;
  }
  return asked(matched);
}
