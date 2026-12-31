/**
 * The plan: the orchestrator's work as a directed acyclic graph of tasks and
 * gates (`docs/orchestrator.md`, "The plan").
 *
 * Pure: no clock (every reading is handed `now`), no I/O.
 */

import { STEP_UNDECIDED, PAUSE_IS_A_WAIT } from "./wait.js";
import { nextAfter } from "./clockTime.js";
import type { Brand } from "./brand.js";
import { type GateId, type TaskId, readId } from "./ids.js";
import { gateMark, type GateNumber, taskMark } from "./orchestrationNumbers.js";
import { isRecord } from "./record.js";
import type { DecoyName } from "./ruleCards.js";
import {
  GATE_CHECK_EVERY_MS,
  checkedGate,
  termsWords,
  type GateTerm,
  type Satisfier,
} from "./gateTerms.js";
import type { CardsState } from "./cardTree.js";
import type { GitHubItemId } from "./github.js";
import { Refusal } from "./refusal.js";
import { timeLength } from "./amounts.js";
import { overlap } from "./pathWithin.js";
import type { Task } from "./tasks.js";
import { MINUTE_MS, DAY_MS, HOUR_MS } from "./clock.js";
import { textLength, tooLongWords } from "./textLimits.js";

// --- the pieces ------------------------------------------------------------------

/**
 * A node of the plan: a task or a gate. In main there is one object for each
 * (`taskRef`, `gateRef`), so two are the same node where they are `===`, in a
 * `Map` and a `Set` too. A copy that crossed a wire or came from a file is
 * told by its `nodeKey`, or read with `readNodeRef`.
 */
export interface TaskRef {
  readonly kind: "task";
  readonly id: TaskId;
}
export interface GateRef {
  readonly kind: "gate";
  readonly id: GateId;
}
export type NodeRef = TaskRef | GateRef;

/** A node as one text, to look it up by where no object of its own is there. */
export type NodeKey = Brand<string, "NodeKey">;

export const nodeKey = ({ kind, id }: NodeRef): NodeKey =>
  `${kind} ${id}` as NodeKey;

/** An edge: `to` after `from`. */
export interface PlanEdge {
  readonly from: NodeRef;
  readonly to: NodeRef;
}

export const ESTIMATES = ["S", "M", "L"] as const;

export type Estimate = (typeof ESTIMATES)[number];

export const ESTIMATE_UNITS: Readonly<Record<Estimate, number>> = {
  S: 0.5,
  M: 1,
  L: 2,
};

export const ESTIMATE_UNIT_MS = 2 * HOUR_MS;

export const ESTIMATE_SIZES = `${Object.values(ESTIMATE_UNITS).join("、")} 単位`;
export const UNIT_WORDS = `1 単位はエージェントで約 ${timeLength(ESTIMATE_UNIT_MS)}`;

/**
 * How long an open gate is expected to take from when it is armed, unless it
 * says (`--expect`): `item`, an Issue or pull request in someone's review;
 * `external`, a party's word. A time gate is expected when it opens, with a
 * grace for the timer.
 */
export const GATE_EXPECT_MS = {
  item: 3 * DAY_MS,
  external: 2 * DAY_MS,
  timeGrace: 10 * MINUTE_MS,
} as const;

/** A task's own deadline, with the denominators frozen when it was set. */
export interface Deadline {
  readonly at: number;
  /** `R0 = at − setAt`. */
  readonly setAt: number;
  /** `W0`: its remaining weight when it was set, ms. */
  readonly weight0: number;
}

export type GateExpectation =
  /** Counted from when it is armed. */
  | { readonly kind: "within"; readonly ms: number }
  /** Whenever it is armed: ms since the epoch. */
  | { readonly kind: "by"; readonly at: number };

/** The same as a command line and the tasks file have it: one of two fields. */
export interface ExpectationFields {
  readonly expectMs?: number | undefined;
  readonly expectAt?: number | undefined;
}

export function expectationOf({
  expectMs,
  expectAt,
}: ExpectationFields): GateExpectation | undefined {
  if (expectAt !== undefined) return { kind: "by", at: expectAt };
  return expectMs === undefined ? undefined : { kind: "within", ms: expectMs };
}

