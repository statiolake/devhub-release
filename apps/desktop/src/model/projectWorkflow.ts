import { OBSERVED_KINDS, type StandingKind } from "./standing.js";
import type { TomlValue } from "./tomlDocument.js";

const FIELDS = [
  "issue.state",
  "issue.lane",
  "issue.assigned",
  "issue.assigned_to_me",
  "issue.assignees",
  "pull.exists",
  "pull.state",
  "pull.base",
  "pull.head_branch",
  "pull.authored_by_me",
  "pull.review",
  "pull.checks",
  "pull.comments",
  "wait.met",
  "cards.all_closed",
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

const WORK_STATES = ["active", "waiting", "deferred", "paused"] as const;
type WorkState = (typeof WORK_STATES)[number];

/**
 * How a task is done in a state (docs/orchestrator.md, "Workflows"):
 * `confirm` — `task done` raises the `done` escalation, the master's
 * 「完了」 closes the task; `self` — `task done` closes it at once, as
 * 「完了」 would; `auto` — DevHub closes it by rule as soon as it is read
 * in the state (the completion evaluator), `task done` there closing it
 * at once too. Absent: `task done` is refused there.
 */
const DONE_MODES = ["confirm", "self", "auto"] as const;
export type DoneMode = (typeof DONE_MODES)[number];

export interface WorkflowState {
  readonly name: string;
  /**
   * What the member does in the state. Absent exactly on a
   * `done = "auto"` state: nobody works there, DevHub closes the task.
   */
  readonly work?: WorkState;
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
   * member's escalation for it (`--step`, an `approval`), kept while the task stays in a state of the
   * step, consumed when it leaves. The gate is on entering, never on
   * staying.
   */
  readonly approval?: string;
  /**
   * The step the person must let the task proceed to before it leaves this
   * state (docs/orchestrator.md, "Workflows"): read in the state, the task
   * may be read in another only while the step is proceeded; a move out
   * without it is said, never written back (`workflowBreach`). The proceed is in
   * use while the task is in the state, and consumed when it leaves.
   */
  readonly exit_approval?: string;
  /**
   * How the task is done here (`DoneMode`; docs/orchestrator.md,
   * "Completion"). Absent: `task done` is refused in this state.
   */
  readonly done?: DoneMode;
  /**
   * The task's events DevHub observes on its cards (`OBSERVED_KINDS`:
   * `ci_failing`, `review_comments`, …) that are not said while the task
   * is in this state (docs/orchestrator.md, "Workflows"): read by the one
   * reading of a task's observations (`readInvariant`), so a muted event
   * is told to nobody, and is said again once the task is read in a state
   * that does not mute it, if it still holds.
   */
  readonly mute?: readonly StandingKind[];
}

/** What `mute` takes, said when it is refused. */
const MUTE_RULE = `mute には、タスクのカードで見るイベントを重複なく並べます: ${[...OBSERVED_KINDS].join(", ")}`;

/** `work = "complete"`: gone, said by name with what replaces it. */
export const WORK_COMPLETE_GONE =
  'work = "complete" はなくなりました: 代わりに done = "auto" と書き (work はなし。タスクがその状態に入るとすぐ DevHub が閉じます)、complete がほかに待っていたもの (タスクの Issue とすべての PR が閉じたかマージ済み) のために、when に { fact = "cards.all_closed", equals = true } を足してください (docs/orchestrator.md「Workflows」)。';

/** `done_allowed`: gone, said by name with what replaces it. */
export const DONE_ALLOWED_GONE =
  'done_allowed はなくなりました: done_allowed = true なら done = "confirm" (task done がマスターに聞く)、done_allowed = true と done_confirm = false なら done = "self" (task done ですぐ閉じる) と書き、done_allowed を消してください (docs/orchestrator.md「Workflows」)。';

/** `done_confirm`: gone, said by name with what replaces it. */
export const DONE_CONFIRM_GONE =
  'done_confirm はなくなりました: done_allowed = true と done_confirm = false なら done = "self" (task done ですぐ閉じる)、done_confirm = true なら done = "confirm" と書き、done_allowed と done_confirm を消してください (docs/orchestrator.md「Workflows」)。';

/** What `done` takes, said when it is refused. */
const DONE_RULE =
  'done には "confirm" (task done がマスターに聞く)、"self" (task done ですぐ閉じる)、"auto" (タスクがこの状態に入るとすぐ DevHub が閉じる) のどれかを書きます';

/** `requires_review` on a state: gone, said by name with what replaces it. */
export const REQUIRES_REVIEW_GONE =
  'requires_review はなくなりました: マスターの承認はワークフローの工程になりました。マスターがその工程を承認してから入れる状態 (レビューのあとの状態) に approval = "<step>" と書き、requires_review を消してください (docs/orchestrator.md「Workflows」)。';

/** `report.accepted` in a `when`: gone, said by name with what replaces it. */
export const REPORT_ACCEPTED_GONE =
  'report.accepted はなくなりました: マスターの承認が要る状態は approval = "<step>" で自分でそう言います (タスクの今の前提と PR の head についてその工程が承認されてから当てはまる)。この条件を消し、状態に approval を書いてください (docs/orchestrator.md「Workflows」)。';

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

/** DevHub's one write of a workflow placement: a state's `entry`. */
export interface WorkflowPlacementChange {
  readonly entry: WorkflowEntry;
  readonly expected: WorkflowPlacement;
  readonly onProject: boolean;
}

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

/** The steps a state names: its `approval` and its `exit_approval`. */
export function stateSteps(state: WorkflowState): readonly string[] {
  return [state.approval, state.exit_approval].filter(
    (one): one is string => one !== undefined,
  );
}

/** Every step a workflow names (`stateSteps` of each state), once each. */
export function workflowSteps(
  states: readonly WorkflowState[],
): readonly string[] {
  return [...new Set(states.flatMap(stateSteps))];
}

/** A step of a workflow not proceeded yet, and the move it gates. */
export interface PendingStep {
  readonly step: string;
  /** `enter`: into `state` (its `approval`); `leave`: out of `state`, where the task is (its `exit_approval`). */
  readonly gates: "enter" | "leave";
  readonly state: string;
}

/**
 * The steps of a task's workflow it may not pass yet, as its reading and
 * its approvals (`approved`) stand now (statiolake/project-items#349): each
 * state's `approval` not proceeded (entering it), and the `exit_approval`
 * of the state the task is in, not proceeded (leaving it). A step leaving a
 * state the task is not in gates nothing now. Empty: every step proceeded,
 * or none; nothing while the reading is not known.
 */
export function pendingSteps(
  states: readonly WorkflowState[],
  reading: WorkflowReading,
  approved: Approved,
): readonly PendingStep[] {
  if (reading.kind === "notRead") return [];
  const here = reading.kind === "matched" ? reading.state : undefined;
  return [
    ...(here?.exit_approval !== undefined &&
    approved(here.exit_approval) !== true
      ? [
          {
            step: here.exit_approval,
            gates: "leave" as const,
            state: here.name,
          },
        ]
      : []),
    ...states.flatMap((state) =>
      state.approval !== undefined &&
      state !== here &&
      approved(state.approval) !== true
        ? [{ step: state.approval, gates: "enter" as const, state: state.name }]
        : [],
    ),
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
  approved: Approved,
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
        : reading.kind === "ambiguous" &&
          reading.candidates.some((one) => one.name === left.name);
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
              "exit_approval",
              "done",
              "mute",
            ].includes(key)
          )
            return fail(
              `${path}.${key}`,
              key === "requires_review"
                ? REQUIRES_REVIEW_GONE
                : key === "done_allowed"
                  ? DONE_ALLOWED_GONE
                  : key === "done_confirm"
                    ? DONE_CONFIRM_GONE
                    : undefined,
            );
        const { name, work, when, instruction } = entry;
        if (typeof name !== "string" || name.trim() === "" || names.has(name))
          return fail(`${path}.name`);
        names.add(name);
        if (work === "complete")
          return fail(`${path}.work`, WORK_COMPLETE_GONE);
        const done = entry["done"];
        const doneMode = DONE_MODES.find((one) => one === done);
        if (done !== undefined && doneMode === undefined)
          return fail(
            `${path}.done`,
            `${DONE_RULE}。状態「${name}」には ${JSON.stringify(done)} と書かれています`,
          );
        const auto = doneMode === "auto";
        // A done = "auto" state is not worked in: the task closes there.
        if (auto && work !== undefined)
          return fail(
            `${path}.work`,
            `状態「${name}」は done = "auto" です: タスクが入るとすぐ DevHub が閉じるので、そこで作業する者はいません。work を消してください`,
          );
        const workState = WORK_STATES.find((one) => one === work);
        if (!auto && workState === undefined) return fail(`${path}.work`);
        if (
          !Array.isArray(when) ||
          (when.length === 0 && index < entries.length - 1)
        )
          return fail(`${path}.when`);
        // Closing by rule is said by the state's own conditions, never by
        // "whatever else matches": a catch-all would close every task the
        // other states miss.
        if (auto && when.length === 0)
          return fail(
            `${path}.done`,
            `状態「${name}」は done = "auto" で条件がありません: ほかのどの状態にも当てはまらないタスクをすべて閉じてしまいます。作業が終わる条件を when に書いてください (例: { fact = "cards.all_closed", equals = true })`,
          );
        if (instruction !== undefined && typeof instruction !== "string")
          return fail(`${path}.instruction`);
        const entryPoint =
          entry["entry"] === undefined
            ? undefined
            : readEntry(entry["entry"], `${path}.entry`, fail);
        // DevHub enters a task into a state to put work back in; entering
        // one that closes it would close the work instead.
        if (entryPoint !== undefined && (when.length === 0 || auto))
          return fail(
            `${path}.entry`,
            auto
              ? `状態「${name}」は done = "auto" です: タスクを入れると閉じてしまいます。DevHub が入れるのは作業が続く状態だけです`
              : undefined,
          );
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
        // Dropped or closed by rule: one state does one.
        if (drop !== undefined && auto)
          return fail(
            `${path}.done`,
            `状態「${name}」は drop = true で done = "auto" です: DevHub がそこでタスクを外しつつ完了として閉じることになります。どちらか一方にしてください`,
          );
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
        const exitApproval = entry["exit_approval"];
        // Never on a state the task does not stay in: DevHub closes it
        // there (done = "auto") or drops it (drop).
        if (
          exitApproval !== undefined &&
          (typeof exitApproval !== "string" ||
            exitApproval.trim() === "" ||
            auto ||
            drop !== undefined)
        )
          return fail(`${path}.exit_approval`);
        const mute = entry["mute"];
        if (
          mute !== undefined &&
          (!Array.isArray(mute) ||
            mute.length === 0 ||
            new Set(mute).size !== mute.length ||
            !mute.every(
              (one): one is StandingKind =>
                typeof one === "string" &&
                (OBSERVED_KINDS as ReadonlySet<string>).has(one),
            ))
        )
          return fail(
            `${path}.mute`,
            `${MUTE_RULE}; the state 「${name}」 has ${JSON.stringify(mute)}`,
          );
        return {
          name,
          ...(workState === undefined ? {} : { work: workState }),
          when: when.map((condition: unknown, ordinal) =>
            readCondition(condition, `${path}.when[${String(ordinal)}]`, fail),
          ),
          ...(instruction === undefined ? {} : { instruction }),
          ...(entryPoint === undefined ? {} : { entry: entryPoint }),
          ...(primary === true ? { primary_entry_point: true as const } : {}),
          ...(drop === true ? { drop: true as const } : {}),
          ...(approval === undefined ? {} : { approval }),
          ...(exitApproval === undefined
            ? {}
            : { exit_approval: exitApproval }),
          ...(doneMode === undefined ? {} : { done: doneMode }),
          ...(mute === undefined ? {} : { mute: mute as StandingKind[] }),
        };
      });
      // `approved` names a step of this workflow: some state's approval
      // or exit_approval.
      const steps = new Set(workflowSteps(states));
      states.forEach((state, index) =>
        state.when.forEach((condition, ordinal) => {
          if (
            condition.fact === APPROVED &&
            !steps.has(condition.contains ?? "")
          )
            fail(
              `${project}[${String(index)}].when[${String(ordinal)}].contains`,
              `"${condition.contains ?? ""}" はこのワークフローの工程ではありません: approved には、どれかの状態の approval = "<step>" か exit_approval = "<step>" を書きます`,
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
    "cards.all_closed",
  ].includes(fact);
  if (
    fact === "issue.assignees" ||
    fact === "pull.comments" ||
    fact === "wait.met" ||
    fact === APPROVED
  ) {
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
      states.map(({ entry, mute, ...state }) => ({
        ...state,
        when: state.when.map((one) => ({ ...one })),
        ...(mute === undefined ? {} : { mute: [...mute] }),
        ...(entry === undefined ? {} : { entry: { ...entry } }),
      })),
    ]),
  );
}
