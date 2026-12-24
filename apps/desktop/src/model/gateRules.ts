/**
 * The rules of the plan's gates: what the store checks when one is made,
 * edited, checked or taken away, and what the tasks file is then. A refusal
 * says what to do instead, and nothing has changed.
 *
 * Pure: on the tasks file, handed `now`.
 */

import {
  gateMark,
  gateId,
  type TaskId,
  type GateId,
} from "./orchestrationIds.js";
import type { TasksFile } from "./tasksFile.js";
import { planOf, withEdges } from "./tasksPlan.js";
import {
  GATE_CONDITIONS_MAX,
  GateTermError,
  type GateTerm,
  type Satisfier,
  checkedGate,
  type ItemChange,
  GATE_KINDS,
} from "./gateTerms.js";
import {
  CardStateRefusal,
  PlanError,
  type NodeRef,
  type Ownership,
  gateRef,
  refId,
  isTaskRef,
  type Gate,
} from "./plan.js";
import type { Task } from "./tasks.js";

/** The most of a note that is kept on a gate: what it waits for, or what was checked. */
export const GATE_NOTE_LIMIT = 500;

/** `note` as a gate keeps it. */
export function gateNote(note: string): string {
  return note.trim().slice(0, GATE_NOTE_LIMIT);
}

/** A gate as `task gate new` asks for one. */
export interface NewGate {
  readonly conditions: readonly GateTerm[];
  readonly by: Satisfier | undefined;
  /** The nodes it holds (at least one). */
  readonly before: readonly NodeRef[];
  readonly after?: readonly NodeRef[];
  readonly note?: string;
  readonly expectMs?: number;
  readonly expectAt?: number;
}

/** Refused: a gate that waits for nothing, or for more than it may; `verb`: what asks for it. */
export function conditionsChecked(
  until: readonly GateTerm[],
  verb: "task gate new" | "task gate edit",
): void {
  if (until.length === 0)
    throw new GateTermError(
      `${verb} には --until <condition> (${GATE_KINDS.map((one) => `${one}:`).join("、")}) を付けてください。`,
    );
  if (until.length > GATE_CONDITIONS_MAX)
    throw new GateTermError(
      `ゲートの --until は ${String(GATE_CONDITIONS_MAX)} 個まで (どれか 1 つで満たす) です。`,
    );
}

/** Refused: a gate that nothing waits for. */
export function beforeChecked(before: readonly NodeRef[]): void {
  if (before.length === 0)
    throw new GateTermError(
      "task gate new には --before <task> を付けてください: ゲートを待つ作業です。",
    );
}

/**
 * A gate's conditions as `task gate edit --until` gives them, whole: checked
 * as a new gate's are (one to `GATE_CONDITIONS_MAX`), each `changed:` item
 * it had already keeping what it is compared against (`since`).
 */
function conditionsEdited(
  was: readonly GateTerm[],
  until: readonly GateTerm[],
): readonly GateTerm[] {
  conditionsChecked(until, "task gate edit");
  return until.map((one) => {
    if (one.kind !== "changed") return one;
    const kept = was.find(
      (old) => old.kind === "changed" && old.item === one.item,
    );
    return kept?.kind === "changed" && kept.since !== undefined
      ? { ...one, since: kept.since }
      : one;
  });
}

/**
 * Refused: a gate in `ids` whose satisfier is the task it holds or one
 * after it (`Plan.selfHeld`): it would hold nothing.
 */
export function refuseSelfHeld(
  file: TasksFile,
  ids: readonly GateId[],
  ownership?: Ownership,
): void {
  const plan = planOf(file, ownership);
  for (const id of ids) {
    const why = plan.selfHeld(id);
    if (why !== undefined)
      throw new PlanError(
        `${gateMark(id)} は行き詰まります: ${why}。ほかに満たす者を --by で指定してください。何も変えていません。`,
      );
  }
}

/**
 * The gate rule (`Plan.gateRefusal`), for gates in `ids` being added or
 * put before more work: each task a gate holds is blocked by its cards, or
 * has none. Gates already there are
 * held to it too (`Gates.keepGatesConsistent`).
 */
export function refuseGates(
  file: TasksFile,
  ids: readonly GateId[],
  ownership?: Ownership,
): void {
  const plan = planOf(file, ownership);
  for (const id of ids) {
    const why = plan.gateRefusal(id);
    if (why !== undefined) throw new CardStateRefusal(gateRuleWords(id, why));
  }
}