export interface Gate {
  readonly id: GateId;
  /** Said `gate=3`; never reused. */
  readonly number: GateNumber;
  /** Any of: the first met satisfies it. */
  readonly conditions: readonly GateTerm[];
  readonly by: Satisfier;
  readonly note?: string;
  /** Absent: as its kind (`GATE_EXPECT_MS`). */
  readonly expect?: GateExpectation;
  readonly createdAt: number;
  /** When its conditions were last given whole (`task gate edit --until`). */
  readonly conditionsAt?: number;
  /** When the last thing before it was satisfied. */
  readonly freedAt?: number;
  /** Its last "still not" (`task gate wait`): when, and what was checked. */
  readonly checked?: { readonly at: number; readonly note: string };
}

function timesOf({ conditions }: Gate): number[] {
  return conditions.flatMap((one) => (one.kind === "time" ? [one.at] : []));
}

export type PlanTask = Pick<
  Task,
  "id" | "number" | "title" | "estimate" | "deadline" | "scope" | "createdAt"
>;

export interface PlanInput {
  readonly tasks: readonly PlanTask[];
  readonly gates: readonly Gate[];
  readonly edges: readonly PlanEdge[];
  /** Undefined: nothing is wired to read cards from (no GitHub source). */
  readonly cards?: (id: TaskId) => PlanCards | undefined;
}

export interface PlanCards {
  readonly cardKeys: readonly GitHubItemId[];
  /** Those not read from GitHub yet. */
  readonly unread: readonly GitHubItemId[];
  readonly state: CardsState;
}

/** What the gate rule reads (`Plan.gateRefusal`). */
export type Ownership = Pick<PlanInput, "cards">;

export interface LatestFinish {
  readonly at: number;
  /** The task whose deadline it comes from. */
  readonly fromId: TaskId;
}

export class PlanError extends Refusal {
  override readonly name: string = "PlanError";
}

/**
 * A refusal that rests on what DevHub last read of a card, so it may be wrong
 * only because the reading lags behind GitHub: the command is judged once more
 * on a fresh one (`TellService.executeJudged`).
 */
export class CardStateRefusal extends PlanError {
  override readonly name: string = "CardStateRefusal";
  constructor(
    message: string,
    readonly decoy?: DecoyName,
  ) {
    super(message);
  }
}

function refuse(message: string): never {
  throw new PlanError(message);
}

const taskRefs = new Map<TaskId, TaskRef>();
const gateRefs = new Map<GateId, GateRef>();

export function taskRef(id: TaskId): TaskRef {
  let ref = taskRefs.get(id);
  if (ref === undefined)
    taskRefs.set(id, (ref = Object.freeze({ kind: "task", id })));
  return ref;
}

export function gateRef(id: GateId): GateRef {
  let ref = gateRefs.get(id);
  if (ref === undefined)
    gateRefs.set(id, (ref = Object.freeze({ kind: "gate", id })));
  return ref;
}

export function readNodeRef(value: unknown): NodeRef | undefined {
  if (!isRecord(value)) return undefined;
  if (value["kind"] === "task") {
    const id = readId<TaskId>(value["id"]);
    return id === undefined ? undefined : taskRef(id);
  }
  if (value["kind"] === "gate") {
    const id = readId<GateId>(value["id"]);
    return id === undefined ? undefined : gateRef(id);
  }
  return undefined;
}

export function isGateRef(ref: NodeRef): ref is GateRef {
  return ref.kind === "gate";
}

export function isTaskRef(ref: NodeRef): ref is TaskRef {
  return ref.kind === "task";
}

export function estimateMs(estimate: Estimate | undefined): number {
  return ESTIMATE_UNITS[estimate ?? "M"] * ESTIMATE_UNIT_MS;
}

// --- scopes ---------------------------------------------------------------------

const SCOPE_LIMIT = 300;

export function normalizeScope(text: string): string {
  const trimmed = text
    .trim()
    .replace(/^\.\/+/u, "")
    .replace(/\/{2,}/gu, "/")
    .replace(/\/+$/u, "");
  if (trimmed === "" || trimmed === ".")
    refuse(
      "スコープにはパスか領域 (apps/desktop/src/main/orchestrator/、docs/orchestrator.md) を書いてください。空にはできません。",
    );
  if (textLength(trimmed) > SCOPE_LIMIT)
    refuse(tooLongWords("スコープ", SCOPE_LIMIT));
  return trimmed;
}

