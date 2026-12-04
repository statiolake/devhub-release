/**
 * The plan: the orchestrator's work as a directed acyclic graph
 * (`docs/orchestrator.md`, "The plan").
 *
 * **Nodes** are tasks (`model/tasks.ts`: work someone does) and gates
 * (`Gate`: something the work after it waits for — a time, an Issue or
 * pull request, checks, a command, a party's word — with who satisfies
 * it, `model/gateConditions.ts`). **An edge `from → to` means "to after
 * from"**: `to` may not start until `from` is satisfied (a task done, a
 * gate met). A node may have several predecessors (a join) and several
 * successors; the graph may be disconnected (a forest). An edge that would
 * close a cycle is refused when it is registered (`cycleIf`).
 *
 * **Waiting is derived, never set.** An open task with an unsatisfied
 * predecessor is *waiting*; one whose predecessors are all satisfied is
 * *runnable* — the only kind the orchestrator dispatches. A gate is
 * *waiting* while a predecessor is unsatisfied, *open* (armed: its
 * condition is read) once they all are, and *met* once its condition held
 * (latched: it is not unmet again).
 *
 * **Weights.** A task's estimate is S, M or L — `ESTIMATE_UNITS` units,
 * M (1 unit) when none is given — and one unit is `UNIT_MS` of an agent's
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
 * of its own deadline and every derived one. A task with neither is
 * **unplaced**.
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

import type { DecoyName } from "./decoys.js";
import {
  GATE_CHECK_EVERY_MS,
  checkedGate,
  isPerson,
  satisfierFrom,
  conditionFrom,
  GATE_LANE_KINDS,
  type GateCondition,
  type Satisfier,
} from "./gateConditions.js";
import { heldWords, type CardsState } from "./cardTree.js";

// --- the pieces ------------------------------------------------------------------

/** `t12` a task, `g3` a gate: a node as the plan names it. */
export type NodeRef = `t${number}` | `g${number}`;

/** An edge: `to` after `from`. */
export interface PlanEdge {
  readonly from: NodeRef;
  readonly to: NodeRef;
}

export type Estimate = "S" | "M" | "L";

export const ESTIMATES: readonly Estimate[] = ["S", "M", "L"];

/** Units of work per estimate; none given is M, one unit. */
export const ESTIMATE_UNITS: Readonly<Record<Estimate, number>> = {
  S: 0.5,
  M: 1,
  L: 2,
};

/** One unit of estimated work: two hours of an agent's. */
export const UNIT_MS = 2 * 3_600_000;

/**
 * How long an open gate is expected to take, by its kind, from when it is
 * armed (its predecessors all satisfied), unless it says (`--expect`):
 * checks a run or two; an Issue or pull request a few days of someone's
 * review; a command a day; a party's word two days. A time gate is
 * expected when it opens, with a grace for the timer.
 */
export const GATE_EXPECT_MS = {
  checks: 2 * 3_600_000,
  item: 3 * 86_400_000,
  cmd: 86_400_000,
  external: 2 * 86_400_000,
  timeGrace: 10 * 60_000,
} as const;

/** A task's own deadline, with the denominators frozen when it was set. */
export interface Deadline {
  readonly at: number;
  /** When it was set: `R0 = at − setAt`. */
  readonly setAt: number;
  /** Its remaining weight when it was set, ms: `W0`. */
  readonly weight0: number;
  /** The escalation DevHub raised when it passed (once per deadline). */
  readonly escalated?: number;
}

/** A gate: a node that is not work, and who satisfies it. */
export interface Gate {
  /** A small number, said `gate=3` (`g3`); never reused. */
  readonly id: number;
  /** Any of: the first met satisfies it. */
  readonly conditions: readonly GateCondition[];
  readonly by: Satisfier;
  readonly note?: string;
  /** How long it is expected to take once armed (`--expect`), ms. */
  readonly expectMs?: number;
  /** Or when it is expected by, absolute (`--expect <datetime>`). */
  readonly expectAt?: number;
  readonly createdAt: number;
  /** Met, once (latched), and how. */
  readonly satisfied?: { readonly at: number; readonly how: string };
  /** Made from a 待機 task's wait (`taskMigration.ts`): its satisfier is a guess. */
  readonly migrated?: true;
  /** Its last "still not" (`task gate wait`): when, and what was checked. */
  readonly checked?: { readonly at: number; readonly note: string };
}