/** A refusal of the gate rule, in words: what failed, how to meet it, what else to do. */
function gateRuleWords(id: GateId, why: string): string {
  return `${gateMark(id)} は付けられません: ${why}。ゲートを付けられるのは、止まっている (Issue の Project のワークフローの状態が work = "waiting" か "deferred") タスクか、カードのないタスクだけです。条件は cmd:、external:、time:、changed: と --expect です。そうでなければ待たずにタスクの作業を続けるか、要るものをメンバーにエスカレーションで上げさせてください (マスターのものはスクリーナーを通ってマスターに出ます)。何も変えていません。`;
}

/** What `task gate edit` changes of a gate; what is absent stays. */
export interface GateEdit {
  readonly by?: Satisfier;
  readonly expectMs?: number;
  readonly expectAt?: number;
  readonly note?: string;
  readonly until?: readonly GateTerm[];
}

/**
 * A gate, before `before` (and after `after`): refused with no
 * satisfier (a gate of times alone is the clock's), with nothing it
 * holds, or on a cycle.
 */
export function gateMade(
  file: TasksFile,
  request: NewGate,
  now: number,
  ownership: Ownership | undefined,
  /** Task `id`, or a refusal that says what became of it. */
  requireTask: (id: TaskId) => Task,
): { readonly file: TasksFile; readonly gate: Gate } {
  const conditions = request.conditions;
  conditionsChecked(conditions, "task gate new");
  beforeChecked(request.before);
  const timesOnly = conditions.every((one) => one.kind === "time");
  const by: Satisfier | undefined =
    request.by ?? (timesOnly ? { kind: "clock" } : undefined);
  if (by === undefined)
    throw new GateTermError(
      "ゲートには満たす者を付けてください: --by agent=<id>、--by %<t>、DevHub の外の誰か (--by 'upstream maintainer'。マスターではありません。マスターにはエスカレーションで聞きます)。動かす者がいないと、作業はいつまでも待ちます。",
    );
  if (by.kind === "clock" && !timesOnly)
    throw new GateTermError(
      "--by clock は時刻だけのゲート用です。ほかの条件を満たす者を指定してください。",
    );
  if (by.kind === "task") requireTask(by.task);
  const id = gateId(file.nextGate);
  const gate: Gate = {
    id,
    conditions,
    by,
    ...(request.note === undefined || request.note.trim() === ""
      ? {}
      : { note: gateNote(request.note) }),
    ...(request.expectMs === undefined ? {} : { expectMs: request.expectMs }),
    ...(request.expectAt === undefined ? {} : { expectAt: request.expectAt }),
    createdAt: now,
  };
  const next = withEdges(
    { ...file, nextGate: id + 1, gates: [...file.gates, gate] },
    [
      ...(request.after ?? []).map((from) => ({ from, to: gateRef(id) })),
      ...request.before.map((to) => ({ from: gateRef(id), to })),
    ],
    now,
  );
  refuseSelfHeld(next, [id], ownership);
  refuseGates(next, [id], ownership);
  return { file: next, gate };
}

/**
 * A `changed:` condition's reading to compare against (`since`), taken
 * when its gate is armed. Not a change of the plan: nothing moves.
 */
export function gateComparedWith(
  file: TasksFile,
  id: GateId,
  item: string,
  since: ItemChange,
): TasksFile {
  const gate = file.gates.find((one) => one.id === id);
  if (gate === undefined) return file;
  const conditions = gate.conditions.map((one) =>
    one.kind === "changed" && one.item === item ? { ...one, since } : one,
  );
  return {
    ...file,
    gates: file.gates.map((one) =>
      one.id === id ? { ...one, conditions } : one,
    ),
  };
}

/**
 * Who satisfies it, when it is expected, its note, or its conditions
 * (`--until`, given whole) changed. New
 * conditions are checked as `gateMade` checks them, and counted from
 * the edit: the gate is armed again at `now` at the earliest
 * (`Gate.conditionsAt`: an `--expect` duration, the default expectation
 * and the external check's slot count from it), its last "still not" is
 * dropped (it was about the old ones), and a `changed:` item it had
 * before keeps what it is compared against while a new one is read from
 * the next pass. A clock's gate given more than times needs its `--by`
 * in the same edit: DevHub names no satisfier.
 */