/**
 * `browser:<site>` is the one scope that is not a path (`docs/orchestrator.md`,
 * "Scopes and conflicts").
 */
export function scopesOverlap(a: string, b: string): boolean {
  const site = (scope: string) =>
    scope === "browser" || scope === "browser:"
      ? ""
      : scope.startsWith("browser:")
        ? scope.slice("browser:".length).toLowerCase()
        : undefined;
  const left = site(a);
  const right = site(b);
  if (left !== undefined || right !== undefined) {
    if (left === undefined || right === undefined) return false;
    return left === "" || right === "" || left === right;
  }
  return overlap(a, b);
}

/** Of each pair that overlaps, the narrower. */
export function overlappingScopes(
  a: readonly string[],
  b: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const one of a)
    for (const other of b)
      if (scopesOverlap(one, other))
        out.add(one.length >= other.length ? one : other);
  return [...out].sort();
}

// --- the graph -------------------------------------------------------------------

/**
 * The parts of an open node's `W(t) = max(a, C − t)` (`docs/orchestrator.md`,
 * "Weights, deadlines and the latest finish").
 */
export interface PathForm {
  /** The heaviest chain of estimates before and including it, ms. */
  readonly a: number;
  /** The latest a chain through a time gate ends, epoch ms (−∞: none). */
  readonly c: number;
  /** The open task estimates on the chain `a` follows, ms each. */
  readonly steps: readonly number[];
}

/** `waiting` while something before it is unsatisfied, never set: `runnable` is the only kind dispatched. */
export type TaskPlanState = "waiting" | "runnable";
/** `open` is armed: its conditions are read. */
export type GatePlanState = "waiting" | "open";

export interface Urgency {
  readonly taskId: TaskId;
  readonly deadline: Deadline;
  /** `W(now)`, ms. */
  readonly remaining: number;
  /** `(W − h) / W0` and `(D − now) / R0`. */
  readonly workShare: number;
  readonly timeShare: number;
  readonly behind: boolean;
  readonly overdue: boolean;
  /** A time gate before it opens after its latest finish: it cannot be made. */
  readonly infeasible?: NodeRef;
  /** When it becomes behind, if it is not yet (the timer's moment). */
  readonly at?: number;
}

export type DeadlineRisk = "overdue" | "late" | "behind";

export type PlanRisk = DeadlineRisk | "scope_conflict";

export function deadlineRisk(urgency: Urgency): DeadlineRisk | undefined {
  if (urgency.overdue) return "overdue";
  if (urgency.infeasible !== undefined) return "late";
  return urgency.behind ? "behind" : undefined;
}

/**
 * `finishPassed`: the latest it can finish for a deadline after it is gone,
 * which is as bad as its own being past. Time comes before scopes: two that
 * overlap can still be ordered.
 */
export function planRisk(of: {
  readonly deadline: DeadlineRisk | undefined;
  readonly finishPassed: boolean;
  readonly conflicted: boolean;
}): PlanRisk | undefined {
  if (of.finishPassed) return "overdue";
  return of.deadline ?? (of.conflicted ? "scope_conflict" : undefined);
}

export interface StalledRoot {
  readonly ref: GateRef;
  /** The waiting tasks it holds up, in their numbers' order. */
  readonly blockedIds: readonly TaskId[];
}

export interface ScopeConflict {
  /** The one of the smaller number first. */
  readonly taskIds: readonly [TaskId, TaskId];
  readonly scopes: readonly string[];
}

const onlyTimes = (gate: Gate): boolean =>
  timesOf(gate).length === gate.conditions.length;

export class Plan {
  readonly #tasks = new Map<TaskId, PlanTask>();
  readonly #gates = new Map<GateId, Gate>();
  readonly #preds = new Map<NodeRef, NodeRef[]>();
  readonly #succs = new Map<NodeRef, NodeRef[]>();
  #forms: Map<NodeRef, PathForm> | undefined;