/** A task as the plan reads it. */
/** An Issue's or pull request's URL as a key: no case, suffix or fragment. */
export function itemKey(link: string): string | undefined {
  const item = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/(?:pull|issues)\/\d+/iu.exec(
    link.trim(),
  );
  return item === null ? undefined : item[0].toLowerCase();
}

export interface PlanTask {
  readonly id: number;
  readonly title: string;
  /** Its Issues, pull requests and other links (a gate on them is its own). */
  readonly links?: readonly string[];
  readonly done?: { readonly at: number };
  readonly estimate?: Estimate;
  readonly deadline?: Deadline;
  readonly scope?: readonly string[];
  readonly createdAt: number;
}

export interface PlanInput {
  readonly tasks: readonly PlanTask[];
  readonly gates: readonly Gate[];
  readonly edges: readonly PlanEdge[];
  /**
   * Task `id`'s cards (`model/cardTree.ts`): its Issue and pull requests, by key, which of
   * them GitHub has not been read for, and its standing from them.
   * Undefined: nothing wired to read cards from (no GitHub source).
   */
  readonly cards?: (id: number) => PlanCards | undefined;
  /** False: the gate rule is not applied (a test's world with no board). */
  readonly gateRule?: () => boolean;
}

/** A task's cards as the plan reads them (`PlanInput.cards`). */
export interface PlanCards {
  /** Its cards: its Issue and its pull requests, by key. */
  readonly cardKeys: readonly string[];
  /** Those not read from GitHub yet. */
  readonly unread: readonly string[];
  readonly state: CardsState;
}

/** What the gate rule reads from GitHub and settings (`Plan.gateRefusal`). */
export type Ownership = Pick<PlanInput, "cards" | "gateRule">;

export class PlanError extends Error {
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

export function taskRef(id: number): NodeRef {
  return `t${String(id)}` as NodeRef;
}

export function gateRef(id: number): NodeRef {
  return `g${String(id)}` as NodeRef;
}

/** `12`, `#12`, `t12`, `%12` a task; `g3`, `gate=3` a gate. */
export function parseNodeRef(text: string): NodeRef | undefined {
  const trimmed = text.trim();
  const gate = /^(?:g|gate=)(\d{1,9})$/u.exec(trimmed);
  if (gate !== null && Number(gate[1]) >= 1) return gateRef(Number(gate[1]));
  const task = /^(?:%|#|t|T|task=)?(\d{1,9})$/u.exec(trimmed);
  if (task !== null && Number(task[1]) >= 1) return taskRef(Number(task[1]));
  return undefined;
}

export function refId(ref: NodeRef): number {
  return Number(ref.slice(1));
}

export function isTaskRef(ref: NodeRef): boolean {
  return ref.startsWith("t");
}

/** `%12` or `gate=3`, as a line says it. */
export function refWords(ref: NodeRef): string {
  return isTaskRef(ref)
    ? `%${String(refId(ref))}`
    : `gate=${String(refId(ref))}`;
}

export function estimateMs(estimate: Estimate | undefined): number {
  return ESTIMATE_UNITS[estimate ?? "M"] * UNIT_MS;
}

/** Edges, each once, read back; any that does not read is left out. */
export function edgesFrom(value: unknown): readonly PlanEdge[] {
  if (!Array.isArray(value)) return [];
  const kept: PlanEdge[] = [];
  for (const one of value) {
    if (typeof one !== "object" || one === null) continue;
    const record = one as Record<string, unknown>;
    const from = parseNodeRef(String(record["from"] ?? ""));
    const to = parseNodeRef(String(record["to"] ?? ""));
    if (from === undefined || to === undefined || from === to) continue;
    if (kept.some((edge) => edge.from === from && edge.to === to)) continue;
    kept.push({ from, to });
  }
  return kept;
}

/** A gate read back; undefined when it does not read. */
export function gateFrom(value: unknown): Gate | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const id = record["id"];
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1)
    return undefined;
  const conditions = Array.isArray(record["conditions"])
    ? record["conditions"].flatMap((one: unknown) => {
        const read = conditionFrom(one);
        return read === undefined ? [] : [read];
      })
    : [];
  const by = satisfierFrom(record["by"]);
  const createdAt = record["createdAt"];
  if (conditions.length === 0 || by === undefined) return undefined;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt))
    return undefined;
  const satisfied = record["satisfied"];
  const num = (key: string) =>
    typeof record[key] === "number" && Number.isFinite(record[key])
      ? { [key]: record[key] }
      : {};
  return {
    id,
    conditions,
    by,
    ...(typeof record["note"] === "string" && record["note"] !== ""
      ? { note: record["note"] }
      : {}),
    ...num("expectMs"),
    ...num("expectAt"),
    // A per-gate `checkEveryMs` stored before is ignored: one cadence.
    ...(typeof record["checked"] === "object" &&
    record["checked"] !== null &&
    typeof (record["checked"] as Record<string, unknown>)["at"] === "number"
      ? {
          checked: {
            at: (record["checked"] as Record<string, number>)["at"]!,
            note: String(
              (record["checked"] as Record<string, unknown>)["note"] ?? "",
            ),
          },
        }
      : {}),
    createdAt,
    ...(typeof satisfied === "object" &&
    satisfied !== null &&
    typeof (satisfied as Record<string, unknown>)["at"] === "number"
      ? {
          satisfied: {
            at: (satisfied as Record<string, number>)["at"]!,
            how: String((satisfied as Record<string, unknown>)["how"] ?? ""),
          },
        }
      : {}),
    ...(record["migrated"] === true ? { migrated: true as const } : {}),
  } as Gate;
}

