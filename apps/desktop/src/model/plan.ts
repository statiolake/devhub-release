/**
 * The plan: the orchestrator's work as a directed acyclic graph
 * (`docs/orchestrator.md`, "The plan").
 *
 * **Nodes** are tasks (`model/tasks.ts`: work someone does) and gates
 * (`Gate`: something the work after it waits for — a time, a change on an
 * Issue or pull request, a party's word — with who satisfies it,
 * `model/gateTerms.ts`). **An edge `from → to` means "to after
 * from"**: `to` may not start until `from` is satisfied (a task done, a
 * gate met). A node may have several predecessors (a join) and several
 * successors; the graph may be disconnected (a forest). An edge that would
 * close a cycle is refused when it is registered (`cycleIf`).
 *
 * **Waiting is derived, never set.** An open task with an unsatisfied
 * predecessor is *waiting*; one whose predecessors are all satisfied is
 * *runnable* — the only kind the orchestrator dispatches. A gate is
 * *waiting* while a predecessor is unsatisfied, *open* (armed: its
 * condition is read) once they all are. Once its condition held it is
 * *met*: it leaves the plan with its edges (`withGateMet`), as a task done
 * does.
 *
 * **Weights.** A task's estimate is S, M or L — `ESTIMATE_UNITS` units,
 * M (1 unit) when none is given — and one unit is `ESTIMATE_UNIT_MS` of an agent's
 * work. A time gate weighs its real time: the time left until it opens.
 * Other gates weigh nothing: what they wait for is not work of the plan,
 * and how long it may take is their *expected* time (`expectAt`), which
 * says when they are stalled, not how long the path is.
 *
 * **The remaining weight** of an open node, `W(t)`, is how long from `t`
 * until it can be finished if every open task before it takes its
 * estimate and every time gate opens when it says: the longest path from
 * now through the open nodes before it, in ms. It has the form
 * `max(a, C − t)` (`PathForm`): `a` the heaviest chain of estimates, `C`
 * the latest a chain through a time gate can end. It changes only when the
 * graph changes, or as `t` passes a time gate.
 *
 * **Deadlines.** A task may carry its own deadline (`Deadline`), set on a
 * goal (a node with no successors) or on a milestone. Setting one freezes
 * its denominators: `R0` = the time left then, `W0` = its remaining
 * weight then, and with them its **pace**, `R0 / W0`: the calendar time
 * the plan allows per unit of estimated work. Every open node before it
 * gets a derived **latest finish** by a backward pass along the longest
 * path: the deadline minus the pace times the estimated work after it on
 * the way to the deadline (a time gate's own wait is absolute, so it adds
 * nothing to the pass; a time gate whose latest finish falls before it
 * opens makes the deadline infeasible). So the time left is split between
 * the remaining nodes **in proportion to their estimates**, at the pace
 * fixed when the deadline was set — or, once the work before it has grown
 * past that, over the work as it is now. A task's latest finish is the earliest
 * of its own deadline and every derived one. A deadline is optional: a
 * task with neither has no latest finish, and nothing is said about it.
 *
 * **Urgency.** A deadline is behind when the share of work left exceeds
 * the share of time left: `(W(t) − h) / W0 > (D − t) / R0`. The
 * numerator is current (nodes added later make it sooner), the
 * denominators are frozen. `h` is half the smallest estimate on the
 * remaining critical path — the granularity of the work side: work is only
 * seen done when a node completes, so without it the two shares, equal
 * when the deadline is set, would cross at once and stay crossed until the
 * first completion; with it, the nudge comes once the time of half a step
 * has gone by without that step, and a single task is behind once half its
 * time is gone. The time side falls linearly, so the moment the two cross
 * is computed (`urgency(…).at`) and one timer is armed for it — and armed
 * again whenever the graph changes. A deadline past is `overdue`: an
 * escalation to the person (`main/orchestrator/orchestratorService.ts`).
 *
 * **Root causes.** A chain of waiting is followed to its deepest
 * unsatisfied nodes, and only those are nudged, never the waiters. A
 * runnable task nobody is moving is the invariant's `stalled`
 * (`main/orchestrator/invariant.ts`), at once; what the plan adds is the
 * open gate that is *stalled*: past its expected time. A gate DevHub cannot
 * check (`checkedGate`) is asked about when its check falls due
 * (`checkDueAt`: `gate.check`), and again every interval until answered.
 *
 * **Scopes.** A task declares the paths or areas it changes. Two open
 * tasks that are not ordered (neither reaches the other, so they may run
 * in parallel) and whose scopes overlap are a **scope conflict** until an
 * edge orders them — directly, or through a task between them (an
 * integration: `A → I → B`).
 *
 * Pure: no clock (every reading is handed `now`), no I/O.
 */

