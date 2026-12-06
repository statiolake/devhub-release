import type { TomlValue } from "./tomlDocument.js";

const FIELDS = [
  "issue.state",
  "issue.lane",
  "issue.assigned",
  "issue.assigned_to_me",
  "pull.exists",
  "pull.state",
  "pull.base",
  "pull.head_branch",
  "pull.authored_by_me",
  "pull.review",
  "pull.checks",
  "pull.comments",
  "wait.met",
] as const;

type Field = (typeof FIELDS)[number];
type Value = string | boolean;
/**
 * The fact `approved`: the task's proceeded steps (docs/orchestrator.md,
 * "Workflows"). Not read from the facts but from the task's approvals
 * (`Approved`), so a state can say that a step is not proceeded yet
 * (`contains` with `not = true`).
 */
const APPROVED = "approved";
type Condition = {
  readonly fact: Field | typeof APPROVED;
  readonly equals?: Value;
  readonly starts_with?: string;
  readonly contains?: string;
  readonly not?: boolean;
};

const WORK_STATES = [
  "active",
  "waiting",
  "deferred",
  "paused",
  "complete",
] as const;
type WorkState = (typeof WORK_STATES)[number];

export interface WorkflowState {
  readonly name: string;
  readonly work: WorkState;
  readonly when: readonly Condition[];
  readonly instruction?: string;
  readonly entry?: WorkflowEntry;
  /**
   * Where work outside the workflow is put back in: exactly one state per
   * workflow, with an `entry` (docs/orchestrator.md, "Reading and
   * entering"). At DevHub's start every unmatched task is entered here.
   */
  readonly primary_entry_point?: true;
  /**
   * A task whose Issue matches this state is dropped by rule: DevHub stops
   * tracking it (`task drop`: its agents stopped, its worktrees cleaned),
   * logged and told to the main leader; GitHub is not touched
   * (docs/orchestrator.md, "Workflows"). Never with `entry` or
   * `primary_entry_point`: a state DevHub enters a task into is not one it
   * drops it from.
   */
  readonly drop?: true;
  /**
   * The step the person must let the task proceed to before it enters this
   * state (docs/orchestrator.md, "Workflows"): the state matches only while
   * the step is proceeded (`Approved`) — recorded by 「すすめてよい」 on the
   * member's `proceed` for it, kept while the task stays in a state of the
   * step, consumed when it leaves. The gate is on entering, never on
   * staying.
   */
  readonly approval?: string;
  /**
   * `task done` is allowed here (docs/orchestrator.md, "Completion"): the
   * work may be declared done in this state; in every other state of the
   * workflow it is refused.
   */
  readonly done_allowed?: true;
}

/** `requires_review` on a state: gone, said by name with what replaces it. */
export const REQUIRES_REVIEW_GONE =
  'requires_review is gone: the person\'s approval is a step of the workflow now. Write approval = "<step>" on the state the task may be in only once the person approved that step (the state after the review), and delete requires_review (docs/orchestrator.md, "Workflows")';

/** `report.accepted` in a `when`: gone, said by name with what replaces it. */
export const REPORT_ACCEPTED_GONE =
  'report.accepted is gone: a state that needs the person\'s approval says so itself with approval = "<step>" (it matches only once that step is approved for the task\'s current premise and pull request head). Delete this condition and write approval on the state (docs/orchestrator.md, "Workflows")';

/** The workflow's primary entry point (validated: exactly one). */
export function primaryEntryPoint(
  states: readonly WorkflowState[],
): WorkflowState | undefined {
  return states.find((state) => state.primary_entry_point === true);
}

export interface WorkflowEntry {
  readonly lane?: string;
  readonly assign_to_me?: true;
}

export interface WorkflowPlacement {
  readonly lane: string | null;
  readonly assignees: readonly string[];
}

export type WorkflowPlacementChange =
  | {
      readonly kind: "entry";
      readonly entry: WorkflowEntry;
      readonly expected: WorkflowPlacement;
      readonly onProject: boolean;
    }
  | {
      readonly kind: "restore";
      readonly expected: WorkflowPlacement;
      readonly start: WorkflowPlacement;
    };

export type ProjectWorkflows = Readonly<
  Record<string, readonly WorkflowState[]>
>;
export type WorkflowFacts = Readonly<
  Partial<Record<Field, Value | readonly string[]>>
>;

