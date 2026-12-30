import { SCREENED } from "./ruleCards.js";
import { headOf } from "./cutText.js";
import { type GitHubItem, sameItem } from "./github.js";
import { hasWords } from "./hasWords.js";
import { mintId, type TaskId, type GateId } from "./ids.js";
import { type GateNumber, gateMark } from "./orchestrationNumbers.js";
import type { TasksFile } from "./tasksFile.js";
import { cutGate, planOf, withEdges, touched, gateIn } from "./tasksPlan.js";
import {
  GATEABLE,
  BY_TAKES,
  GATE_CONDITIONS_MAX,
  GateTermError,
  type GateTerm,
  type Satisfier,
  checkedGate,
  type ItemChange,
  KINDS_SAID,
  GATE_NEEDS_BY,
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
import { type SpelledVerb } from "./verbCards.js";

/** Saying a gate still waits takes what was looked at. */
export const GATE_WAIT_NOTE =
  'task gate wait には --note "<確かめたこと>" を付けてください: 何を確かめ、まだ満たされていなかったか。';

/** The most that is kept of a gate's note: what it waits for, or what was checked. */
export const GATE_NOTE_LIMIT = 500;

/** `note` as a gate keeps it. */
export function gateNote(note: string): string {
  return headOf(note.trim(), GATE_NOTE_LIMIT);
}

/** A gate as `task gate new` asks for one. */
export interface NewGate extends Pick<Gate, "conditions" | "note" | "expect"> {
  readonly by: Satisfier | undefined;
  /** At least one. */
  readonly before: readonly NodeRef[];
  readonly after?: readonly NodeRef[];
}

/**
 * A gate that waits for nothing, or for more than it may; `verb`: what asks for
 * it.
 */
export function conditionsChecked(
  until: readonly GateTerm[],
  verb: SpelledVerb,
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

export function beforeChecked(before: readonly unknown[]): void {
  if (before.length === 0)
    throw new GateTermError(
      "task gate new には --before <task> を付けてください: ゲートを待つ作業です。",
    );
}

const timesOnly = (conditions: readonly GateTerm[]): boolean =>
  conditions.every((one) => one.kind === "time");

/** `which`: the gate, in the refusal. */
function clockChecked(
  by: Satisfier,
  conditions: readonly GateTerm[],
  which: string,
): void {
  if (by.kind === "clock" && !timesOnly(conditions))
    throw new GateTermError(
      `--by clock は時刻だけのゲート用です。${which}には時刻でない条件があります。満たす者を同じコマンドの --by で指定してください: ${BY_TAKES}。何も変えていません。`,
    );
}

/**
 * As `task gate edit --until` gives them, whole: each `changed:` item it had
 * already keeps what it is compared against (`since`).
 */
function conditionsEdited(
  was: readonly GateTerm[],
  until: readonly GateTerm[],
): readonly GateTerm[] {
  conditionsChecked(until, "task gate edit");
  return until.map((one) => {
    if (one.kind !== "changed") return one;
    const kept = was.find(
      (old) => old.kind === "changed" && sameItem(old.item, one.item),
    );
    return kept?.kind === "changed" && kept.since !== undefined
      ? { ...one, since: kept.since }
      : one;
  });
}

/** Its satisfier is the task it holds or one after it: it would hold nothing. */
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
        `${plan.mark(gateRef(id))} は行き詰まります: ${why}。ほかに満たす者を --by で指定してください。何も変えていません。`,
      );
  }
}

/**
 * For gates in `ids` being added or put before more work. Gates already there
 * are held to the rule too (`Gates.keepGatesConsistent`).
 */
export function refuseGates(
  file: TasksFile,
  ids: readonly GateId[],
  ownership?: Ownership,
): void {
  const plan = planOf(file, ownership);
  for (const id of ids) {
    const why = plan.gateRefusal(id);
    if (why !== undefined)
      throw new CardStateRefusal(gateRuleWords(plan.mark(gateRef(id)), why));
  }
}

function gateRuleWords(mark: string, why: string): string {
  return `${mark} は付けられません: ${why}。ゲートを付けられるのは、${GATEABLE}だけ。条件は ${KINDS_SAID} と --expect です。そうでなければ待たずにタスクの作業を続けるか、要るものをメンバーにエスカレーションで上げさせてください (${SCREENED})。何も変えていません。`;
}

/** What is absent stays as it was. */
export interface GateEdit
  extends Partial<Pick<Gate, "by" | "note" | "expect">> {
  readonly until?: readonly GateTerm[];
}