// --- scopes ---------------------------------------------------------------------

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
      "a scope is a path or an area (apps/desktop/src/main/orchestrator/, docs/orchestrator.md), not empty.",
    );
  if (trimmed.length > 300) refuse("a scope is at most 300 characters.");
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
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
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

export type TaskPlanState = "done" | "waiting" | "runnable";
export type GatePlanState = "met" | "waiting" | "open";

export interface Urgency {
  readonly task: number;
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

export interface StalledRoot {
  readonly ref: NodeRef;
  /** Why it is stalled, as a line says it. */
  readonly why: string;
  /** The waiting tasks it holds up, nearest first. */
  readonly blocks: readonly number[];
  /** Who satisfies it. */
  readonly by: Satisfier;
}

export interface ScopeConflict {
  readonly a: number;
  readonly b: number;
  readonly scopes: readonly string[];
}

export class Plan {
  readonly #tasks = new Map<number, PlanTask>();
  readonly #gates = new Map<number, Gate>();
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
    return isTaskRef(ref)
      ? this.#tasks.has(refId(ref))
      : this.#gates.has(refId(ref));
  }

  task(id: number): PlanTask | undefined {
    return this.#tasks.get(id);
  }

  gate(id: number): Gate | undefined {
    return this.#gates.get(id);
  }

