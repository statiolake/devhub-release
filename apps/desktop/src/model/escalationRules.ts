/**
 * The escalation invariant: **if the person answers "yes" to every open
 * escalation, in any order, nothing breaks** (`docs/orchestrator.md`,
 * "Escalations: yes in any order").
 *
 * - **The recommendation.** Every escalation carries one
 *   (`Recommendation`): "yes" means take it, so it is safe to carry out on
 *   its own. With no safe one the question is not ready; it is refused,
 *   and goes back to the plan as an investigation or a split.
 * - **Independence.** An escalation's **footprint** is the tasks it is
 *   about (its own, `--about`, what its action touches, and for a deadline
 *   every task before it, whose work the deadline rests on), the scopes
 *   (declared, and its tasks') and the branches (`--branch`). Two open
 *   escalations never share any of it: at registration one that would is
 *   refused — two incompatible alternatives are one escalation with both
 *   as options — or, when its question depends on the other's answer,
 *   waits after it (`--after esc=X`, `waiting`), shown once the other is
 *   closed and nothing open overlaps it. Together, their actions must be
 *   acyclic. An irreversible one (force-push, delete, publish) may not
 *   overlap any other pending escalation at all.
 * - **Revalidation.** Its premise — each footprint task's `rev` when it was
 *   shown, each branch's head as given — is checked again when "yes"
 *   arrives. Moved: nothing is carried out; it is withdrawn (`stale`), the
 *   orchestrator is told and asks again if it still needs to.
 * - **Idempotence.** An answer to one already closed (or not shown yet)
 *   changes nothing: a duplicate or reordered delivery is a no-op.
 *
 * Because the footprints of the open ones are disjoint and an action only
 * writes inside its own footprint, the "yes" of one cannot move another's
 * premise, and the end state is the same in every order.
 *
 * Pure: on the tasks file, handed `now` and the branch heads.
 */

import {
  EscalationError,
  answerEscalation,
  createEscalation,
  escalationState,
  isOpen,
  isPending,
  isYes,
  withdrawEscalation,
  type Escalation,
  type EscalationAction,
  type EscalationFootprint,
  type NewEscalation,
} from "./escalations.js";
import {
  PlanError,
  isTaskRef,
  overlappingScopes,
  parseNodeRef,
  refId,
  refWords,
  taskRef,
} from "./plan.js";
import { planOf, setDeadline, withEdges, type TasksFile } from "./tasks.js";

/** A branch's head now, by name; undefined when it cannot be read. */
export type BranchHeads = (branch: string) => string | undefined;

function refuse(message: string): never {
  throw new EscalationError(message);
}

/** `NAME@SHA` as given to `--branch`. */
export function parseBranch(text: string): { name: string; head: string } {
  const match = /^([^\s@]+)@([0-9a-f]{7,40})$/iu.exec(text.trim());
  if (match === null)
    refuse(
      `--branch is NAME@SHA (the branch and its head now: git rev-parse NAME), not ${JSON.stringify(text)}.`,
    );
  return { name: match[1]!, head: match[2]!.toLowerCase() };
}

/** The tasks an action writes, and those it rests on. */
function actionTasks(file: TasksFile, action: EscalationAction): number[] {
  if (action.kind === "deadline") {
    const plan = planOf(file);
    return [
      action.task,
      ...[...plan.ancestors(taskRef(action.task))].filter(isTaskRef).map(refId),
    ];
  }
  if (action.kind === "after") {
    const after = parseNodeRef(action.after);
    return [
      action.task,
      ...(after !== undefined && isTaskRef(after) ? [refId(after)] : []),
    ];
  }
  return [action.task];
}

/** What a new escalation touches (see the module). */
export function footprintOf(
  file: TasksFile,
  request: Pick<
    NewEscalation,
    "taskId" | "about" | "scopes" | "branches" | "recommendation"
  >,
): EscalationFootprint {
  const action = request.recommendation.action;
  const tasks = [
    ...new Set([
      request.taskId,
      ...(request.about ?? []),
      ...(action === undefined ? [] : actionTasks(file, action)),
    ]),
  ].sort((a, b) => a - b);
  const named = new Set([request.taskId, ...(request.about ?? [])]);
  const scopes = [
    ...new Set([
      ...(request.scopes ?? []),
      ...file.tasks
        .filter((one) => named.has(one.id))
        .flatMap((one) => one.scope ?? []),
    ]),
  ].sort();
  const branches = [
    ...new Set((request.branches ?? []).map((one) => parseBranch(one).name)),
  ].sort();
  return { tasks, scopes, branches };
}

