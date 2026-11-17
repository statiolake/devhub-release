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
 * fixed when the deadline was set. A task's latest finish is the earliest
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
 * unsatisfied nodes — runnable tasks, open gates, and the task a gate
 * names as its satisfier — and only those are nudged, never the waiters.
 * *Stalled* is a runnable task with no agent at work and no progress for
 * `STALL_TASK_MS`, or an open gate past its expected time.
 *
 * **Scopes.** A task declares the paths or areas it changes. Two open
 * tasks that are not ordered (neither reaches the other, so they may run
 * in parallel) and whose scopes overlap are a **scope conflict** until an
 * edge orders them or an integration task (`integrates` both) is planned
 * to bring their changes together.
 *
 * Pure: no clock (every reading is handed `now`), no I/O.
 */

import {
  isPerson,
  satisfierFrom,
  conditionFrom,
  type GateCondition,
  type Satisfier,
} from "./gateConditions.js";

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

/** A runnable task with no agent at work and no progress for this long is stalled. */
export const STALL_TASK_MS = 2 * 3_600_000;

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
}

/** A task as the plan reads it. */
export interface PlanTask {
  readonly id: number;
  readonly title: string;
  readonly done?: { readonly at: number };
  readonly estimate?: Estimate;
  readonly deadline?: Deadline;
  readonly scope?: readonly string[];
  /** The tasks whose changes it brings together (an integration task). */
  readonly integrates?: readonly number[];
  readonly createdAt: number;
}

export interface PlanInput {
  readonly tasks: readonly PlanTask[];
  readonly gates: readonly Gate[];
  readonly edges: readonly PlanEdge[];
}

export class PlanError extends Error {
  override readonly name = "PlanError";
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

/** `12`, `#12`, `t12`, `task=12` a task; `g3`, `gate=3` a gate. */
export function parseNodeRef(text: string): NodeRef | undefined {
  const trimmed = text.trim();
  const gate = /^(?:g|gate=)(\d{1,9})$/u.exec(trimmed);
  if (gate !== null && Number(gate[1]) >= 1) return gateRef(Number(gate[1]));
  const task = /^(?:#|t|T|task=)?(\d{1,9})$/u.exec(trimmed);
  if (task !== null && Number(task[1]) >= 1) return taskRef(Number(task[1]));
  return undefined;
}

export function refId(ref: NodeRef): number {
  return Number(ref.slice(1));
}

export function isTaskRef(ref: NodeRef): boolean {
  return ref.startsWith("t");
}

/** `task=12` or `gate=3`, as a line says it. */
export function refWords(ref: NodeRef): string {
  return `${isTaskRef(ref) ? "task" : "gate"}=${String(refId(ref))}`;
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

/** Two scopes overlap when one is the other or lies inside it. */
export function scopesOverlap(a: string, b: string): boolean {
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

/** What a live reading adds for stalls: is anyone at work, and since when nothing moved. */
export interface TaskActivity {
  /** An agent bound to it is at work now. */
  readonly active: boolean;
  /** An escalation on it is open: the person's move, not a stall. */
  readonly answering: boolean;
  /** The last time anything moved on it (an edit, an agent at work), epoch ms. */
  readonly lastProgressAt: number;
}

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
  /** For a gate: who satisfies it. */
  readonly by?: Satisfier;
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
    return this.#gates.get(refId(ref))?.satisfied !== undefined;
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

  /** The pace of a deadline: calendar ms allowed per ms of estimate. */
  static pace(deadline: Deadline): number {
    const r0 = deadline.at - deadline.setAt;
    return deadline.weight0 > 0 ? Math.max(0, r0) / deadline.weight0 : 1;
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
  #latestFrom(root: PlanTask): Map<NodeRef, number> {
    const deadline = root.deadline!;
    const pace = Plan.pace(deadline);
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
    const w0 = deadline.weight0 > 0 ? deadline.weight0 : 1;
    const r0 = Math.max(1, deadline.at - deadline.setAt);
    const h = steps.length === 0 ? 0 : Math.min(...steps) / 2;
    const work = (t: number) => (Math.max(a, c - t) - h) / w0;
    const time = (t: number) => Math.max(0, deadline.at - t) / r0;
    const behindAt = (t: number) => work(t) > time(t);
    const remaining = this.remaining(ref, now);
    const latest = this.#latestFrom(task);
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
   * The deepest unsatisfied nodes the waiting tasks wait on, that are
   * stalled, each with the waiting tasks it holds up. A gate whose
   * satisfier is an open task leads on to that task.
   */
  stalledRoots(
    now: number,
    activity: (id: number) => TaskActivity | undefined,
  ): StalledRoot[] {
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
          (roots.get(pred) ?? roots.set(pred, new Set()).get(pred)!).add(
            task.id,
          );
          // An open gate is driven by its satisfier: a task, followed on.
          if (!isTaskRef(pred)) {
            const by = this.#gates.get(refId(pred))?.by;
            if (by?.kind === "task" && !this.satisfied(taskRef(by.task))) {
              const satisfier = taskRef(by.task);
              if (this.has(satisfier) && !seen.has(satisfier)) {
                seen.add(satisfier);
                if (this.pending(satisfier).length > 0) walk(satisfier);
                else
                  (
                    roots.get(satisfier) ??
                    roots.set(satisfier, new Set()).get(satisfier)!
                  ).add(task.id);
              }
            }
          }
        }
      };
      walk(taskRef(task.id));
    }
    const out: StalledRoot[] = [];
    for (const [ref, waiters] of roots) {
      const why = this.#stalledWhy(ref, now, activity);
      if (why === undefined) continue;
      const gate = isTaskRef(ref) ? undefined : this.#gates.get(refId(ref));
      out.push({
        ref,
        why,
        blocks: [...waiters].sort((a, b) => a - b),
        ...(gate === undefined ? {} : { by: gate.by }),
      });
    }
    return out.sort((a, b) => a.ref.localeCompare(b.ref));
  }

  #stalledWhy(
    ref: NodeRef,
    now: number,
    activity: (id: number) => TaskActivity | undefined,
  ): string | undefined {
    if (isTaskRef(ref)) {
      const live = activity(refId(ref));
      if (live === undefined || live.active || live.answering) return undefined;
      const idle = now - live.lastProgressAt;
      return idle >= STALL_TASK_MS
        ? `no agent at work, nothing moved for ${String(Math.floor(idle / 60_000))}m`
        : undefined;
    }
    const id = refId(ref);
    if (this.gateState(id) !== "open") return undefined;
    const expect = this.expectAt(id);
    if (expect === undefined || now < expect) return undefined;
    const gate = this.#gates.get(id)!;
    if (gate.migrated === true && gate.by.kind === "party")
      return "past its expected time; its satisfier was not known when it was made from a wait (task gate edit --by)";
    return `past its expected time${isPerson(gate.by) ? " (the person's)" : ""}`;
  }