import { STEP_UNDECIDED } from "./wait.js";
import { nextAfter } from "./clockTime.js";
import { byName } from "./nameOrder.js";
import {
  taskMark,
  gateMark,
  type GateId,
  type TaskId,
  parseTaskId,
  parseGateId,
  type EscalationId,
} from "./orchestrationIds.js";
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
import { isWithin } from "./pathWithin.js";
import type { Task } from "./tasks.js";
import { MINUTE_MS, DAY_MS, HOUR_MS } from "./clock.js";
import { textLength, tooLongWords } from "./textLimits.js";

// --- the pieces ------------------------------------------------------------------

/**
 * A node of the plan: a task or a gate, by its number. There is one object
 * for each (`taskRef`, `gateRef`), so two are the same node where they are
 * `===`, in a `Map` and a `Set` too; none leaves main but as its text.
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

/**
 * `t12` a task, `g3` a gate: a node as the tasks file, `--json`, the board's
 * wire and an address say it (`nodeText`), read by `parseNodeRef`. Where it
 * is only handed on, it is a name and never read apart.
 */
export type NodeText = `t${number}` | `g${number}`;

/** An edge: `to` after `from`. */
export interface PlanEdge {
  readonly from: NodeRef;
  readonly to: NodeRef;
}

/** An edge as the tasks file keeps it. */
export function edgeJson(edge: PlanEdge): {
  readonly from: NodeText;
  readonly to: NodeText;
} {
  return { from: nodeText(edge.from), to: nodeText(edge.to) };
}

export const ESTIMATES = ["S", "M", "L"] as const;

export type Estimate = (typeof ESTIMATES)[number];

/** Units of work per estimate; none given is M, one unit. */
export const ESTIMATE_UNITS: Readonly<Record<Estimate, number>> = {
  S: 0.5,
  M: 1,
  L: 2,
};

/** One unit of estimated work: two hours of an agent's. */
export const ESTIMATE_UNIT_MS = 2 * HOUR_MS;

/** What the estimates come to, and what a unit is, as `--estimate` says them. */
export const ESTIMATE_SIZES = `${Object.values(ESTIMATE_UNITS).join("、")} 単位`;
export const UNIT_WORDS = `1 単位はエージェントで約 ${timeLength(ESTIMATE_UNIT_MS)}`;

/**
 * How long an open gate is expected to take, by its kind, from when it is
 * armed (its predecessors all satisfied), unless it says (`--expect`):
 * an Issue or pull request a few days of someone's
 * review; a party's word two days. A time gate is
 * expected when it opens, with a grace for the timer.
 */
export const GATE_EXPECT_MS = {
  item: 3 * DAY_MS,
  external: 2 * DAY_MS,
  timeGrace: 10 * MINUTE_MS,
} as const;

/** A task's own deadline, with the denominators frozen when it was set. */
export interface Deadline {
  readonly at: number;
  /** When it was set: `R0 = at − setAt`. */
  readonly setAt: number;
  /** Its remaining weight when it was set, ms: `W0`. */
  readonly weight0: number;
  /** The escalation DevHub raised when it passed (once per deadline). */
  readonly escalated?: EscalationId;
}