/** An escalation from before footprints touches its task. */
export function footprintOfEscalation(one: Escalation): EscalationFootprint {
  return one.footprint ?? { tasks: [one.taskId], scopes: [], branches: [] };
}

/** What two footprints share, as a line says each; empty: independent. */
export function overlapWords(
  a: EscalationFootprint,
  b: EscalationFootprint,
): string[] {
  return [
    ...a.tasks
      .filter((one) => b.tasks.includes(one))
      .map((one) => `task=${String(one)}`),
    ...overlappingScopes(a.scopes, b.scopes).map((one) => `scope ${one}`),
    ...a.branches
      .filter((one) => b.branches.includes(one))
      .map((one) => `branch ${one}`),
  ];
}

function irreversible(one: {
  readonly recommendation?: { reversible: boolean };
}) {
  return one.recommendation !== undefined && !one.recommendation.reversible;
}

/**
 * `extra` with the pending escalations' edge actions, applied together:
 * refused when it cannot be carried out on its own, or not together with
 * them (incompatible alternatives).
 */
function checkActionsTogether(
  file: TasksFile,
  extra: EscalationAction | undefined,
  now: number,
): void {
  if (extra?.kind !== "after") return;
  try {
    applyAction(file, extra, now);
  } catch (error: unknown) {
    if (!(error instanceof PlanError)) throw error;
    refuse(`its action cannot be carried out: ${error.message}`);
  }
  const pending = file.escalations.filter(
    (one) => isPending(one) && one.recommendation?.action?.kind === "after",
  );
  let next = file;
  for (const one of pending)
    try {
      next = applyAction(next, one.recommendation!.action!, now).file;
    } catch (error: unknown) {
      if (!(error instanceof PlanError)) throw error;
    }
  try {
    applyAction(next, extra, now);
  } catch (error: unknown) {
    if (!(error instanceof PlanError)) throw error;
    refuse(
      `its action and those of ${pending.map((one) => `esc=${String(one.id)}`).join(", ")} cannot both be carried out (${error.message}): they are incompatible alternatives — make them one escalation, with each as an --option.`,
    );
  }
}

export interface RaiseOptions {
  /**
   * DevHub's own (a deadline passed): one that overlaps a pending
   * escalation waits after it instead of being refused.
   */
  readonly autoAfter?: boolean;
}

/** The file with escalation `request` registered (see the module), and it. */
export function raiseEscalation(
  file: TasksFile,
  request: NewEscalation,
  now: number,
  options: RaiseOptions = {},
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const task = file.tasks.find((one) => one.id === request.taskId);
  if (task === undefined)
    refuse(`there is no task #${String(request.taskId)}.`);
  if (task.done !== undefined)
    refuse(
      `task #${String(task.id)} is done: an escalation is about open work.`,
    );
  for (const id of request.about ?? [])
    if (!file.tasks.some((one) => one.id === id))
      refuse(`--about: there is no task #${String(id)}.`);
  const made = createEscalation(file.nextEscalation, request, now);
  const footprint = footprintOf(file, request);
  const after = new Set(made.after ?? []);
  for (const id of after) {
    const dep = file.escalations.find((one) => one.id === id);
    if (dep === undefined || !isPending(dep))
      refuse(
        `--after esc=${String(id)}: ${dep === undefined ? "there is no such escalation" : `it is ${escalationState(dep)} already`}; a question after a closed one is asked on its own.`,
      );
  }
  for (const other of file.escalations.filter(isPending)) {
    const shared = overlapWords(footprint, footprintOfEscalation(other));
    if (shared.length === 0) continue;
    if (irreversible(made) || irreversible(other))
      refuse(
        `${irreversible(made) ? "this one cannot be undone" : `esc=${String(other.id)} cannot be undone`} and it overlaps esc=${String(other.id)} (${shared.join(", ")}): an irreversible question stands alone. Ask it once esc=${String(other.id)} is closed, or fold both into one.`,
      );
    if (after.has(other.id) || escalationState(other) === "waiting") continue;
    if (options.autoAfter === true) {
      after.add(other.id);
      continue;
    }
    refuse(
      `it overlaps open esc=${String(other.id)}「${other.title}」 (${shared.join(", ")}), and "yes" to both in either order must break nothing: if they are alternatives, make them one escalation (withdraw esc=${String(other.id)}, then one escalation with each as an --option); if this question depends on its answer, add --after esc=${String(other.id)} (shown once that one is answered).`,
    );
  }
  checkActionsTogether(file, made.recommendation?.action, now);
  const branches = Object.fromEntries(
    (request.branches ?? []).map((one) => {
      const branch = parseBranch(one);
      return [branch.name, branch.head];
    }),
  );
  const waiting = after.size > 0;
  const escalation: Escalation = {
    ...made,
    footprint,
    ...(after.size === 0 ? {} : { after: [...after].sort((a, b) => a - b) }),
    premise: {
      tasks: waiting ? {} : revs(file, footprint),
      branches,
      at: now,
    },
  };
  return {
    file: {
      ...file,
      nextEscalation: file.nextEscalation + 1,
      escalations: [...file.escalations, escalation],
    },
    escalation,
  };
}