  nodes(): NodeRef[] {
    return [
      ...[...this.#tasks.keys()].map(taskRef),
      ...[...this.#gates.keys()].map(gateRef),
    ];
  }

  preds(ref: NodeRef): readonly NodeRef[] {
    return this.#preds.get(ref) ?? [];
  }

  succs(ref: NodeRef): readonly NodeRef[] {
    return this.#succs.get(ref) ?? [];
  }

  title(ref: NodeRef): string {
    if (isTaskRef(ref)) return this.#tasks.get(refId(ref))?.title ?? "";
    return "";
  }

  /** A task done, a gate met. */
  satisfied(ref: NodeRef): boolean {
    if (isTaskRef(ref)) return this.#tasks.get(refId(ref))?.done !== undefined;
    const gate = this.#gates.get(refId(ref));
    // A gate only the work it holds could satisfy holds nothing (`selfHeld`).
    return (
      gate?.satisfied !== undefined ||
      (gate !== undefined && this.selfHeld(gate.id) !== undefined)
    );
  }

  /**
   * Why gate `id` would deadlock, if it would: a satisfier that is the task
   * it holds or one after it. Read whenever the plan is (a gate like that
   * holds nothing, `satisfied`); what a gate may wait on is checked once,
   * when it is added (`gateRefusal`).
   */
  selfHeld(id: number): string | undefined {
    const known = (this.#selfHeld ??= new Map()).get(id);
    if (known !== undefined) return known === "" ? undefined : known;
    const why = this.#selfHeldWhy(id);
    this.#selfHeld.set(id, why ?? "");
    return why;
  }

  #selfHeld: Map<number, string> | undefined;

  #selfHeldWhy(id: number): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || gate.satisfied !== undefined) return undefined;
    const ref = gateRef(id);
    for (const after of this.succs(ref)) {
      if (!isTaskRef(after)) continue;
      const own = [after, ...this.descendants(after)].filter(isTaskRef);
      const ids = new Set(own.map(refId));
      if (gate.by.kind === "task" && ids.has(gate.by.task))
        return gate.by.task === refId(after)
          ? `its satisfier (--by %${String(gate.by.task)}) is the task it holds`
          : `its satisfier (--by %${String(gate.by.task)}) comes after the task it holds (%${String(refId(after))})`;
    }
    return undefined;
  }

  /**
   * Why gate `id` may not be added, if it may not (the gate rule,
   * `docs/orchestrator.md`, "Gates"). Each task it holds must be
   * **blocked** by its cards (every one blocked or closed, one blocked) or
   * have **no card** (a plain task); a card not read yet refuses. It takes
   * `cmd:`, `time:`, `external:` and `changed:`, the last only on an Issue
   * or pull request outside the held tasks' own cards (waiting on our
   * own change is not waiting). A `--by %X` whose waits (X's gates and
   * predecessors, and their satisfiers, transitively) lead back to a held
   * task is refused: nobody would ever satisfy it. Checked when a gate is
   * added or put before more work, and kept after: a gate that no longer
   * meets it is removed, with its reason
   * (`OrchestratorService.#keepGatesConsistent`).
   */
  gateRefusal(id: number): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || gate.satisfied !== undefined) return undefined;
    const held = this.succs(gateRef(id)).filter(isTaskRef).map(refId);
    const chain = this.satisfierLoop(id);
    if (chain !== undefined) return chain;
    // Nothing wired to read cards from (no GitHub source): no rule.
    if (this.input.cards === undefined || this.input.gateRule?.() === false)
      return undefined;
    for (const condition of gate.conditions)
      if (condition.kind.startsWith("checks"))
        return `${condition.kind}: is gone: a pull request's checks are notified as they settle, not waited on. ${GATE_LANE_KINDS}`;
    const own = new Set<string>();
    for (const task of held) {
      const cards = this.input.cards(task);
      if (cards === undefined) continue;
      for (const key of cards.cardKeys) own.add(key);
      if (cards.unread.length > 0)
        return `%${String(task)}'s card ${cards.unread[0]!} has not been read from GitHub yet: whether the task is blocked is not known`;
      if (cards.state.kind === "workable")
        return `%${String(task)} has a workable card (open, assigned to the person, and no workflow state holds it): it is driven, not waited on`;
      if (cards.state.kind === "closed")
        return `%${String(task)}'s workflow is complete: it is not blocked — DevHub closes it (the completion evaluator)`;
      if (cards.state.kind === "undecided")
        return `%${String(task)}'s workflow step is not decided (ステップ未確定): nothing says it is blocked — settle its step first (task workflow enter)`;
      if (cards.state.kind === "held")
        return `%${String(task)} is not blocked: its cards are ${heldWords(cards.state.why)} (waiting by itself, with no gate)`;
    }
    for (const condition of gate.conditions) {
      if (condition.kind === "changed") {
        const key = itemKey(condition.item);
        if (key !== undefined && own.has(key))
          return `changed:${condition.item} is the task's own card: waiting on our own change is not waiting. Wait on what is outside it (cmd:, external:, time:, or changed: on someone else's Issue or pull request)`;
        continue;
      }
      if (
        condition.kind !== "cmd" &&
        condition.kind !== "time" &&
        condition.kind !== "external"
      )
        return `${condition.kind}: is not allowed. ${GATE_LANE_KINDS}`;
    }
    return undefined;
  }