export type WorkflowReading =
  | { readonly kind: "matched"; readonly state: WorkflowState }
  | {
      readonly kind: "ambiguous";
      readonly candidates: readonly WorkflowState[];
    }
  | { readonly kind: "unmatched" }
  | { readonly kind: "notRead" };

/** Whether a step is approved now; undefined: not known yet. */
export type Approved = (step: string) => boolean | undefined;

/** Read the current state, leaving choices and incomplete readings explicit. */
export function readWorkflow(
  states: readonly WorkflowState[],
  facts: WorkflowFacts,
  /**
   * Whether a step is approved for the task's current premise
   * (`approval`); undefined: not known yet (the head not read).
   */
  approved: Approved = () => false,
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
        one.when.length === 0 &&
        (one.approval === undefined || approved(one.approval) === true),
    );
  if (state !== undefined) return { kind: "matched", state };
  return { kind: "unmatched" };
}

/** Entry points whose declared changes suffice to match the requested state. */
export function workflowEntries(
  states: readonly WorkflowState[],
  facts: WorkflowFacts,
  approved: Approved = () => false,
): readonly (WorkflowState & { readonly entry: WorkflowEntry })[] {
  return states.flatMap((state) => {
    const entry = state.entry;
    if (entry === undefined || facts["issue.state"] !== "open") return [];
    // Its entry requires its approval.
    if (state.approval !== undefined && approved(state.approval) !== true)
      return [];
    if (
      facts["issue.assigned"] === true &&
      facts["issue.assigned_to_me"] === false
    )
      return [];
    const after: WorkflowFacts = {
      ...facts,
      ...(entry.lane === undefined ? {} : { "issue.lane": entry.lane }),
      ...(entry.assign_to_me === true
        ? { "issue.assigned": true, "issue.assigned_to_me": true }
        : {}),
    };
    const applied = readWorkflow(states, after, approved);
    return applied.kind === "matched" && applied.state.name === state.name
      ? [{ ...state, entry }]
      : [];
  });
}
function matches(
  condition: Condition,
  facts: WorkflowFacts,
  approved: Approved,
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

function table(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse the workflow tables, reporting an invalid field by its settings path. */
export function parseProjectWorkflows(
  value: unknown,
  /** `hint`: what to write instead, for a key or fact refused by name. */
  fail: (path: string, hint?: string) => never,
): ProjectWorkflows {
  if (!table(value)) return fail("");
  return Object.fromEntries(
    Object.entries(value).map(([project, entries]) => {
      if (!Array.isArray(entries) || entries.length === 0) return fail(project);
      const names = new Set<string>();
      const states = entries.map((entry: unknown, index): WorkflowState => {
        const path = `${project}[${String(index)}]`;
        if (!table(entry)) return fail(path);
        for (const key of Object.keys(entry))
          if (
            ![
              "name",
              "work",
              "when",
              "instruction",
              "entry",
              "primary_entry_point",
              "drop",
              "approval",
              "done_allowed",
            ].includes(key)
          )
            return fail(
              `${path}.${key}`,
              key === "requires_review" ? REQUIRES_REVIEW_GONE : undefined,
            );
        const { name, work, when, instruction } = entry;
        if (typeof name !== "string" || name.trim() === "" || names.has(name))
          return fail(`${path}.name`);
        names.add(name);
        const workState = WORK_STATES.find((one) => one === work);
        if (workState === undefined) return fail(`${path}.work`);
        if (
          !Array.isArray(when) ||
          (when.length === 0 && index < entries.length - 1)
        )
          return fail(`${path}.when`);
        if (instruction !== undefined && typeof instruction !== "string")
          return fail(`${path}.instruction`);
        const entryPoint =
          entry["entry"] === undefined
            ? undefined
            : readEntry(entry["entry"], `${path}.entry`, fail);
        if (
          entryPoint !== undefined &&
          (when.length === 0 || workState === "complete")
        )
          return fail(`${path}.entry`);
        const primary = entry["primary_entry_point"];
        // The primary entry point is entered by DevHub: it needs an entry.
        if (
          primary !== undefined &&
          (primary !== true || entryPoint === undefined)
        )
          return fail(`${path}.primary_entry_point`);
        const drop = entry["drop"];
        if (
          drop !== undefined &&
          (drop !== true || entryPoint !== undefined || primary !== undefined)
        )
          return fail(`${path}.drop`);
        const approval = entry["approval"];
        // Never on the primary entry point: work outside the workflow is
        // put back there unconditionally. Nor on a state DevHub drops by.
        if (
          approval !== undefined &&
          (typeof approval !== "string" ||
            approval.trim() === "" ||
            primary !== undefined ||
            drop !== undefined)
        )
          return fail(`${path}.approval`);
        const doneAllowed = entry["done_allowed"];
        if (doneAllowed !== undefined && doneAllowed !== true)
          return fail(`${path}.done_allowed`);
        return {
          name,
          work: workState,
          when: when.map((condition: unknown, ordinal) =>
            readCondition(condition, `${path}.when[${String(ordinal)}]`, fail),
          ),
          ...(instruction === undefined ? {} : { instruction }),
          ...(entryPoint === undefined ? {} : { entry: entryPoint }),
          ...(primary === true ? { primary_entry_point: true as const } : {}),
          ...(drop === true ? { drop: true as const } : {}),
          ...(approval === undefined ? {} : { approval }),
          ...(doneAllowed === true ? { done_allowed: true as const } : {}),
        };
      });
      // `approved` names a step of this workflow: some state's approval.
      const steps = new Set(states.map((state) => state.approval));
      states.forEach((state, index) =>
        state.when.forEach((condition, ordinal) => {
          if (
            condition.fact === APPROVED &&
            !steps.has(condition.contains ?? "")
          )
            fail(
              `${project}[${String(index)}].when[${String(ordinal)}].contains`,
              `"${condition.contains ?? ""}" is not a step of this workflow: approved names the approval = "<step>" of one of its states`,
            );
        }),
      );
      // Exactly one primary entry point per workflow.
      if (
        states.filter((state) => state.primary_entry_point === true).length !==
        1
      )
        return fail(`${project}.primary_entry_point`);
      return [project, states] as const;
    }),
  );
}

function readEntry(
  value: unknown,
  path: string,
  fail: (path: string) => never,
): WorkflowEntry {
  if (!table(value)) return fail(path);
  const { lane, assign_to_me: assign } = value;
  if (
    Object.keys(value).some((key) => !["lane", "assign_to_me"].includes(key)) ||
    (lane !== undefined && (typeof lane !== "string" || lane.trim() === "")) ||
    (assign !== undefined && assign !== true) ||
    (lane === undefined && assign === undefined)
  )
    return fail(path);
  return {
    ...(lane === undefined ? {} : { lane }),
    ...(assign === undefined ? {} : { assign_to_me: assign }),
  };
}

function readCondition(
  value: unknown,
  path: string,
  fail: (path: string, hint?: string) => never,
): Condition {
  if (!table(value)) return fail(path);
  for (const key of Object.keys(value))
    if (!["fact", "equals", "starts_with", "contains", "not"].includes(key))
      return fail(`${path}.${key}`);
  if (value["fact"] === "report.accepted")
    return fail(`${path}.fact`, REPORT_ACCEPTED_GONE);
  const fact =
    value["fact"] === APPROVED
      ? APPROVED
      : FIELDS.find((one) => one === value["fact"]);
  if (fact === undefined) return fail(`${path}.fact`);
  const { equals, starts_with: startsWith, contains, not } = value;
  if (not !== undefined && typeof not !== "boolean") return fail(`${path}.not`);
  const operators = [equals, startsWith, contains].filter(
    (one) => one !== undefined,
  );
  if (operators.length !== 1) return fail(path);
  const booleanFact = [
    "issue.assigned",
    "issue.assigned_to_me",
    "pull.exists",
    "pull.authored_by_me",
  ].includes(fact);
  if (fact === "pull.comments" || fact === "wait.met" || fact === APPROVED) {
    if (typeof contains !== "string" || contains.trim() === "")
      return fail(path);
    return { fact, contains, ...(not === undefined ? {} : { not }) };
  }
  if (typeof startsWith === "string" && startsWith.length > 0 && !booleanFact)
    return {
      fact,
      starts_with: startsWith,
      ...(not === undefined ? {} : { not }),
    };
  if (booleanFact ? typeof equals !== "boolean" : typeof equals !== "string")
    return fail(path);
  return {
    fact,
    equals: equals as Value,
    ...(not === undefined ? {} : { not }),
  };
}

export function projectWorkflowsDocument(
  workflows: ProjectWorkflows,
): TomlValue {
  return Object.fromEntries(
    Object.entries(workflows).map(([key, states]) => [
      key,
      states.map(({ entry, ...state }) => ({
        ...state,
        when: state.when.map((one) => ({ ...one })),
        ...(entry === undefined ? {} : { entry: { ...entry } }),
      })),
    ]),
  );
}