function revs(
  file: TasksFile,
  footprint: EscalationFootprint,
): Record<string, number> {
  return Object.fromEntries(
    file.tasks
      .filter((one) => footprint.tasks.includes(one.id))
      .map((one) => [String(one.id), one.rev]),
  );
}

/**
 * The waiting escalations whose turn came: each whose dependencies are all
 * answered and that no open one overlaps is shown, its premise recorded
 * now; one whose dependency was withdrawn is withdrawn with it (its
 * question rested on that answer).
 */
export function activateWaiting(file: TasksFile, now: number): TasksFile {
  const escalations = [...file.escalations];
  for (let index = 0; index < escalations.length; index += 1) {
    const one = escalations[index]!;
    if (escalationState(one) !== "waiting") continue;
    const deps = (one.after ?? []).map((id) =>
      escalations.find((other) => other.id === id),
    );
    const gone = deps.find(
      (dep) => dep === undefined || escalationState(dep) === "withdrawn",
    );
    if (gone !== undefined || deps.some((dep) => dep === undefined)) {
      escalations[index] = withdrawEscalation(
        one,
        `前提の質問 esc=${String(gone?.id ?? "?")} が取り下げられたので取り下げ`,
        now,
      );
      continue;
    }
    if (deps.some((dep) => dep !== undefined && isPending(dep))) continue;
    const footprint = footprintOfEscalation(one);
    if (
      escalations.some(
        (other) =>
          other.id !== one.id &&
          isOpen(other) &&
          overlapWords(footprint, footprintOfEscalation(other)).length > 0,
      )
    )
      continue;
    escalations[index] = {
      ...one,
      activatedAt: now,
      premise: {
        tasks: revs(file, footprint),
        branches: one.premise?.branches ?? {},
        at: now,
      },
    };
  }
  return { ...file, escalations };
}

/** How `one`'s premise moved since it was asked; empty: it holds. */
export function premiseProblems(
  file: TasksFile,
  one: Escalation,
  heads: BranchHeads,
): string[] {
  const premise = one.premise;
  if (premise === undefined) return [];
  const out: string[] = [];
  for (const [id, rev] of Object.entries(premise.tasks)) {
    const task = file.tasks.find((candidate) => String(candidate.id) === id);
    if (task === undefined) out.push(`task=${id} がなくなった`);
    else if (task.rev !== rev)
      out.push(
        `task=${id} が変わった (rev ${String(rev)} → ${String(task.rev)})`,
      );
  }
  for (const [name, head] of Object.entries(premise.branches)) {
    const now = heads(name)?.toLowerCase();
    if (now === undefined) out.push(`branch ${name} の先頭を読めない`);
    else if (!now.startsWith(head) && !head.startsWith(now))
      out.push(
        `branch ${name} が動いた (${head.slice(0, 7)} → ${now.slice(0, 7)})`,
      );
  }
  return out;
}