  /**
   * Why gate `id`'s `--by %X` would never be satisfied: X waits (its
   * predecessors, gates and their satisfiers, transitively) on a task the
   * gate holds.
   */
  satisfierLoop(id: number): string | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || gate.by.kind !== "task") return undefined;
    const held = this.succs(gateRef(id)).filter(isTaskRef).map(refId);
    const want = new Set(held);
    const start = taskRef(gate.by.task);
    const seen = new Set<NodeRef>([start]);
    const todo: NodeRef[] = [start];
    for (let one = todo.pop(); one !== undefined; one = todo.pop()) {
      const next: NodeRef[] = [...this.pending(one)];
      if (!isTaskRef(one)) {
        const other = this.#gates.get(refId(one));
        if (
          other !== undefined &&
          other.id !== gate.id &&
          other.by.kind === "task"
        )
          next.push(taskRef(other.by.task));
      }
      for (const ref of next) {
        if (ref === gateRef(gate.id)) continue;
        if (isTaskRef(ref) && want.has(refId(ref)))
          return `its satisfier (--by %${String(gate.by.task)}) itself waits on %${String(refId(ref))}, which the gate holds: nobody would ever satisfy it`;
        if (!seen.has(ref)) {
          seen.add(ref);
          todo.push(ref);
        }
      }
    }
    return undefined;
  }

  /** When it was satisfied, if it is. */
  satisfiedAt(ref: NodeRef): number | undefined {
    if (isTaskRef(ref)) return this.#tasks.get(refId(ref))?.done?.at;
    return this.#gates.get(refId(ref))?.satisfied?.at;
  }

  /** Its predecessors not satisfied yet. */
  pending(ref: NodeRef): NodeRef[] {
    return this.preds(ref).filter((one) => !this.satisfied(one));
  }

  taskState(id: number): TaskPlanState {
    const task = this.#tasks.get(id);
    if (task === undefined || task.done !== undefined) return "done";
    return this.pending(taskRef(id)).length > 0 ? "waiting" : "runnable";
  }

  gateState(id: number): GatePlanState {
    const gate = this.#gates.get(id);
    if (gate === undefined || gate.satisfied !== undefined) return "met";
    return this.pending(gateRef(id)).length > 0 ? "waiting" : "open";
  }

  /** A gate is armed when its predecessors are all satisfied: since when. */
  armedAt(id: number): number | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || this.gateState(id) === "waiting")
      return undefined;
    return Math.max(
      gate.createdAt,
      ...this.preds(gateRef(id)).map((one) => this.satisfiedAt(one) ?? 0),
    );
  }

  /** When an open gate is expected to be met (`GATE_EXPECT_MS`). */
  expectAt(id: number): number | undefined {
    const gate = this.#gates.get(id);
    const armed = this.armedAt(id);
    if (gate === undefined || armed === undefined) return undefined;
    if (gate.expectAt !== undefined) return gate.expectAt;
    if (gate.expectMs !== undefined) return armed + gate.expectMs;
    const times = gate.conditions.flatMap((one) =>
      one.kind === "time" ? [one.at] : [],
    );
    if (times.length === gate.conditions.length)
      return Math.max(armed, Math.min(...times)) + GATE_EXPECT_MS.timeGrace;
    const longest = Math.max(
      ...gate.conditions.map((one) =>
        one.kind === "time"
          ? Math.max(0, one.at - armed) + GATE_EXPECT_MS.timeGrace
          : one.kind === "cmd"
            ? GATE_EXPECT_MS.cmd
            : one.kind === "external"
              ? GATE_EXPECT_MS.external
              : one.kind.startsWith("checks")
                ? GATE_EXPECT_MS.checks
                : GATE_EXPECT_MS.item,
      ),
    );
    return armed + longest;
  }

  /** How often a gate DevHub cannot check is asked about; undefined: it is not. */
  checkEvery(
    id: number,
    everyMs: number = GATE_CHECK_EVERY_MS,
  ): number | undefined {
    const gate = this.#gates.get(id);
    if (gate === undefined || !checkedGate(gate.conditions)) return undefined;
    return everyMs;
  }

  /**
   * When an open gate DevHub cannot check is next due to be asked about:
   * **the first slot of its interval on the wall clock** (every 30
   * minutes: :00 and :30) at least half an interval after it was armed or
   * last answered "still not" (`task gate wait`), whichever is later — so
   * gates with the same interval fall due together and are asked in one
   * `gate.check`. Undefined for any other gate.
   */
  checkDueAt(
    id: number,
    everyMs: number = GATE_CHECK_EVERY_MS,
  ): number | undefined {
    const every = this.checkEvery(id, everyMs);
    const armed = this.armedAt(id);
    if (every === undefined || armed === undefined) return undefined;
    if (this.gateState(id) !== "open") return undefined;
    const checked = this.#gates.get(id)!.checked?.at ?? 0;
    return Math.ceil((Math.max(armed, checked) + every / 2) / every) * every;
  }

  /** When the next open gate's check falls due after `now`, if any. */
  nextCheckAt(
    now: number,
    everyMs: number = GATE_CHECK_EVERY_MS,
  ): number | undefined {
    const times: number[] = [];
    for (const gate of this.#gates.values()) {
      const due = this.checkDueAt(gate.id, everyMs);
      if (due !== undefined && due > now) times.push(due);
    }
    return times.length === 0 ? undefined : Math.min(...times);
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
    const out = new Set<NodeRef>();
    const walk = (at: NodeRef) => {
      for (const one of this.preds(at))
        if (!out.has(one)) {
          out.add(one);
          walk(one);
        }
    };
    walk(ref);
    return out;
  }

  /** Every node after `ref` (transitively). */
  descendants(ref: NodeRef): Set<NodeRef> {
    const out = new Set<NodeRef>();
    const walk = (at: NodeRef) => {
      for (const one of this.succs(at))
        if (!out.has(one)) {
          out.add(one);
          walk(one);
        }
    };
    walk(ref);
    return out;
  }

  // --- weights -------------------------------------------------------------------

  /** A node's own weight in the forward pass: a task's estimate; a gate's nothing. */
  #duration(ref: NodeRef): number {
    if (this.satisfied(ref)) return 0;
    if (isTaskRef(ref))
      return estimateMs(this.#tasks.get(refId(ref))?.estimate);
    return 0;
  }

  /** The time gate's opening, when every condition of it is a time. */
  #opensAt(ref: NodeRef): number | undefined {
    if (isTaskRef(ref) || this.satisfied(ref)) return undefined;
    const gate = this.#gates.get(refId(ref));
    if (gate === undefined) return undefined;
    const times = gate.conditions.flatMap((one) =>
      one.kind === "time" ? [one.at] : [],
    );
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
      (one) => one.done === undefined && one.deadline !== undefined,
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
  latestFinish(): Map<NodeRef, { readonly at: number; readonly from: number }> {
    const out = new Map<NodeRef, { at: number; from: number }>();
    for (const root of this.deadlineRoots())
      for (const [ref, at] of this.#latestFrom(root)) {
        const before = out.get(ref);
        if (before === undefined || at < before.at)
          out.set(ref, { at, from: root.id });
      }
    return out;
  }

  /** The open tasks with neither a deadline of their own nor a derived one. */
  unplaced(): number[] {
    const placed = this.latestFinish();
    return [...this.#tasks.values()]
      .filter((one) => one.done === undefined && !placed.has(taskRef(one.id)))
      .map((one) => one.id)
      .sort((a, b) => a - b);
  }

  /** `W0` for a deadline set on `id` now. */
  weightNow(id: number, now: number): number {
    return this.remaining(taskRef(id), now);
  }

  /** How a deadline stands now, and when it will be behind (see the module). */
  urgency(id: number, now: number): Urgency | undefined {
    const task = this.#tasks.get(id);
    const deadline = task?.deadline;
    if (task === undefined || deadline === undefined || task.done !== undefined)
      return undefined;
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
   * stalled, each with the waiting tasks it holds up. A runnable task
   * nobody is moving is not here: the invariant says it at once
   * (`stalled`, `invariant.ts`).
   */
  stalledRoots(now: number): StalledRoot[] {
    const roots = new Map<NodeRef, Set<number>>();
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
          if (isTaskRef(pred)) continue;
          (roots.get(pred) ?? roots.set(pred, new Set()).get(pred)!).add(
            task.id,
          );
        }
      };
      walk(taskRef(task.id));
    }
    const out: StalledRoot[] = [];
    for (const [ref, waiters] of roots) {
      const why = this.#stalledWhy(refId(ref), now);
      if (why === undefined) continue;
      out.push({
        ref,
        why,
        blocks: [...waiters].sort((a, b) => a - b),
        by: this.#gates.get(refId(ref))!.by,
      });
    }
    return out.sort((a, b) => a.ref.localeCompare(b.ref));
  }

  /** Why an open gate is stalled, if it is: past its expected time. */
  #stalledWhy(id: number, now: number): string | undefined {
    if (this.gateState(id) !== "open") return undefined;
    const gate = this.#gates.get(id)!;
    const why: string[] = [];
    const expect = this.expectAt(id);
    if (expect !== undefined && now >= expect)
      why.push(
        gate.migrated === true && gate.by.kind === "party"
          ? "past its expected time; its satisfier was not known when it was made from a wait (task gate edit --by)"
          : `past its expected time${isPerson(gate.by) ? " (the person's)" : ""}`,
      );
    return why.length === 0 ? undefined : why.join("; ");
  }

  /** When the next open gate becomes stalled, if any will without anything moving. */
  nextStallAt(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#gates.values()) {
      if (this.gateState(gate.id) !== "open") continue;
      const expect = this.expectAt(gate.id);
      if (expect !== undefined) times.push(expect);
    }
    const later = times.filter((t) => t > now);
    return later.length === 0 ? undefined : Math.min(...later);
  }

  /** When the next open time gate opens. */
  nextGateTime(now: number): number | undefined {
    const times: number[] = [];
    for (const gate of this.#gates.values()) {
      if (this.gateState(gate.id) !== "open") continue;
      for (const one of gate.conditions)
        if (one.kind === "time" && one.at > now) times.push(one.at);
    }
    return times.length === 0 ? undefined : Math.min(...times);
  }

  // --- scopes ------------------------------------------------------------------------

  /** The open tasks that may run at once and change the same paths. */
  scopeConflicts(): ScopeConflict[] {
    const open = [...this.#tasks.values()].filter(
      (one) => one.done === undefined && (one.scope ?? []).length > 0,
    );
    const out: ScopeConflict[] = [];
    for (let i = 0; i < open.length; i += 1)
      for (let j = i + 1; j < open.length; j += 1) {
        const a = open[i]!;
        const b = open[j]!;
        const scopes = overlappingScopes(a.scope ?? [], b.scope ?? []);
        if (scopes.length === 0) continue;
        if (!this.unordered(taskRef(a.id), taskRef(b.id))) continue;
        out.push({
          a: Math.min(a.id, b.id),
          b: Math.max(a.id, b.id),
          scopes,
        });
      }
    return out.sort((x, y) => x.a - y.a || x.b - y.b);
  }
}

/** Refuse an edge that names a node not there, or closes a cycle. */
export function checkEdge(plan: Plan, from: NodeRef, to: NodeRef): void {
  if (!plan.has(from)) refuse(`there is no ${refWords(from)} in the plan.`);
  if (!plan.has(to)) refuse(`there is no ${refWords(to)} in the plan.`);
  const cycle = plan.cycleIf(from, to);
  if (cycle !== undefined)
    refuse(
      `${refWords(to)} after ${refWords(from)} makes a cycle: ${cycle.map(refWords).join(" → ")} (each would wait on the next for ever).`,
    );
}