/** When a gate is expected to be met, as `--expect` says it. */
export type GateExpectation =
  /** So long after it is armed. */
  | { readonly kind: "within"; readonly ms: number }
  /** By then, whenever it is armed: ms since the epoch. */
  | { readonly kind: "by"; readonly at: number };

/** The same as a command line and the tasks file have it: one of two fields. */
export interface ExpectationFields {
  readonly expectMs?: number | undefined;
  readonly expectAt?: number | undefined;
}

/** When a gate is expected, of its fields; of both, by the absolute one. */
export function expectationOf({
  expectMs,
  expectAt,
}: ExpectationFields): GateExpectation | undefined {
  if (expectAt !== undefined) return { kind: "by", at: expectAt };
  return expectMs === undefined ? undefined : { kind: "within", ms: expectMs };
}

/** A gate: a node that is not work, and who satisfies it. */
export interface Gate {
  /** A small number, said `gate=3` (`g3`); never reused. */
  readonly id: GateId;
  /** Any of: the first met satisfies it. */
  readonly conditions: readonly GateTerm[];
  readonly by: Satisfier;
  readonly note?: string;
  /** When it is expected to be met (`--expect`); absent: as its kind (`GATE_EXPECT_MS`). */
  readonly expect?: GateExpectation;
  readonly createdAt: number;
  /**
   * When its conditions were last given whole (`task gate edit --until`):
   * it is armed from then at the earliest, so what counts from its arming
   * counts from the edit.
   */
  readonly conditionsAt?: number;
  /** When the last thing before it was satisfied: it is armed from then. */
  readonly freedAt?: number;
  /** Its last "still not" (`task gate wait`): when, and what was checked. */
  readonly checked?: { readonly at: number; readonly note: string };
}

/** The times a gate's conditions name. */
function timesOf({ conditions }: Gate): number[] {
  return conditions.flatMap((one) => (one.kind === "time" ? [one.at] : []));
}

/** A task as the plan reads it. */
export type PlanTask = Pick<
  Task,
  "id" | "title" | "estimate" | "deadline" | "scope" | "createdAt"
>;

export interface PlanInput {
  readonly tasks: readonly PlanTask[];
  readonly gates: readonly Gate[];
  readonly edges: readonly PlanEdge[];
  /**
   * Task `id`'s cards (`model/cardTree.ts`): its Issue and pull requests, by key, which of
   * them GitHub has not been read for, and its standing from them.
   * Undefined: nothing wired to read cards from (no GitHub source).
   */
  readonly cards?: (id: TaskId) => PlanCards | undefined;
}

/** A task's cards as the plan reads them (`PlanInput.cards`). */
export interface PlanCards {
  /** Its cards: its Issue and its pull requests, by key. */
  readonly cardKeys: readonly GitHubItemId[];
  /** Those not read from GitHub yet. */
  readonly unread: readonly GitHubItemId[];
  readonly state: CardsState;
}

/** What the gate rule reads from GitHub and settings (`Plan.gateRefusal`). */
export type Ownership = Pick<PlanInput, "cards">;

/** A node's latest finish, and the task whose deadline it comes from. */
export interface LatestFinish {
  readonly at: number;
  readonly from: TaskId;
}

export class PlanError extends Refusal {
  override readonly name: string = "PlanError";
}

/**
 * A refusal that rests on what DevHub last read of a card (its state, its
 * lane, its assignee): the one that may be wrong only because the reading
 * lags behind GitHub. The command is run again once on a fresh reading
 * before it stands (`cardNeeds`).
 */