  constructor(readonly input: PlanInput) {
    for (const task of input.tasks) this.#tasks.set(task.id, task);
    for (const gate of input.gates) this.#gates.set(gate.id, gate);
    for (const edge of input.edges) {
      if (!this.has(edge.from) || !this.has(edge.to)) continue;
      this.#preds.set(edge.to, [
        ...(this.#preds.get(edge.to) ?? []),
        edge.from,
      ]);
      this.#succs.set(edge.from, [
        ...(this.#succs.get(edge.from) ?? []),
        edge.to,
      ]);
    }
  }

  has(ref: NodeRef): boolean {
    return isTaskRef(ref) ? this.#tasks.has(ref.id) : this.#gates.has(ref.id);
  }

  task(id: TaskId): PlanTask | undefined {
    return this.#tasks.get(id);
  }

  gate(id: GateId): Gate | undefined {
    return this.#gates.get(id);
  }

  nodes(): NodeRef[] {
    return [
      ...[...this.#tasks.keys()].map((id) => taskRef(id)),
      ...[...this.#gates.keys()].map((id) => gateRef(id)),
    ];
  }

  preds(ref: NodeRef): readonly NodeRef[] {
    return this.#preds.get(ref) ?? [];
  }

  succs(ref: NodeRef): readonly NodeRef[] {
    return this.#succs.get(ref) ?? [];
  }

  /** `%12`, `gate=3`. */
  mark(ref: NodeRef): string {
    if (isTaskRef(ref)) {
      const task = this.#tasks.get(ref.id);
      return task === undefined ? "閉じたタスク" : taskMark(task.number);
    }
    const gate = this.#gates.get(ref.id);
    return gate === undefined ? "もうないゲート" : gateMark(gate.number);
  }

  edgeWords({ from, to }: PlanEdge): string {
    return `${this.mark(from)} のあとに ${this.mark(to)}`;
  }

  title(ref: NodeRef): string {
    if (isTaskRef(ref)) return this.#tasks.get(ref.id)?.title ?? "";
    return "";
  }

  /**
   * Closed or met, it has left the plan. A gate only the work it holds could
   * satisfy holds nothing (`selfHeld`).
   */
  satisfied(ref: NodeRef): boolean {
    return (
      !this.has(ref) || (isGateRef(ref) && this.selfHeld(ref.id) !== undefined)
    );
  }

  /**
   * Why gate `id` would deadlock: its satisfier is a task it holds or one after
   * it. It is read whenever the plan is; `gateRefusal` once, when the gate is
   * added.
   */
  selfHeld(id: GateId): string | undefined {
    const known = (this.#selfHeld ??= new Map()).get(id);
    if (known !== undefined) return known === "" ? undefined : known;
    const why = this.#selfHeldWhy(id);
    this.#selfHeld.set(id, why ?? "");
    return why;
  }

  #selfHeld: Map<GateId, string> | undefined;

  #selfHeldWhy(id: GateId): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined) return undefined;
    const ref = gateRef(id);
    for (const after of this.succs(ref)) {
      if (!isTaskRef(after)) continue;
      const own = [after, ...this.descendants(after)].filter(isTaskRef);
      const ids = new Set(own.map((ref) => ref.id));
      if (gate.by.kind === "task" && ids.has(gate.by.taskId))
        return `満たす者 (--by ${this.mark(taskRef(gate.by.taskId))}) が、ゲートが止めるタスク${
          gate.by.taskId === after.id
            ? "そのものです"
            : ` (${this.mark(after)}) の後にあります`
        }`;
    }
    return undefined;
  }

  heldBy(id: GateId): readonly TaskId[] {
    return this.succs(gateRef(id))
      .filter(isTaskRef)
      .map((ref) => ref.id);
  }

  /**
   * Why gate `id` may not be added or put before more work
   * (`docs/orchestrator.md`, "Gates"). One that stands and no longer meets this
   * is removed (`Gates.keepGatesConsistent`).
   */
  gateRefusal(id: GateId): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined) return undefined;
    const held = this.heldBy(id);
    const chain = this.satisfierLoop(id);
    if (chain !== undefined) return chain;
    if (this.input.cards === undefined) return undefined;
    for (const taskId of held) {
      const no = this.cardsRefuse(taskId);
      if (no !== undefined) return no.why;
    }
    return undefined;
  }

  /**
   * Why the cards of `task` let no gate stand before it. `read` false: they are
   * not read, so none may be added yet, and one that stands stays.
   */
  cardsRefuse(
    taskId: TaskId,
  ): { readonly why: string; readonly read: boolean } | undefined {
    const cards = this.input.cards?.(taskId);
    if (cards === undefined) return undefined;
    const ref = this.mark(taskRef(taskId));
    const notRead = (what: string) => ({
      read: false,
      why: `${what}ので、タスクが止まっているか分かりません。少ししてからやり直してください`,
    });
    const no = (why: string) => ({ read: true, why });
    if (cards.unread.length > 0)
      return notRead(
        `${ref} のカード ${cards.unread[0]!} はまだ GitHub から読めていない`,
      );
    const { state } = cards;
    switch (state.kind) {
      // A fact of its step (a pull request's details) is being read now: never
      // a verdict either way.
      case "unknown":
        return notRead(
          `${ref} のワークフローの工程を決める事実 (PR の詳細など) をまだ GitHub から読み込み中な`,
        );
      case "workable":
        return no(
          `${ref} には進められるカード (開いていて、ワークフローの状態が止めていない) があります。待つのではなく進めてください`,
        );
      case "closed":
        return no(
          `${ref} のカードはすべて閉じているか、ワークフローの状態が done = "auto" (完了判定がそこで閉じる) です。止まっていません`,
        );
      case "undecided":
        return no(
          `${ref} のワークフローの工程が決まっていません (${STEP_UNDECIDED})。止まっているとは言えないので、先に工程を決めてください (task workflow enter)`,
        );
      case "held":
        return no(
          `${ref} は止まっていません。ワークフローの状態「${state.state}」が${PAUSE_IS_A_WAIT}です`,
        );
      case "blocked":
      case "none":
        return undefined;
    }
  }

  /**
   * Why gate `id`'s `--by %X` would never be satisfied: X waits, through
   * predecessors, gates and their satisfiers, on a task the gate holds.
   */
  satisfierLoop(id: GateId): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || gate.by.kind !== "task") return undefined;
    const held = this.heldBy(id);
    const want = new Set(held);
    const start = taskRef(gate.by.taskId);
    const seen = new Set<NodeRef>([start]);
    const todo: NodeRef[] = [start];
    for (let one = todo.pop(); one !== undefined; one = todo.pop()) {
      const next: NodeRef[] = [...this.pending(one)];
      if (!isTaskRef(one)) {
        const other = this.#gates.get(one.id);
        if (
          other !== undefined &&
          other.id !== gate.id &&
          other.by.kind === "task"
        )
          next.push(taskRef(other.by.taskId));
      }
      for (const ref of next) {
        if (ref === gateRef(gate.id)) continue;
        if (isTaskRef(ref) && want.has(ref.id))
          return `満たす者 (--by ${this.mark(taskRef(gate.by.taskId))}) 自身が、ゲートが止める ${this.mark(ref)} を待っています。これでは誰も満たせません`;
        if (!seen.has(ref)) {
          seen.add(ref);
          todo.push(ref);
        }
      }
    }
    return undefined;
  }

  words(ref: NodeRef): string {
    return isTaskRef(ref)
      ? this.mark(ref)
      : `${this.mark(ref)} ${termsWords(this.gate(ref.id)?.conditions ?? [])}`;
  }

  pending(ref: NodeRef): NodeRef[] {
    return this.preds(ref).filter((one) => !this.satisfied(one));
  }

  taskState(id: TaskId): TaskPlanState {
    return this.pending(taskRef(id)).length > 0 ? "waiting" : "runnable";
  }

  gateState(id: GateId): GatePlanState {
    return this.pending(gateRef(id)).length > 0 ? "waiting" : "open";
  }

  /**
   * Since when its predecessors are all satisfied and its conditions as they
   * are.
   */
  armedAt(id: GateId): number | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || this.gateState(id) === "waiting")
      return undefined;
    return Math.max(gate.createdAt, gate.conditionsAt ?? 0, gate.freedAt ?? 0);
  }

  expectAt(id: GateId): number | undefined {
    const gate = this.#gates.get(id);
    const armed = this.armedAt(id);
    if (gate === undefined || armed === undefined) return undefined;
    if (gate.expect !== undefined)
      return gate.expect.kind === "by"
        ? gate.expect.at
        : armed + gate.expect.ms;
    const times = timesOf(gate);
    if (onlyTimes(gate))
      return Math.max(armed, Math.min(...times)) + GATE_EXPECT_MS.timeGrace;
    const longest = Math.max(
      ...gate.conditions.map((one) =>
        one.kind === "time"
          ? Math.max(0, one.at - armed) + GATE_EXPECT_MS.timeGrace
          : one.kind === "external"
            ? GATE_EXPECT_MS.external
            : GATE_EXPECT_MS.item,
      ),
    );
    return armed + longest;
  }

  /** Undefined: DevHub reads it itself. */
  checkEvery(id: GateId): number | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || !checkedGate(gate.conditions)) return undefined;
    return GATE_CHECK_EVERY_MS;
  }

  /**
   * The first slot of the wall clock at least half an interval after it was
   * armed or last answered "still not" (`task gate wait`), whichever is later.
   */
  checkDueAt(id: GateId): number | undefined {
    const every = this.checkEvery(id);
    const armed = this.armedAt(id);
    if (every === undefined || armed === undefined) return undefined;
    if (this.gateState(id) !== "open") return undefined;
    const checked = this.#gates.get(id)!.checked?.at ?? 0;
    return Math.ceil((Math.max(armed, checked) + every / 2) / every) * every;
  }

  nextCheckAt(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#gates.values()) {
      const due = this.checkDueAt(gate.id);
      if (due !== undefined) times.push(due);
    }
    return nextAfter(now, times);
  }

  path(from: NodeRef, to: NodeRef): NodeRef[] | undefined {
    const seen = new Set<NodeRef>([from]);
    const back = new Map<NodeRef, NodeRef>();
    const queue: NodeRef[] = [from];
    while (queue.length > 0) {
      const at = queue.shift()!;
      if (at === to) {
        const out: NodeRef[] = [to];
        let step = to;
        while (step !== from) {
          step = back.get(step)!;
          out.unshift(step);
        }
        return out;
      }
      for (const next of this.succs(at))
        if (!seen.has(next)) {
          seen.add(next);
          back.set(next, at);
          queue.push(next);
        }
    }
    return undefined;
  }

  reaches(from: NodeRef, to: NodeRef): boolean {
    return from !== to && this.path(from, to) !== undefined;
  }

  /** Neither reaches the other: they may run at once. */
  unordered(a: NodeRef, b: NodeRef): boolean {
    return a !== b && !this.reaches(a, b) && !this.reaches(b, a);
  }

  /** The cycle that adding `from → to` would close: `to … from`, then `to`. */
  cycleIf(from: NodeRef, to: NodeRef): NodeRef[] | undefined {
    if (from === to) return [from, to];
    const back = this.path(to, from);
    return back === undefined ? undefined : [...back, to];
  }

  ancestors(ref: NodeRef): Set<NodeRef> {
    return reached(ref, (at) => this.preds(at));
  }

  descendants(ref: NodeRef): Set<NodeRef> {
    return reached(ref, (at) => this.succs(at));
  }

  // --- weights -------------------------------------------------------------------

  #duration(ref: NodeRef): number {
    if (this.satisfied(ref)) return 0;
    if (isTaskRef(ref)) return estimateMs(this.#tasks.get(ref.id)?.estimate);
    return 0;
  }

  #opensAt(ref: NodeRef): number | undefined {
    if (isTaskRef(ref) || this.satisfied(ref)) return undefined;
    const gate = this.#gates.get(ref.id);
    if (gate === undefined) return undefined;
    const times = timesOf(gate);
    // A gate that also waits on something else may open sooner.
    return onlyTimes(gate) && times.length > 0 ? Math.min(...times) : undefined;
  }

  form(ref: NodeRef): PathForm {
    const forms = (this.#forms ??= new Map());
    const known = forms.get(ref);
    if (known !== undefined) return known;
    // Placeholder against a cycle in a file edited by hand.
    forms.set(ref, { a: 0, c: -Infinity, steps: [] });
    let a = 0;
    let c = -Infinity;
    let steps: readonly number[] = [];
    if (!this.satisfied(ref)) {
      for (const pred of this.preds(ref)) {
        const one = this.form(pred);
        if (one.a > a || (one.a === a && one.steps.length > steps.length)) {
          a = one.a;
          steps = one.steps;
        }
        c = Math.max(c, one.c);
      }
      const own = this.#duration(ref);
      a += own;
      if (c > -Infinity) c += own;
      if (own > 0) steps = [...steps, own];
      const opens = this.#opensAt(ref);
      if (opens !== undefined) c = Math.max(c, opens);
    }
    const form = { a, c, steps };
    forms.set(ref, form);
    return form;
  }

  /** `W(t)`, ms. */
  remaining(ref: NodeRef, t: number): number {
    if (this.satisfied(ref)) return 0;
    const { a, c } = this.form(ref);
    return Math.max(a, c - t);
  }

  // --- deadlines -----------------------------------------------------------------

  /**
   * Calendar ms allowed per ms of estimate (`R0 / max(W0, a)`). Work done since
   * the deadline was set never speeds it up: the larger of the two.
   */
  #pace(root: PlanTask): number {
    const deadline = root.deadline!;
    const r0 = Math.max(0, deadline.at - deadline.setAt);
    const work = Math.max(deadline.weight0, this.form(taskRef(root.id)).a);
    return work > 0 ? r0 / work : 1;
  }

  deadlineRoots(): PlanTask[] {
    return [...this.#tasks.values()].filter(
      (one) => one.deadline !== undefined,
    );
  }

  #latestFrom(root: PlanTask, paced = true): Map<NodeRef, number> {
    const deadline = root.deadline!;
    // Paced: the schedule the latest finishes show. Not paced: the latest a
    // node can finish and the work after it still fit.
    const pace = paced ? this.#pace(root) : 1;
    const out = new Map<NodeRef, number>();
    const start = taskRef(root.id);
    out.set(start, deadline.at);
    // Reverse topological order over the open ancestors: relax until stable
    // (the graph is a DAG, so each relaxation only lowers a value).
    const order = this.#topological([
      ...this.ancestors(start),
      start,
    ]).reverse();
    for (const at of order) {
      const finish = out.get(at);
      if (finish === undefined || this.satisfied(at)) continue;
      const startBy = finish - pace * this.#duration(at);
      for (const pred of this.preds(at)) {
        if (this.satisfied(pred)) continue;
        const before = out.get(pred);
        if (before === undefined || startBy < before) out.set(pred, startBy);
      }
    }
    return out;
  }

  #topological(refs: readonly NodeRef[]): NodeRef[] {
    const want = new Set(refs);
    const out: NodeRef[] = [];
    const seen = new Set<NodeRef>();
    const visit = (at: NodeRef) => {
      if (seen.has(at)) return;
      seen.add(at);
      for (const pred of this.preds(at)) if (want.has(pred)) visit(pred);
      out.push(at);
    };
    for (const one of refs) visit(one);
    return out;
  }

  latestFinish(): Map<NodeRef, LatestFinish> {
    const out = new Map<NodeRef, LatestFinish>();
    for (const root of this.deadlineRoots())
      for (const [ref, at] of this.#latestFrom(root)) {
        const before = out.get(ref);
        if (before === undefined || at < before.at)
          out.set(ref, { at, fromId: root.id });
      }
    return out;
  }

  /** `W0` for a deadline set on `id` now. */
  weightNow(id: TaskId, now: number): number {
    return this.remaining(taskRef(id), now);
  }

  urgency(id: TaskId, now: number): Urgency | undefined {
    const task = this.#tasks.get(id);
    const deadline = task?.deadline;
    if (task === undefined || deadline === undefined) return undefined;
    const ref = taskRef(id);
    const { a, c, steps } = this.form(ref);
    // The time gate's span counts where it is the larger:
    // `docs/orchestrator.md`, "Weights, deadlines and the latest finish", says
    // why.
    const w0 = Math.max(
      deadline.weight0 > 0 ? deadline.weight0 : 1,
      c > -Infinity ? c - deadline.setAt : 0,
    );
    const r0 = Math.max(1, deadline.at - deadline.setAt);
    const h = steps.length === 0 ? 0 : Math.min(...steps) / 2;
    const work = (t: number) => (Math.max(a, c - t) - h) / w0;
    const time = (t: number) => Math.max(0, deadline.at - t) / r0;
    const behindAt = (t: number) => work(t) > time(t);
    const remaining = this.remaining(ref, now);
    // At the estimates, not the pace (`#latestFrom`).
    const latest = this.#latestFrom(task, false);
    let infeasible: NodeRef | undefined;
    for (const [one, finish] of latest) {
      const opens = this.#opensAt(one);
      if (opens !== undefined && finish < opens) infeasible = one;
    }
    const overdue = now >= deadline.at;
    const behind = overdue ? remaining > 0 : behindAt(now);
    let at: number | undefined;
    if (!behind) {
      // f1(t) = (a − h)/W0 − (D − t)/R0 rises; f2(t) = (C − t − h)/W0 − (D − t)/R0.
      const candidates: number[] = [deadline.at];
      if (a - h > 0) candidates.push(deadline.at - (r0 * (a - h)) / w0);
      const slope = 1 / r0 - 1 / w0;
      if (c > -Infinity && slope > 0)
        candidates.push((deadline.at / r0 - (c - h) / w0) / slope);
      const later = candidates.filter((t) => t > now && Number.isFinite(t));
      // The first moment strictly past the crossing.
      for (const t of later.sort((x, y) => x - y)) {
        const probe = Math.ceil(t) + 1;
        if (behindAt(probe) || probe >= deadline.at) {
          at = probe;
          break;
        }
      }
    }
    return {
      taskId: id,
      deadline,
      remaining,
      workShare: work(now),
      timeShare: time(now),
      behind,
      overdue,
      ...(infeasible === undefined ? {} : { infeasible }),
      ...(at === undefined ? {} : { at }),
    };
  }

  // --- stalls and root causes ------------------------------------------------------

  /** Only the deepest gates of a chain of waiting, never the waiters. */
  stalledRoots(now: number): StalledRoot[] {
    const roots = new Map<Gate, PlanTask[]>();
    for (const task of this.#tasks.values()) {
      if (this.taskState(task.id) !== "waiting") continue;
      const seen = new Set<NodeRef>();
      const walk = (at: NodeRef) => {
        for (const pred of this.pending(at)) {
          if (seen.has(pred)) continue;
          seen.add(pred);
          if (this.pending(pred).length > 0) {
            walk(pred);
            continue;
          }
          if (!isGateRef(pred)) continue;
          const gate = this.#gates.get(pred.id)!;
          roots.set(gate, [...(roots.get(gate) ?? []), task]);
        }
      };
      walk(taskRef(task.id));
    }
    return [...roots]
      .filter(([gate]) => {
        const expect = this.expectAt(gate.id);
        return expect !== undefined && now >= expect;
      })
      .sort(([a], [b]) => a.number - b.number)
      .map(([gate, waiting]) => ({
        ref: gateRef(gate.id),
        blockedIds: waiting
          .sort((a, b) => a.number - b.number)
          .map((one) => one.id),
      }));
  }

  #openGates(): Gate[] {
    return [...this.#gates.values()].filter(
      ({ id }) => this.gateState(id) === "open",
    );
  }

  nextStallAt(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#openGates()) {
      const expect = this.expectAt(gate.id);
      if (expect !== undefined) times.push(expect);
    }
    return nextAfter(now, times);
  }

  nextGateTime(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#openGates()) times.push(...timesOf(gate));
    return nextAfter(now, times);
  }

  // --- scopes ------------------------------------------------------------------------

  scopeConflicts(): ScopeConflict[] {
    const open = [...this.#tasks.values()]
      .filter((one) => (one.scope ?? []).length > 0)
      .sort((a, b) => a.number - b.number);
    return open.flatMap((a, at) =>
      open.slice(at + 1).flatMap((b): ScopeConflict[] => {
        const scopes = overlappingScopes(a.scope ?? [], b.scope ?? []);
        return scopes.length > 0 && this.unordered(taskRef(a.id), taskRef(b.id))
          ? [{ taskIds: [a.id, b.id], scopes }]
          : [];
      }),
    );
  }
}

export function checkEdge(plan: Plan, from: NodeRef, to: NodeRef): void {
  for (const ref of [from, to])
    if (!plan.has(ref)) refuse(`${plan.mark(ref)}は計画にありません。`);
  const cycle = plan.cycleIf(from, to);
  if (cycle !== undefined)
    refuse(
      `${plan.mark(from)} の後に ${plan.mark(to)} を置くと循環になります: ${cycle.map((ref) => plan.mark(ref)).join(" → ")} (互いにいつまでも待ちます)。`,
    );
}

export function sameEdge(one: PlanEdge, other: PlanEdge): boolean {
  return one.from === other.from && one.to === other.to;
}

function reached(
  ref: NodeRef,
  next: (at: NodeRef) => Iterable<NodeRef>,
): Set<NodeRef> {
  const out = new Set<NodeRef>();
  const walk = (at: NodeRef) => {
    for (const one of next(at))
      if (!out.has(one)) {
        out.add(one);
        walk(one);
      }
  };
  walk(ref);
  return out;
}
