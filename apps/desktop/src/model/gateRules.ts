/**
 * The rules of the plan's gates: what the store checks when one is made,
 * edited, checked or taken away, and what the tasks file is then. A refusal
 * says what to do instead, and nothing has changed.
 *
 * Pure: on the tasks file, handed `now`.
 */

import { hasWords } from "./hasWords.js";
import {
  gateMark,
  gateId,
  type TaskId,
  type GateId,
} from "./orchestrationIds.js";
import type { TasksFile } from "./tasksFile.js";
import { cutGate, planOf, withEdges, touched, gateIn } from "./tasksPlan.js";
import {
  GATE_CONDITIONS_MAX,
  GateTermError,
  type GateTerm,
  type Satisfier,
  checkedGate,
  type ItemChange,
  KINDS_SAID,
  GATEABLE,
} from "./gateTerms.js";
import {
  CardStateRefusal,
  PlanError,
  type NodeRef,
  type Ownership,
  gateRef,
  type Gate,
} from "./plan.js";
import { type Task } from "./tasks.js";

/** That saying a gate still waits takes what was looked at. */
export const GATE_WAIT_NOTE =
  'task gate wait には --note "<確かめたこと>" を付けてください: 何を確かめ、まだ満たされていなかったか。';

/** The most of a note that is kept on a gate: what it waits for, or what was checked. */
export const GATE_NOTE_LIMIT = 500;

/** `note` as a gate keeps it. */
export function gateNote(note: string): string {
  return note.trim().slice(0, GATE_NOTE_LIMIT);
}

/** A gate as `task gate new` asks for one. */
export interface NewGate
  extends Pick<Gate, "conditions" | "note" | "expectMs" | "expectAt"> {
  readonly by: Satisfier | undefined;
  /** The nodes it holds (at least one). */
  readonly before: readonly NodeRef[];
  readonly after?: readonly NodeRef[];
}

/** Refused: a gate that waits for nothing, or for more than it may; `verb`: what asks for it. */
export function conditionsChecked(
  until: readonly GateTerm[],
  verb: "task gate new" | "task gate edit",
): void {
  if (until.length === 0)
    throw new GateTermError(
      `${verb} には --until <condition> (${KINDS_SAID}) を付けてください。`,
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

const timesOnly = (conditions: readonly GateTerm[]): boolean =>
  conditions.every((one) => one.kind === "time");

/** Refused: the clock as what satisfies a gate (`which`) of more than times. */
function clockChecked(
  by: Satisfier,
  conditions: readonly GateTerm[],
  which: string,
): void {
  if (by.kind === "clock" && !timesOnly(conditions))
    throw new GateTermError(
      `--by clock は時刻だけのゲート用です。${which}には時刻でない条件があります。満たす者を同じコマンドの --by で指定してください (agent=<id>、%<t>、DevHub の外の誰か)。何も変えていません。`,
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
  return `${gateMark(id)} は付けられません: ${why}。ゲートを付けられるのは、${GATEABLE}だけです。条件は external:、time:、changed: と --expect です。そうでなければ待たずにタスクの作業を続けるか、要るものをメンバーにエスカレーションで上げさせてください (マスターのものはスクリーナーを通ってマスターに出ます)。何も変えていません。`;
}

/** What `task gate edit` changes of a gate; what is absent stays. */
export interface GateEdit
  extends Partial<Pick<Gate, "by" | "note" | "expectMs" | "expectAt">> {
  readonly until?: readonly GateTerm[];
}

/** The tasks as a gate's change leaves them, and the gate. */
export interface GateWritten {
  readonly file: TasksFile;
  readonly gate: Gate;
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
): GateWritten {
  const conditions = request.conditions;
  conditionsChecked(conditions, "task gate new");
  beforeChecked(request.before);
  const by: Satisfier | undefined =
    request.by ?? (timesOnly(conditions) ? { kind: "clock" } : undefined);
  if (by === undefined)
    throw new GateTermError(
      "ゲートには満たす者を付けてください: --by agent=<id>、--by %<t>、DevHub の外の誰か (--by 'upstream maintainer'。マスターではありません。マスターにはエスカレーションで聞きます)。動かす者がいないと、作業はいつまでも待ちます。",
    );
  clockChecked(by, conditions, "このゲート");
  if (by.kind === "task") requireTask(by.task);
  const id = gateId(file.nextGate);
  const gate: Gate = {
    id,
    conditions,
    by,
    ...(hasWords(request.note) ? { note: gateNote(request.note) } : {}),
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
  const gate = gateIn(file, id);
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
): GateWritten {
  const id = gate.id;
  if (edit.by?.kind === "task") requireTask(edit.by.task);
  const by = edit.by ?? gate.by;
  const conditions =
    edit.until === undefined
      ? gate.conditions
      : conditionsEdited(gate.conditions, edit.until);
  clockChecked(by, conditions, `編集後の ${gateMark(id)} `);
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
  const edited = withGate(file, next);
  if (edit.by !== undefined) {
    refuseSelfHeld(edited, [id], ownership);
    const loop = planOf(edited, ownership).satisfierLoop(id);
    if (loop !== undefined) throw new PlanError(gateRuleWords(id, loop));
  }
  return { file: edited, gate: next };
}

/** `file` with `gate` in the place of the one of its id. */
const withGate = (file: TasksFile, gate: Gate): TasksFile => ({
  ...file,
  gates: file.gates.map((one) => (one.id === gate.id ? gate : one)),
});

/**
 * `task gate wait`: a gate DevHub cannot check was checked and is not
 * met yet — what was checked, and when. Its next check is its interval
 * from now (`Plan.checkDueAt`). Refused on any other gate, and one
 * not armed yet (nothing before it is satisfied: there is nothing to
 * check).
 */
export function gateFoundUnmet(
  file: TasksFile,
  gate: Gate,
  note: string,
  now: number,
): GateWritten {
  const id = gate.id;
  if (!checkedGate(gate.conditions))
    throw new GateTermError(
      `${gateMark(id)} は DevHub が自分で読みます (${gate.conditions.map((one) => one.kind).join(", ")})。答えることはありません。`,
    );
  if (planOf(file).gateState(id) !== "open")
    throw new GateTermError(
      `${gateMark(id)} はまだ有効ではありません。その前のものが満たされていないので、聞かれません。`,
    );
  const text = note.trim();
  if (text === "") throw new GateTermError(GATE_WAIT_NOTE);
  const next: Gate = {
    ...gate,
    checked: { at: now, note: gateNote(text) },
  };
  return {
    file: withGate(file, next),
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
  const beside = file.edges
    .filter((edge) => edge.from === ref || edge.to === ref)
    .flatMap((edge) => [edge.from, edge.to]);
  return { ...cutGate(file, id), tasks: touched(file.tasks, beside, now) };
}