export class CardStateRefusal extends PlanError {
  override readonly name: string = "CardStateRefusal";
  constructor(
    message: string,
    /** The named wrong turn it answers (`model/decoys.ts`), when it is one. */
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

/** A node as DevHub writes it. */
export function nodeText(ref: NodeRef): NodeText {
  return isTaskRef(ref) ? `t${ref.id}` : `g${ref.id}`;
}

/** A task (`parseTaskId`: a bare number is one), or a gate as marked (`parseGateId`: `g3`, `gate=3`). */
export function parseNodeRef(text: string): NodeRef | undefined {
  const task = parseTaskId(text);
  if (task !== undefined) return taskRef(task);
  const gate = parseGateId(text);
  return gate === undefined ? undefined : gateRef(gate);
}

/** Whether `text` is a node as DevHub writes it (`t12`, `g3`), not as one may type it. */
export function isNodeText(text: string): text is NodeText {
  const ref = parseNodeRef(text);
  return ref !== undefined && nodeText(ref) === text;
}

export function isGateRef(ref: NodeRef): ref is GateRef {
  return ref.kind === "gate";
}

export function isTaskRef(ref: NodeRef): ref is TaskRef {
  return ref.kind === "task";
}

/** `%12` or `gate=3`, as a line says it. */
export function refWords(ref: NodeRef): string {
  return isTaskRef(ref) ? taskMark(ref.id) : gateMark(ref.id);
}

/** `%12 のあとに gate=3`: what an edge orders, as a line says it. */
export function edgeWords({ from, to }: PlanEdge): string {
  return `${refWords(from)} のあとに ${refWords(to)}`;
}

export function estimateMs(estimate: Estimate | undefined): number {
  return ESTIMATE_UNITS[estimate ?? "M"] * ESTIMATE_UNIT_MS;
}

// --- scopes ---------------------------------------------------------------------

/** The most characters of one path or area of a scope. */
const SCOPE_LIMIT = 300;

/**
 * A scope as declared: a path (`apps/desktop/src/main/orchestrator/`,
 * `docs/orchestrator.md`) or an area's name. Leading `./` and repeated or
 * trailing slashes are not part of it.
 */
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
 * Two scopes overlap when one is the other or lies inside it.
 *
 * `browser:<site>` is the one scope that is not a path: the task changes
 * DevHub's browser's state for that site — signs in or out, switches
 * account, changes the site's settings (`docs/browser.md`). It overlaps the
 * same site, and `browser:` alone (every site) overlaps every one. Reading
 * a site needs no scope.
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
  return isWithin(a, b) || isWithin(b, a);
}

/** The scopes of `a` that overlap some scope of `b` (the narrower of each pair). */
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

/** What `a` and `b` (`max(a, C − t)`) of an open node are: see the module. */
export interface PathForm {
  /** The heaviest chain of estimates before and including it, ms. */
  readonly a: number;
  /** The latest a chain through a time gate ends, epoch ms (−∞: none). */
  readonly c: number;
  /** The open task estimates on the chain `a` follows, ms each. */
  readonly steps: readonly number[];
}

export type TaskPlanState = "waiting" | "runnable";
export type GatePlanState = "waiting" | "open";

export interface Urgency {
  readonly task: TaskId;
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

/** The risk a task's own deadline is at. */
export type DeadlineRisk = "overdue" | "late" | "behind";

/** The risk a task's place in the plan is at. */
export type PlanRisk = DeadlineRisk | "scope_conflict";

/**
 * How `urgency` puts its deadline at risk: past, impossible for a time gate
 * that opens too late, or behind; undefined: it does not.
 */
export function deadlineRisk(urgency: Urgency): DeadlineRisk | undefined {
  if (urgency.overdue) return "overdue";
  if (urgency.infeasible !== undefined) return "late";
  return urgency.behind ? "behind" : undefined;
}

/**
 * The worst of what puts a task at risk. `finishPassed`: the latest it can
 * finish for a deadline after it is gone, which is as bad as its own being
 * past. Time comes before scopes: two that overlap can still be ordered.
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
  /** The waiting tasks it holds up, nearest first. */
  readonly blocks: readonly TaskId[];
}

export interface ScopeConflict {
  readonly a: TaskId;
  readonly b: TaskId;
  readonly scopes: readonly string[];
}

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