export function gateEdited(
  file: TasksFile,
  gate: Gate,
  edit: GateEdit,
  now: number,
  ownership: Ownership | undefined,
  /** Task `id`, or a refusal that says what became of it. */
  requireTask: (id: TaskId) => Task,
): { readonly file: TasksFile; readonly gate: Gate } {
  const id = gate.id;
  if (edit.by?.kind === "task") requireTask(edit.by.task);
  const by = edit.by ?? gate.by;
  const conditions =
    edit.until === undefined
      ? gate.conditions
      : conditionsEdited(gate.conditions, edit.until);
  if (edit.until !== undefined) {
    const timesOnly = conditions.every((one) => one.kind === "time");
    if (by.kind === "clock" && !timesOnly)
      throw new GateTermError(
        `--by clock は時刻だけのゲート用です。${gateMark(id)} は時計のゲート (時刻だけ) なので、ほかの条件にするなら満たす者を同じ task gate edit の --by で指定してください (agent=<id>、%<t>、DevHub の外の誰か)。何も変えていません。`,
      );
  }
  const { expectMs: _ms, expectAt: _at, checked: _checked, ...rest } = gate;
  const next: Gate = {
    ...rest,
    ...(edit.until === undefined && gate.checked !== undefined
      ? { checked: gate.checked }
      : {}),
    by,
    conditions,
    ...(edit.until === undefined ? {} : { conditionsAt: now }),
    ...(edit.expectMs === undefined && edit.expectAt === undefined
      ? {
          ...(gate.expectMs === undefined ? {} : { expectMs: gate.expectMs }),
          ...(gate.expectAt === undefined ? {} : { expectAt: gate.expectAt }),
        }
      : {
          ...(edit.expectMs === undefined ? {} : { expectMs: edit.expectMs }),
          ...(edit.expectAt === undefined ? {} : { expectAt: edit.expectAt }),
        }),
    ...(edit.note === undefined ? {} : { note: gateNote(edit.note) }),
  };
  const edited = {
    ...file,
    gates: file.gates.map((one) => (one.id === id ? next : one)),
  };
  if (edit.by !== undefined) {
    refuseSelfHeld(edited, [id], ownership);
    const loop = planOf(edited, ownership).satisfierLoop(id);
    if (loop !== undefined) throw new PlanError(gateRuleWords(id, loop));
  }
  return { file: edited, gate: next };
}

/**
 * `task gate wait`: a gate DevHub cannot check was checked and is not
 * met yet — what was checked, and when. Its next check is its interval
 * from now (`Plan.checkDueAt`). Refused on any other gate, one met, and
 * one not armed yet (nothing before it is satisfied: there is nothing to
 * check).
 */
export function gateFoundUnmet(
  file: TasksFile,
  gate: Gate,
  note: string,
  now: number,
): { readonly file: TasksFile; readonly gate: Gate } {
  const id = gate.id;
  if (gate.satisfied !== undefined)
    throw new GateTermError(
      `${gateMark(id)} is met already (${gate.satisfied.how}).`,
    );
  if (!checkedGate(gate.conditions))
    throw new GateTermError(
      `${gateMark(id)} は DevHub が自分で読みます (${gate.conditions.map((one) => one.kind).join(", ")})。答えることはありません。`,
    );
  if (planOf(file).gateState(id) !== "open")
    throw new GateTermError(
      `${gateMark(id)} はまだ有効ではありません。その前のものが満たされていないので、聞かれません。`,
    );
  const text = note.trim();
  if (text === "")
    throw new GateTermError(
      'task gate wait には --note "<確かめたこと>" を付けてください: まだ満たされていない根拠です。',
    );
  const next: Gate = {
    ...gate,
    checked: { at: now, note: gateNote(text) },
  };
  return {
    file: {
      ...file,
      gates: file.gates.map((one) => (one.id === id ? next : one)),
    },
    gate: next,
  };
}

/** Gate `id` taken away with its edges: each task it stood beside has moved. */
export function withoutGate(
  file: TasksFile,
  id: GateId,
  now: number,
): TasksFile {
  const ref = gateRef(id);
  const touched = new Set(
    file.edges
      .filter((edge) => edge.from === ref || edge.to === ref)
      .flatMap((edge) => [edge.from, edge.to])
      .filter(isTaskRef)
      .map(refId),
  );
  return {
    ...file,
    gates: file.gates.filter((one) => one.id !== id),
    edges: file.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
    tasks: file.tasks.map((one) =>
      touched.has(one.id) ? { ...one, rev: one.rev + 1, updatedAt: now } : one,
    ),
  };
}