export interface GateWritten {
  readonly file: TasksFile;
  readonly gate: Gate;
}

export function gateMade(
  file: TasksFile,
  request: NewGate,
  now: number,
  ownership: Ownership | undefined,
  /** The task, or a refusal that says what became of it. */
  requireTask: (id: TaskId) => Task,
): GateWritten {
  const conditions = request.conditions;
  conditionsChecked(conditions, "task gate new");
  beforeChecked(request.before);
  const by: Satisfier | undefined =
    request.by ?? (timesOnly(conditions) ? { kind: "clock" } : undefined);
  if (by === undefined)
    throw new GateTermError(
      `${GATE_NEEDS_BY}マスターではない (マスターにはエスカレーションで聞く)。動かす者がいないと、作業はいつまでも待ちます。`,
    );
  clockChecked(by, conditions, "このゲート");
  if (by.kind === "task") requireTask(by.taskId);
  const id = mintId<GateId>();
  const number = file.nextNumbers.gate;
  const gate: Gate = {
    id,
    number: number as GateNumber,
    conditions,
    by,
    ...(hasWords(request.note) ? { note: gateNote(request.note) } : {}),
    ...(request.expect === undefined ? {} : { expect: request.expect }),
    createdAt: now,
  };
  const next = withEdges(
    {
      ...file,
      nextNumbers: { ...file.nextNumbers, gate: number + 1 },
      gates: [...file.gates, gate],
    },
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
 * `since`, taken when its gate is armed. Not a change of the plan: nothing
 * moves.
 */
export function gateComparedWith(
  file: TasksFile,
  id: GateId,
  item: GitHubItem,
  since: ItemChange,
): TasksFile {
  const gate = gateIn(file, id);
  if (gate === undefined) return file;
  const conditions = gate.conditions.map((one) =>
    one.kind === "changed" && sameItem(one.item, item)
      ? { ...one, since }
      : one,
  );
  return {
    ...file,
    gates: file.gates.map((one) =>
      one.id === id ? { ...one, conditions } : one,
    ),
  };
}

/** What an edit does to the gate: `docs/orchestrator.md`, "Gates" ("Editing a gate"). */
export function gateEdited(
  file: TasksFile,
  gate: Gate,
  edit: GateEdit,
  now: number,
  ownership: Ownership | undefined,
  requireTask: (id: TaskId) => Task,
): GateWritten {
  const id = gate.id;
  if (edit.by?.kind === "task") requireTask(edit.by.taskId);
  const by = edit.by ?? gate.by;
  const conditions =
    edit.until === undefined
      ? gate.conditions
      : conditionsEdited(gate.conditions, edit.until);
  clockChecked(by, conditions, `編集後の ${gateMark(gate.number)} `);
  const { checked: _checked, ...rest } = gate;
  const next: Gate = {
    ...rest,
    ...(edit.until === undefined && gate.checked !== undefined
      ? { checked: gate.checked }
      : {}),
    by,
    conditions,
    ...(edit.until === undefined ? {} : { conditionsAt: now }),
    ...(edit.expect === undefined ? {} : { expect: edit.expect }),
    ...(edit.note === undefined ? {} : { note: gateNote(edit.note) }),
  };
  const edited = withGate(file, next);
  if (edit.by !== undefined) {
    refuseSelfHeld(edited, [id], ownership);
    const loop = planOf(edited, ownership).satisfierLoop(id);
    if (loop !== undefined)
      throw new PlanError(gateRuleWords(gateMark(gate.number), loop));
  }
  return { file: edited, gate: next };
}

const withGate = (file: TasksFile, gate: Gate): TasksFile => ({
  ...file,
  gates: file.gates.map((one) => (one.id === gate.id ? gate : one)),
});

export function gateFoundUnmet(
  file: TasksFile,
  gate: Gate,
  note: string,
  now: number,
): GateWritten {
  const id = gate.id;
  if (!checkedGate(gate.conditions))
    throw new GateTermError(
      `${gateMark(gate.number)} は DevHub が自分で読みます (${gate.conditions.map((one) => one.kind).join(", ")})。答えることはありません。`,
    );
  if (planOf(file).gateState(id) !== "open")
    throw new GateTermError(
      `${gateMark(gate.number)} はまだ有効ではありません。その前のものが満たされていないので、聞かれません。`,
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

/** Each task it stood beside has moved. */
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