  title(ref: NodeRef): string {
    if (isTaskRef(ref)) return this.#tasks.get(ref.id)?.title ?? "";
    return "";
  }

  /**
   * A task closed or a gate met: the plan holds the others. A gate only the
   * work it holds could satisfy holds nothing (`selfHeld`).
   */
  satisfied(ref: NodeRef): boolean {
    return (
      !this.has(ref) || (isGateRef(ref) && this.selfHeld(ref.id) !== undefined)
    );
  }

  /**
   * Why gate `id` would deadlock, if it would: a satisfier that is the task
   * it holds or one after it. Read whenever the plan is (a gate like that
   * holds nothing, `satisfied`); what a gate may wait on is checked once,
   * when it is added (`gateRefusal`).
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
      if (gate.by.kind === "task" && ids.has(gate.by.task))
        return gate.by.task === after.id
          ? `満たす者 (--by ${taskMark(gate.by.task)}) が、ゲートが止めるタスクそのものです`
          : `満たす者 (--by ${taskMark(gate.by.task)}) が、ゲートが止めるタスク (${taskMark(after.id)}) の後にあります`;
    }
    return undefined;
  }

  /** The tasks that wait at gate `id`. */
  heldBy(id: GateId): readonly TaskId[] {
    return this.succs(gateRef(id))
      .filter(isTaskRef)
      .map((ref) => ref.id);
  }