  /** When the next node becomes stalled, if any will without anything moving. */
  nextStallAt(
    now: number,
    activity: (id: number) => TaskActivity | undefined,
  ): number | undefined {
    const times: number[] = [];
    for (const ref of this.nodes()) {
      if (this.satisfied(ref) || this.pending(ref).length > 0) continue;
      if (isTaskRef(ref)) {
        const live = activity(refId(ref));
        if (live === undefined || live.active || live.answering) continue;
        if (this.succs(ref).every((one) => this.satisfied(one))) continue;
        times.push(live.lastProgressAt + STALL_TASK_MS);
      } else {
        const expect = this.expectAt(refId(ref));
        if (expect !== undefined) times.push(expect);
      }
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

  /**
   * The open tasks that may run at once and change the same paths, that no
   * integration task brings together.
   */
  scopeConflicts(): ScopeConflict[] {
    const open = [...this.#tasks.values()].filter(
      (one) => one.done === undefined && (one.scope ?? []).length > 0,
    );
    const integrated = (a: number, b: number) =>
      [...this.#tasks.values()].some(
        (one) =>
          (one.integrates ?? []).includes(a) &&
          (one.integrates ?? []).includes(b),
      );
    const out: ScopeConflict[] = [];
    for (let i = 0; i < open.length; i += 1)
      for (let j = i + 1; j < open.length; j += 1) {
        const a = open[i]!;
        const b = open[j]!;
        if (a.integrates?.includes(b.id) || b.integrates?.includes(a.id))
          continue;
        const scopes = overlappingScopes(a.scope ?? [], b.scope ?? []);
        if (scopes.length === 0) continue;
        if (!this.unordered(taskRef(a.id), taskRef(b.id))) continue;
        if (integrated(a.id, b.id)) continue;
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
