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

/** The workflow's primary entry point (validated: exactly one). */
export function primaryEntryPoint(
  states: readonly WorkflowState[],
): WorkflowState | undefined {
  return states.find((state) => state.primary_entry_point === true);
}

export interface WorkflowPlacement {
  readonly lane: string | null;
  /** By `loginKey`, sorted: two placements are one where these are equal. */
  readonly assignees: readonly string[];
}

/** Where a card is, in words. */
export function placementWords({ lane, assignees }: WorkflowPlacement): string {
  return `レーン ${lane ?? "なし"}、担当者 ${listed(assignees)}`;
}

/** DevHub's one write of a workflow placement: a state's `entry`. */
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

/** Whether state `name` is one of several a card may be in. */
export function isAmbiguousWith(
  reading: WorkflowReading,
  name: string,
): boolean {
  return (
    reading.kind === "ambiguous" &&
    reading.candidates.some((one) => one.name === name)
  );
}

/** The one state a card is read in; undefined: in none, in several, or not read. */
export function stateIn<S>(
  reading:
    | { readonly kind: "matched"; readonly state: S }
    | { readonly kind: "ambiguous" | "unmatched" | "notRead" }
    | undefined,
): S | undefined {
  return reading?.kind === "matched" ? reading.state : undefined;
}

/** Whether a step is approved now; undefined: not known yet. */
export type StepApproval = (step: string) => boolean | undefined;

/** A step of a workflow not proceeded yet, and the move it gates. */
export interface PendingStep {
  readonly step: string;
  /** `enter`: into `state` (its `approval`); `leave`: out of `state`, where the task is (its `exit_approval`). */
  readonly gates: "enter" | "leave";
  readonly state: string;
}

/** How `task done` closes the task in `state` with nobody asked; undefined: the master confirms it, or it is not done there. */
export function doneUnasked({
  done,
}: WorkflowState): Exclude<DoneMode, "confirm"> | undefined {
  return done === "confirm" ? undefined : done;
}

/** Whether nothing is asked of a task in `state` for now: its work is put off, or paused. */
export function isQuiet({ work }: WorkflowState): boolean {
  return work === "deferred" || work === "paused";
}

/** `step` while it is still to be approved: a state's `approval` before a task enters it, its `exit_approval` before one leaves. */
function heldBy(
  step: string | undefined,
  approved: StepApproval,
): string | undefined {
  return step !== undefined && approved(step) !== true ? step : undefined;
}

/**
 * The step a move of the task into state `to` waits for: the entry of `to`,
 * else the exit of the state it is read in. Undefined: no approval holds it.
 */
export function moveHeldBy(
  states: readonly WorkflowState[],
  reading: WorkflowReading,
  approved: StepApproval,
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
 * The steps of a task's workflow it may not pass yet, as its reading and
 * its approvals (`approved`) stand now: each
 * state's `approval` not proceeded (entering it), and the `exit_approval`
 * of the state the task is in, not proceeded (leaving it). A step leaving a
 * state the task is not in gates nothing now. Empty: every step proceeded,
 * or none; nothing while the reading is not known.
 */
export function pendingSteps(
  states: readonly WorkflowState[],
  reading: WorkflowReading,
  approved: StepApproval,
): readonly PendingStep[] {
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
 * (docs/orchestrator.md, "Guarded moves"): into a state with an
 * `approval` whose step is not proceeded (`enter`), or out of the state
 * the task was last read in, whose `exit_approval` is not proceeded
 * (`leave`).
 */
export type WorkflowBreach =
  | {
      readonly kind: "enter";
      /** The gated state the facts match but for its approval. */
      readonly state: WorkflowState;
      readonly step: string;
    }
  | {
      readonly kind: "leave";
      /** The state left. */
      readonly state: WorkflowState;
      readonly step: string;
    };

/**
 * Whether the facts read now breach a guard of the workflow, against
 * `from` — the state the task was last read in without a breach (its
 * name; undefined: none recorded). Undecided readings (facts not read, an
 * approval not known) breach nothing. A move into a gated state is one
 * only while no other state matches (two states in one lane, before and
 * after a step, are a choice of the approval, never a breach).
 */
export function workflowBreach(
  states: readonly WorkflowState[],
  facts: WorkflowFacts,
  approved: StepApproval,
  from: string | undefined,
  reading: WorkflowReading = readWorkflow(states, facts, approved),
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

/** Read the current state, leaving choices and incomplete readings explicit. */
export function readWorkflow(
  states: readonly WorkflowState[],
  facts: WorkflowFacts,
  /**
   * Whether a step is approved (`approval`); undefined: not known yet.
   */
  approved: StepApproval = () => false,
): WorkflowReading {
  const found: WorkflowState[] = [];
  for (const state of states) {
    if (state.when.length === 0) continue;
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
      (one) =>
        one.when.length === 0 && heldBy(one.approval, approved) === undefined,
    );
  if (state !== undefined) return { kind: "matched", state };
  return { kind: "unmatched" };
}

/** Entry points whose declared changes suffice to match the requested state. */
export function workflowEntries(
  states: readonly WorkflowState[],
  facts: WorkflowFacts,
  approved: StepApproval = () => false,
): readonly (WorkflowState & { readonly entry: WorkflowEntry })[] {
  return states.flatMap((state) => {
    const entry = state.entry;
    if (entry === undefined || facts["issue.state"] !== "open") return [];
    // Its entry requires its approval.
    if (heldBy(state.approval, approved) !== undefined) return [];
    const after: WorkflowFacts = {
      ...facts,
      ...(entry.lane === undefined ? {} : { "issue.lane": entry.lane }),
      ...(entry.assign_to_me === true
        ? {
            "issue.assigned": true,
            "issue.assigned_to_me": true,
            // The viewer's login is not known here, so who is assigned
            // after the write is not: a state entered by assign_to_me
            // says issue.assigned_to_me, not a login.
            "issue.assignees": undefined,
          }
        : {}),
    };
    const applied = stateIn(readWorkflow(states, after, approved));
    return applied?.name === state.name ? [{ ...state, entry }] : [];
  });
}

/**
 * The states a task its workflow has settled in none can be settled in: those
 * its `reading` fits, else those it can be entered in. None once settled.
 */
export function workflowCandidates(
  {
    states,
    facts,
    approved,
  }: {
    readonly states: readonly WorkflowState[];
    readonly facts: WorkflowFacts;
    readonly approved: StepApproval;
  },
  reading: WorkflowReading,
): readonly WorkflowState[] {
  if (reading.kind === "matched") return [];
  return reading.kind === "ambiguous"
    ? reading.candidates
    : workflowEntries(states, facts, approved);
}

function matches(
  condition: StateCondition,
  facts: WorkflowFacts,
  approved: StepApproval,
): boolean | undefined {
  if (condition.fact === APPROVED) {
    // Validated: `contains`, naming a step of the workflow.
    const held = approved(condition.contains ?? "");
    if (held === undefined) return undefined;
    return condition.not === true ? !held : held;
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
  return condition.not === true ? !matched : matched;
}