  /**
   * Why gate `id` may not be added, if it may not (the gate rule,
   * `docs/orchestrator.md`, "Gates"). Each task it holds must be
   * **blocked** by its cards (every one blocked or closed, one blocked) or
   * have **no card** (a plain task); a card not read yet refuses. It takes
   * `time:`, `external:` and `changed:` (on any Issue or pull
   * request, the task's own cards included).
   * A `--by %X` whose waits (X's gates and
   * predecessors, and their satisfiers, transitively) lead back to a held
   * task is refused: nobody would ever satisfy it. Checked when a gate is
   * added or put before more work, and kept after: a gate that no longer
   * meets it is removed, with its reason
   * (`Gates.keepGatesConsistent`).
   */
  gateRefusal(id: GateId): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined) return undefined;
    const held = this.heldBy(id);
    const chain = this.satisfierLoop(id);
    if (chain !== undefined) return chain;
    // Nothing wired to read cards from (no GitHub source): no rule.
    if (this.input.cards === undefined) return undefined;
    for (const task of held) {
      const no = this.cardsRefuse(task);
      if (no !== undefined) return no.why;
    }
    return undefined;
  }

  /**
   * Why no gate may stand before task `task`, by its cards: they do not
   * block it. `read` false: they are not read, so none may be added yet, and
   * one that stands stays. Undefined: one may (blocked, a task with no card,
   * or nothing wired to read cards from).
   */
  cardsRefuse(
    task: TaskId,
  ): { readonly why: string; readonly read: boolean } | undefined {
    const cards = this.input.cards?.(task);
    if (cards === undefined) return undefined;
    const ref = taskMark(task);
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
      // A fact of its step not read yet (a pull request's details): being
      // read now, never a verdict either way.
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
          `${ref} は止まっていません。ワークフローの状態「${state.state}」が一時停止 (ゲートなしでそれ自体が待ち) です`,
        );
      case "blocked":
      case "none":
        return undefined;
    }
  }

  /**
   * Why gate `id`'s `--by %X` would never be satisfied: X waits (its
   * predecessors, gates and their satisfiers, transitively) on a task the
   * gate holds.
   */
  satisfierLoop(id: GateId): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || gate.by.kind !== "task") return undefined;
    const held = this.heldBy(id);
    const want = new Set(held);
    const start = taskRef(gate.by.task);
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
          next.push(taskRef(other.by.task));
      }
      for (const ref of next) {
        if (ref === gateRef(gate.id)) continue;
        if (isTaskRef(ref) && want.has(ref.id))
          return `満たす者 (--by ${taskMark(gate.by.task)}) 自身が、ゲートが止める ${taskMark(ref.id)} を待っています。これでは誰も満たせません`;
        if (!seen.has(ref)) {
          seen.add(ref);
          todo.push(ref);
        }
      }
    }
    return undefined;
  }

  /** `%12`, or a gate with what it waits for, as a line says it. */
  words(ref: NodeRef): string {
    return isTaskRef(ref)
      ? refWords(ref)
      : `${refWords(ref)} ${termsWords(this.gate(ref.id)?.conditions ?? [])}`;
  }

  /** Its predecessors not satisfied yet. */
  pending(ref: NodeRef): NodeRef[] {
    return this.preds(ref).filter((one) => !this.satisfied(one));
  }

  taskState(id: TaskId): TaskPlanState {
    return this.pending(taskRef(id)).length > 0 ? "waiting" : "runnable";
  }

  gateState(id: GateId): GatePlanState {
    return this.pending(gateRef(id)).length > 0 ? "waiting" : "open";
  }

  /** A gate is armed when its predecessors are all satisfied: since when. */
  armedAt(id: GateId): number | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || this.gateState(id) === "waiting")
      return undefined;
    return Math.max(gate.createdAt, gate.conditionsAt ?? 0, gate.freedAt ?? 0);
  }

  /** When an open gate is expected to be met (`GATE_EXPECT_MS`). */
  expectAt(id: GateId): number | undefined {
    const gate = this.#gates.get(id);
    const armed = this.armedAt(id);
    if (gate === undefined || armed === undefined) return undefined;
    if (gate.expect !== undefined)
      return gate.expect.kind === "by"
        ? gate.expect.at
        : armed + gate.expect.ms;
    const times = timesOf(gate);
    if (times.length === gate.conditions.length)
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

  /** How often a gate DevHub cannot check is asked about; undefined: it is not. */
  checkEvery(id: GateId): number | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || !checkedGate(gate.conditions)) return undefined;
    return GATE_CHECK_EVERY_MS;
  }

  /**
   * When an open gate DevHub cannot check is next due to be asked about:
   * **the first slot of its interval on the wall clock** (every 30
   * minutes: :00 and :30) at least half an interval after it was armed or
   * last answered "still not" (`task gate wait`), whichever is later — so
   * gates with the same interval fall due together and are asked in one
   * `gate.check`. Undefined for any other gate.
   */
  checkDueAt(id: GateId): number | undefined {
    const every = this.checkEvery(id);
    const armed = this.armedAt(id);
    if (every === undefined || armed === undefined) return undefined;
    if (this.gateState(id) !== "open") return undefined;
    const checked = this.#gates.get(id)!.checked?.at ?? 0;
    return Math.ceil((Math.max(armed, checked) + every / 2) / every) * every;
  }

  /** When the next open gate's check falls due after `now`, if any. */
  nextCheckAt(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#gates.values()) {
      const due = this.checkDueAt(gate.id);
      if (due !== undefined) times.push(due);
    }
    return nextAfter(now, times);
  }

  /** A path `from ⇝ to` along the edges, or undefined. */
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

  /**
   * The cycle adding `from → to` would close (`to … from`, then `to`), or
   * undefined when it closes none.
   */
  cycleIf(from: NodeRef, to: NodeRef): NodeRef[] | undefined {
    if (from === to) return [from, to];
    const back = this.path(to, from);
    return back === undefined ? undefined : [...back, to];
  }

  /** Every node before `ref` (transitively). */
  ancestors(ref: NodeRef): Set<NodeRef> {
    return reached(ref, (at) => this.preds(at));
  }

  /** Every node after `ref` (transitively). */
  descendants(ref: NodeRef): Set<NodeRef> {
    return reached(ref, (at) => this.succs(at));
  }

  // --- weights -------------------------------------------------------------------

  /** A node's own weight in the forward pass: a task's estimate; a gate's nothing. */
  #duration(ref: NodeRef): number {
    if (this.satisfied(ref)) return 0;
    if (isTaskRef(ref)) return estimateMs(this.#tasks.get(ref.id)?.estimate);
    return 0;
  }

  /** The time gate's opening, when every condition of it is a time. */
  #opensAt(ref: NodeRef): number | undefined {
    if (isTaskRef(ref) || this.satisfied(ref)) return undefined;
    const gate = this.#gates.get(ref.id);
    if (gate === undefined) return undefined;
    const times = timesOf(gate);
    // Any of: a gate that also waits on something else may open sooner.
    return times.length === gate.conditions.length && times.length > 0
      ? Math.min(...times)
      : undefined;
  }

  /** `max(a, C − t)`'s parts for `ref` (see the module). */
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

  /** `W(t)`: how long from `t` until `ref` can be finished, ms. */
  remaining(ref: NodeRef, t: number): number {
    if (this.satisfied(ref)) return 0;
    const { a, c } = this.form(ref);
    return Math.max(a, c - t);
  }

  // --- deadlines -----------------------------------------------------------------

  /**
   * The pace of `root`'s deadline: calendar ms allowed per ms of estimate,
   * `R0 / W0`. When the estimated work before it has grown past `W0` since
   * (an estimate raised, a task added), the window is shared out over the
   * work as it is now (`R0 / a`): the frozen pace would stretch the larger
   * work past the window and put the first nodes' latest finishes before
   * the deadline was set — every one "now" and overdue. Work done since
   * never speeds it up (the larger of the two). Whether the deadline is
   * behind is `urgency`'s, which keeps `W0` frozen and counts the growth as
   * risk.
   */
  #pace(root: PlanTask): number {
    const deadline = root.deadline!;
    const r0 = Math.max(0, deadline.at - deadline.setAt);
    const work = Math.max(deadline.weight0, this.form(taskRef(root.id)).a);
    return work > 0 ? r0 / work : 1;
  }

  /** The open tasks that carry a deadline of their own. */
  deadlineRoots(): PlanTask[] {
    return [...this.#tasks.values()].filter(
      (one) => one.deadline !== undefined,
    );
  }

  /**
   * Each open node's latest finish from one deadline: the backward pass
   * along the longest path, durations stretched by the deadline's pace.
   */
  #latestFrom(root: PlanTask, paced = true): Map<NodeRef, number> {
    const deadline = root.deadline!;
    // Paced: the time left shared out by the estimates (the schedule the
    // latest finishes show). Not paced: each task its own estimate — the
    // latest a node can finish and the work after it still fit.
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

  /**
   * Every open node's latest finish: the earliest of its own deadline and
   * each one derived from a deadline after it, with the deadline it comes
   * from.
   */
  latestFinish(): Map<NodeRef, LatestFinish> {
    const out = new Map<NodeRef, LatestFinish>();
    for (const root of this.deadlineRoots())
      for (const [ref, at] of this.#latestFrom(root)) {
        const before = out.get(ref);
        if (before === undefined || at < before.at)
          out.set(ref, { at, from: root.id });
      }
    return out;
  }

  /** `W0` for a deadline set on `id` now. */
  weightNow(id: TaskId, now: number): number {
    return this.remaining(taskRef(id), now);
  }

  /** How a deadline stands now, and when it will be behind (see the module). */
  urgency(id: TaskId, now: number): Urgency | undefined {
    const task = this.#tasks.get(id);
    const deadline = task?.deadline;
    if (task === undefined || deadline === undefined) return undefined;
    const ref = taskRef(id);
    const { a, c, steps } = this.form(ref);
    // W0 is frozen when the deadline is set, so work added since counts as
    // risk. A time gate's wait is calendar time, not work: one placed
    // after the deadline was set would otherwise read as work that was never
    // in W0, and a gate an hour off made a three-day deadline "behind". So
    // W0 takes the time gate's span as it stood when the deadline was set
    // (C − setAt), when that is the larger.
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
    // Late only when a time gate opens after the latest it can, the work
    // after it at its own estimate: the paced finishes share the whole
    // window out, so the first node's is the moment the deadline was set,
    // and every time gate opening after that read as late.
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
      task: id,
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

  /**
   * The deepest unsatisfied gates the waiting tasks wait on, that are
   * stalled (past their expected time), each with the waiting tasks it holds up. A runnable task
   * nobody is moving is not here: the invariant says it at once
   * (`stalled`, `invariant.ts`).
   */
  stalledRoots(now: number): StalledRoot[] {
    const roots = new Map<GateRef, Set<TaskId>>();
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
          (roots.get(pred) ?? roots.set(pred, new Set()).get(pred)!).add(
            task.id,
          );
        }
      };
      walk(taskRef(task.id));
    }
    const out: StalledRoot[] = [];
    for (const [ref, waiters] of roots) {
      const expect = this.expectAt(ref.id);
      if (expect === undefined || now < expect) continue;
      out.push({ ref, blocks: [...waiters].sort((a, b) => a - b) });
    }
    return out.sort((a, b) => byName(nodeText(a.ref), nodeText(b.ref)));
  }

  /** When the next open gate becomes stalled, if any will without anything moving. */
  nextStallAt(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#gates.values()) {
      if (this.gateState(gate.id) !== "open") continue;
      const expect = this.expectAt(gate.id);
      if (expect !== undefined) times.push(expect);
    }
    return nextAfter(now, times);
  }

  /** When the next open time gate opens. */
  nextGateTime(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#gates.values()) {
      if (this.gateState(gate.id) !== "open") continue;
      times.push(...timesOf(gate));
    }
    return nextAfter(now, times);
  }

  // --- scopes ------------------------------------------------------------------------

  /** The open tasks that may run at once and change the same paths. */
  scopeConflicts(): ScopeConflict[] {
    const open = [...this.#tasks.values()].filter(
      (one) => (one.scope ?? []).length > 0,
    );
    const out: ScopeConflict[] = [];
    for (let i = 0; i < open.length; i += 1)
      for (let j = i + 1; j < open.length; j += 1) {
        const pair = [open[i]!, open[j]!].sort((x, y) => x.id - y.id);
        const [a, b] = [pair[0]!, pair[1]!];
        const scopes = overlappingScopes(a.scope ?? [], b.scope ?? []);
        if (scopes.length === 0) continue;
        if (!this.unordered(taskRef(a.id), taskRef(b.id))) continue;
        out.push({
          a: a.id,
          b: b.id,
          scopes,
        });
      }
    return out.sort((x, y) => x.a - y.a || x.b - y.b);
  }
}

/** Refuse an edge that names a node not there, or closes a cycle. */
export function checkEdge(plan: Plan, from: NodeRef, to: NodeRef): void {
  for (const ref of [from, to])
    if (!plan.has(ref)) refuse(`${refWords(ref)} は計画にありません。`);
  const cycle = plan.cycleIf(from, to);
  if (cycle !== undefined)
    refuse(
      `${refWords(from)} の後に ${refWords(to)} を置くと循環になります: ${cycle.map(refWords).join(" → ")} (互いにいつまでも待ちます)。`,
    );
}

export function sameEdge(one: PlanEdge, other: PlanEdge): boolean {
  return one.from === other.from && one.to === other.to;
}

/** Every node `next` leads to from `ref`, step by step. */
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