/** What DevHub carries out of a recommendation, and its words. */
export function applyAction(
  file: TasksFile,
  action: EscalationAction,
  now: number,
): { readonly file: TasksFile; readonly words: string } {
  const task = file.tasks.find((one) => one.id === action.task);
  if (task === undefined)
    throw new PlanError(`there is no task #${String(action.task)}.`);
  if (action.kind === "deadline") {
    if (action.at <= now)
      throw new PlanError("the deadline it would set has passed.");
    const weight0 = planOf(file).weightNow(task.id, now);
    const next = setDeadline(task, { at: action.at, setAt: now, weight0 }, now);
    return {
      file: {
        ...file,
        tasks: file.tasks.map((one) => (one.id === task.id ? next : one)),
      },
      words: `task=${String(task.id)} の期限を ${new Date(action.at).toISOString()} にした`,
    };
  }
  if (action.kind === "after") {
    const after = parseNodeRef(action.after);
    if (after === undefined)
      throw new PlanError(`${action.after} is not a node of the plan.`);
    return {
      file: withEdges(file, [{ from: after, to: taskRef(task.id) }], now),
      words: `task=${String(task.id)} を ${refWords(after)} の後にした`,
    };
  }
  throw new PlanError("an escalation's action is a deadline or an edge.");
}

export type AnswerOutcome =
  /** Closed already, or not shown yet: nothing changed. */
  | { readonly kind: "unchanged"; readonly state: string }
  /** Words, not "yes": recorded, for the orchestrator to act on. */
  | { readonly kind: "answered" }
  /** "Yes", the premise held: taken, DevHub's part carried out. */
  | { readonly kind: "accepted"; readonly executed?: string }
  /** "Yes" on a premise that moved: nothing carried out, withdrawn. */
  | { readonly kind: "stale"; readonly reasons: readonly string[] };

/** The person's answer to escalation `id`, applied (see the module). */
export function answerInFile(
  file: TasksFile,
  id: number,
  markdown: string,
  now: number,
  heads: BranchHeads,
): {
  readonly file: TasksFile;
  readonly escalation: Escalation;
  readonly outcome: AnswerOutcome;
} {
  const one = file.escalations.find((candidate) => candidate.id === id);
  if (one === undefined)
    refuse(
      `there is no escalation #${String(id)}. Run 'devhub --tell escalation list'.`,
    );
  if (!isOpen(one))
    return {
      file,
      escalation: one,
      outcome: { kind: "unchanged", state: escalationState(one) },
    };
  const replace = (base: TasksFile, next: Escalation) =>
    activateWaiting(
      {
        ...base,
        escalations: base.escalations.map((candidate) =>
          candidate.id === id ? next : candidate,
        ),
      },
      now,
    );
  const yes = one.recommendation !== undefined && isYes(one, markdown);
  if (!yes) {
    const answered = answerEscalation(one, markdown, now);
    return {
      file: replace(file, answered),
      escalation: answered,
      outcome: { kind: "answered" },
    };
  }
  let reasons = premiseProblems(file, one, heads);
  let applied: { file: TasksFile; words?: string } = { file };
  const action = one.recommendation?.action;
  if (reasons.length === 0 && action !== undefined)
    try {
      applied = applyAction(file, action, now);
    } catch (error: unknown) {
      if (!(error instanceof PlanError || error instanceof EscalationError))
        throw error;
      reasons = [`推奨を実行できない: ${error.message}`];
    }
  if (reasons.length > 0) {
    const withdrawn = withdrawEscalation(
      one,
      `「はい」が届いたが前提が変わっていたので実行せず取り下げ: ${reasons.join("; ")}`,
      now,
      reasons,
    );
    return {
      file: replace(file, withdrawn),
      escalation: withdrawn,
      outcome: { kind: "stale", reasons },
    };
  }
  const base = answerEscalation(one, markdown, now);
  const answered: Escalation = {
    ...base,
    answer: {
      ...base.answer!,
      accepted: true,
      ...(applied.words === undefined ? {} : { executed: applied.words }),
    },
  };
  return {
    file: replace(applied.file, answered),
    escalation: answered,
    outcome: {
      kind: "accepted",
      ...(applied.words === undefined ? {} : { executed: applied.words }),
    },
  };
}
