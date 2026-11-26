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
 * - **One per task.** At most one escalation is pending (shown, waiting
 *   or screening) **on** a task — whose own task (`taskId`) it is. A second
 *   question on it is refused: the two are combined into one, covering
 *   both (an --option each, or one joint decision), raised with
 *   `--replaces N` (N withdrawn as "merged into esc=M" in the same write).
 *   DevHub's direct-conversation and DevHub-bug ones (`supersede`)
 *   withdraw the pending ones on their task as stale ("superseded by
 *   esc=M") and take their place — a bug one waits behind a direct
 *   conversation or another bug instead; DevHub's other ones (`autoAfter`:
 *   a ladder's end, a deadline, a completion report) wait behind the one
 *   on their task. A file from before the rule may hold several on a
 *   task: kept, never withdrawn for it; what is raised there next follows
 *   the rule. Footprints still keep questions on different tasks apart.
 * - **Revalidation.** Its premise — each footprint task's `premiseRev` (its
 *   substance: title, scope, links, completion; never the plan's
 *   bookkeeping) when it was
 *   shown, each branch's head as given — is watched while it is open: once
 *   it moves, DevHub withdraws it before the person answers
 *   (`withdrawMoved`), and the orchestrator is told on its edge
 *   (`escalation.stale`) and asks again if it still needs
 *   to. It is checked again when an answer arrives: an answer in the race
 *   (the premise moved, not yet seen) carries nothing out, withdraws it
 *   (`stale`), and goes to the orchestrator as the person's answer with
 *   what moved.
 * - **Gates.** Asking means the situation changed: once a question on a
 *   task is shown, the gates directly before the task stop holding it
 *   (`releaseGates`) — it waits on the answer, not on them. The gate's
 *   edge to the task goes, and the gate with it when the task was all it
 *   held; task edges stay. While the question is
 *   shown, no gate may be put directly before the task (`refuseGatesOnAsked`;
 *   the person: 「エスカレ出してるのにはゲートつけれて欲しくないなあ」):
 *   once it is answered or withdrawn, the orchestrator adds one again if
 *   it is still needed. A waiting one releases and refuses from when it
 *   is shown. Releasing is part of asking, not of answering, and plan
 *   bookkeeping: it moves the task's `rev` (a plan edit's), never a
 *   `premiseRev`, so no question's premise moves; a gate that goes is no
 *   edge of anything after it, so its predecessors' `rev`s stay. DevHub's
 *   rule-based ones (`rule`) release as the orchestrator's do; a deadline
 *   one (DevHub's, no `rule`) releases nothing and refuses nothing: the
 *   plan, its gates included, still stands; only its deadline is asked.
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
  TASK_DONE_RULE,
  createEscalation,
  escalationState,
  screenEscalation,
  isOpen,
  isPending,
  isYes,
  withdrawEscalation,
  type Escalation,
  type EscalationAction,
  type EscalationFootprint,
  type NewEscalation,
  type ReleasedGate,
} from "./escalations.js";
import {
  conditionArg,
  conditionUrls,
  conditionShort,
  satisfierArg,
} from "./gateConditions.js";
import {
  PlanError,
  gateRef,
  isTaskRef,
  overlappingScopes,
  parseNodeRef,
  refId,
  refWords,
  taskRef,
} from "./plan.js";
import {
  bumped,
  planOf,
  setDeadline,
  withEdges,
  withoutEmptyGates,
  type Task,
  type TasksFile,
} from "./tasks.js";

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
  /** A done task the file no longer holds (its record): still a task. */
  readonly closedTask?: (id: number) => Task | undefined;
  /**
   * `escalation new --replaces N`: pending esc=N is withdrawn ("merged
   * into esc=M") and the new one raised in its place, in one write.
   */
  readonly replaces?: number;
  /**
   * DevHub's direct-conversation and DevHub-bug ones: the pending ones on
   * its task are withdrawn as stale ("superseded by esc=M") and it takes
   * their place (`supersedes`).
   */
  readonly supersede?: true;
}

/** The person talks with the task's agent directly (`direct-mode …`). */
function isDirectModeRule(rule: string | undefined): boolean {
  return rule?.startsWith("direct-mode ") === true;
}

function isBugRuleOf(rule: string | undefined): boolean {
  return rule?.startsWith("devhub-bug ") === true;
}

/**
 * Whether a superseding escalation with `rule` withdraws pending `other`
 * on its task: a direct conversation withdraws every one (the person is
 * there themselves); a DevHub bug every one but a direct conversation or
 * another DevHub bug (it waits behind those).
 */
function supersedes(rule: string | undefined, other: Escalation): boolean {
  if (isDirectModeRule(rule)) return true;
  if (isBugRuleOf(rule))
    return !isDirectModeRule(other.rule) && !isBugRuleOf(other.rule);
  return false;
}

/** The note on one withdrawn by `--replaces`. */
export function mergedNote(into: number): string {
  return `esc=${String(into)} に統合して取り下げ (merged into esc=${String(into)})`;
}

/** The note on one a DevHub rule's escalation withdrew (`supersede`). */
export function supersededNote(by: number, rule: string | undefined): string {
  return `esc=${String(by)} に置き換えて DevHub が取り下げ (superseded by esc=${String(by)}${rule === undefined ? "" : `, ${rule}`})`;
}

/**
 * The pending escalations **on** task `taskId`: those whose own task it is.
 * At most one is pending per task (`raiseEscalation`); a file from before
 * the rule may hold more, kept as they are.
 */
export function pendingOnTask(
  file: TasksFile,
  taskId: number,
): readonly Escalation[] {
  return file.escalations.filter(
    (one) => one.taskId === taskId && isPending(one),
  );
}

/** The file with escalation `request` registered (see the module), and it. */
export function raiseEscalation(
  given: TasksFile,
  request: NewEscalation,
  now: number,
  options: RaiseOptions = {},
): {
  readonly file: TasksFile;
  readonly escalation: Escalation;
  /** Those it replaced (`replaces`, `supersede`), withdrawn. */
  readonly withdrawn: readonly Escalation[];
} {
  let file = given;
  const task =
    file.tasks.find((one) => one.id === request.taskId) ??
    options.closedTask?.(request.taskId);
  if (task === undefined)
    refuse(`there is no task #${String(request.taskId)}.`);
  if (task.done !== undefined)
    refuse(
      `task #${String(task.id)} is done: an escalation is about open work.`,
    );
  for (const id of request.about ?? [])
    if (
      !file.tasks.some((one) => one.id === id) &&
      options.closedTask?.(id) === undefined
    )
      refuse(`--about: there is no task #${String(id)}.`);
  const made = createEscalation(file.nextEscalation, request, now);
  const id = file.nextEscalation;
  // Withdrawn first, in this same write: the one it is merged with
  // (`--replaces`), or, for a superseding one, the stale ones on its task.
  const replaced = new Map<number, string>();
  if (options.replaces !== undefined) {
    const old = file.escalations.find((one) => one.id === options.replaces);
    if (old === undefined || !isPending(old))
      refuse(
        `--replaces esc=${String(options.replaces)}: there is no pending escalation with that id.`,
      );
    if (isDirectModeRule(old.rule))
      refuse(
        `--replaces esc=${String(old.id)}: it is the person's direct conversation with the agent; only they close it.`,
      );
    replaced.set(old.id, mergedNote(id));
  }
  if (options.supersede === true)
    for (const one of pendingOnTask(file, request.taskId))
      if (supersedes(made.rule, one))
        replaced.set(one.id, supersededNote(id, made.rule));
  if (replaced.size > 0) {
    const escalations = file.escalations.map((one) => {
      const note = replaced.get(one.id);
      if (note === undefined) return one;
      return withdrawEscalation(
        one,
        note,
        now,
        options.supersede === true && options.replaces !== one.id
          ? [note]
          : undefined,
      );
    });
    // What waited after one of them goes with it (`activateWaiting`).
    file = activateWaiting({ ...file, escalations }, now);
  }
  const withdrawn = file.escalations.filter(
    (one, index) =>
      escalationState(one) === "withdrawn" &&
      isPending(given.escalations[index]!),
  );
  const footprint = footprintOf(file, request);
  const after = new Set(made.after ?? []);
  // One per task: a second question on a task with one pending is refused
  // — the two are combined into one — or, DevHub's own (`autoAfter`),
  // waits behind it. A file from before the rule may hold several: kept.
  for (const other of pendingOnTask(file, request.taskId)) {
    if (options.autoAfter === true) {
      after.add(other.id);
      continue;
    }
    refuse(
      isDirectModeRule(other.rule)
        ? `task=${String(request.taskId)} already has an open escalation: esc=${String(other.id)}「${other.title}」 — the person is talking with its agent directly. One escalation per task: ask once they close it.`
        : `task=${String(request.taskId)} already has an open escalation: esc=${String(other.id)}「${other.title}」. One escalation per task: combine them — one escalation that covers both questions (each with its own --option, or one joint decision). Raise it with --replaces ${String(other.id)} (withdraws esc=${String(other.id)} as merged into the new one, in the same step), or withdraw esc=${String(other.id)} first.`,
    );
  }
  // One closed already (no longer held, its id given before: ids go in
  // order) is answered or withdrawn: nothing to wait for, so it is
  // satisfied — the question is asked on its own.
  for (const id of [...after]) {
    const dep = file.escalations.find((one) => one.id === id);
    if (dep !== undefined && isPending(dep)) continue;
    if (dep !== undefined || (id >= 1 && id < file.nextEscalation))
      after.delete(id);
    else refuse(`--after esc=${String(id)}: there is no such escalation.`);
  }
  // Direct mode's escalation decides nothing — the person talks with the
  // agent meanwhile — so it overlaps no question, nor any it.
  // A completion report too (project-items#49): "完了" closes the task and
  // withdraws what is still open on it, so no order of answers breaks
  // anything, and it must always reach the person's board.
  const holdsDirect = (rule: string | undefined) =>
    rule?.startsWith("direct-mode ") === true || rule === TASK_DONE_RULE;
  for (const other of file.escalations.filter(isPending)) {
    if (holdsDirect(made.rule) || holdsDirect(other.rule)) continue;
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
  // Not shown yet: after others it depends on, or with the router to screen.
  const waiting = after.size > 0 || made.screening !== undefined;
  // Shown now: its gates go first, and its premise is taken after.
  const released =
    waiting || !holdsGatesOff(made)
      ? { file, released: [] }
      : releaseGates(file, made.taskId, now);
  const { after: _asked, ...unordered } = made;
  const escalation: Escalation = {
    ...unordered,
    footprint,
    ...(after.size === 0 ? {} : { after: [...after].sort((a, b) => a - b) }),
    premise: {
      tasks: waiting ? {} : revs(released.file, footprint),
      branches,
      at: now,
    },
    ...(released.released.length === 0
      ? {}
      : { gatesReleased: released.released }),
  };
  return {
    file: {
      ...released.file,
      nextEscalation: file.nextEscalation + 1,
      escalations: [...file.escalations, escalation],
    },
    escalation,
    withdrawn,
  };
}

/**
 * The router passes screened escalation `id` to the person (`escalation
 * release`): shown now, or `waiting` for its `after`. Its gates go first
 * and its premise is taken now, as when a question is raised.
 */
export function releaseScreened(
  file: TasksFile,
  id: number,
  by: string,
  reason: string,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const was = file.escalations.find((one) => one.id === id);
  if (was === undefined) refuse(`there is no escalation #${String(id)}.`);
  const passed = screenEscalation(was, by, reason, now);
  let current: TasksFile = {
    ...file,
    escalations: file.escalations.map((one) => (one.id === id ? passed : one)),
  };
  if ((passed.after ?? []).length > 0) {
    current = activateWaiting(current, now);
  } else {
    const footprint = footprintOfEscalation(passed);
    const released = !holdsGatesOff(passed)
      ? { file: current, released: [] }
      : releaseGates(current, passed.taskId, now);
    current = {
      ...released.file,
      escalations: released.file.escalations.map((one) =>
        one.id === id
          ? {
              ...passed,
              premise: {
                tasks: revs(released.file, footprint),
                branches: passed.premise?.branches ?? {},
                at: now,
              },
              ...(released.released.length === 0
                ? {}
                : { gatesReleased: released.released }),
            }
          : one,
      ),
    };
  }
  return {
    file: current,
    escalation: current.escalations.find((one) => one.id === id)!,
  };
}

/**
 * Whether shown escalation `one` takes its task's gates off and keeps new
 * ones off (see the module): every one but a deadline's (DevHub's own
 * with no `rule`), whose question is only the deadline.
 */
export function holdsGatesOff(
  one: Pick<Escalation, "byDevhub" | "rule">,
): boolean {
  return one.byDevhub !== true || one.rule !== undefined;
}

/**
 * Refused when `next` has a gate edge into a task that `file` lacks while
 * that task has a shown question that holds gates off (see the module):
 * it waits on the answer, not on a gate.
 */
export function refuseGatesOnAsked(file: TasksFile, next: TasksFile): void {
  for (const edge of next.edges) {
    if (isTaskRef(edge.from) || !isTaskRef(edge.to)) continue;
    if (file.edges.some((one) => one.from === edge.from && one.to === edge.to))
      continue;
    const task = refId(edge.to);
    const asked = next.escalations.find(
      (one) => one.taskId === task && isOpen(one) && holdsGatesOff(one),
    );
    if (asked === undefined) continue;
    throw new PlanError(
      `task #${String(task)} has open esc=${String(asked.id)}「${asked.title}」: it waits on the answer, not on a gate, so no gate goes before it while the question is open. Once it is answered or withdrawn, add the gate then if it is still needed.`,
    );
  }
}

/**
 * The file with the gates directly before task `taskId` no longer holding
 * it, and them (see the module): each unmet gate's edge to the task taken
 * out, and the gate itself — with its edges in — when the task was all it
 * held. Only the task counts as moved (`rev`). Task edges stay.
 */
export function releaseGates(
  file: TasksFile,
  taskId: number,
  now: number,
): { readonly file: TasksFile; readonly released: readonly ReleasedGate[] } {
  const to = taskRef(taskId);
  const taken = file.edges.filter((edge) => {
    if (edge.to !== to || isTaskRef(edge.from)) return false;
    const gate = file.gates.find((one) => gateRef(one.id) === edge.from);
    return gate !== undefined && gate.satisfied === undefined;
  });
  if (taken.length === 0) return { file, released: [] };
  const cut: TasksFile = {
    ...file,
    edges: file.edges.filter((edge) => !taken.includes(edge)),
    tasks: file.tasks.map((one) =>
      one.id === taskId ? bumped(one, now) : one,
    ),
  };
  // A gate the task was all it held is empty now, and goes (the one rule).
  const next = withoutEmptyGates(cut, now, file);
  const released = taken.map((edge): ReleasedGate => {
    const gate = file.gates.find((one) => gateRef(one.id) === edge.from)!;
    return {
      id: gate.id,
      words: gate.conditions.map(conditionShort).join(" / "),
      until: gate.conditions.map(conditionArg).join(" "),
      ...(() => {
        const urls = gate.conditions.flatMap(conditionUrls);
        return urls.length === 0 ? {} : { urls };
      })(),
      by: satisfierArg(gate.by),
      whole: !next.gates.some((one) => one.id === gate.id),
    };
  });
  return { file: next, released };
}

function revs(
  file: TasksFile,
  footprint: EscalationFootprint,
): Record<string, number> {
  return Object.fromEntries(
    file.tasks
      .filter((one) => footprint.tasks.includes(one.id))
      .map((one) => [String(one.id), one.premiseRev]),
  );
}

/**
 * The waiting escalations whose turn came: each whose dependencies are all
 * answered and that no open one overlaps is shown, its premise recorded
 * now; one whose dependency was withdrawn is withdrawn with it (its
 * question rested on that answer).
 */
export function activateWaiting(file: TasksFile, now: number): TasksFile {
  let current = file;
  const escalations = [...file.escalations];
  for (let index = 0; index < escalations.length; index += 1) {
    const one = escalations[index]!;
    if (escalationState(one) !== "waiting") continue;
    const deps = (one.after ?? []).map((id) =>
      escalations.find((other) => other.id === id),
    );
    // One no longer held was withdrawn: an answered one leaves `after`
    // as it closes (`withoutClosed`).
    const goneAt = deps.findIndex(
      (dep) => dep === undefined || escalationState(dep) === "withdrawn",
    );
    if (goneAt >= 0) {
      escalations[index] = withdrawEscalation(
        one,
        `前提の質問 esc=${String((one.after ?? [])[goneAt] ?? "?")} が取り下げられたので取り下げ`,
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
    // Shown now: its gates go first, and its premise is taken after.
    const released = !holdsGatesOff(one)
      ? { file: current, released: [] }
      : releaseGates(current, one.taskId, now);
    current = released.file;
    escalations[index] = {
      ...one,
      activatedAt: now,
      premise: {
        tasks: revs(current, footprint),
        branches: one.premise?.branches ?? {},
        at: now,
      },
      ...(released.released.length === 0
        ? {}
        : { gatesReleased: released.released }),
    };
  }
  return { ...current, escalations };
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
    else if (task.premiseRev !== rev)
      out.push(
        `task=${id} が変わった (rev ${String(rev)} → ${String(task.premiseRev)})`,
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

/** How a question DevHub withdrew before the person answered begins its note. */
export const WITHDRAWN_MOVED_NOTE = "前提が変わったので DevHub が取り下げ";

/** Whether DevHub withdrew `one` before the person answered (`withdrawMoved`). */
export function withdrawnMoved(one: Escalation): boolean {
  return one.withdrawn?.note?.startsWith(WITHDRAWN_MOVED_NOTE) === true;
}

/**
 * Every open escalation whose premise has moved, withdrawn by DevHub
 * before the person answers it: a task's `rev` moved, or a branch's head
 * moved as read now. A head that cannot be read is not a move here (it is
 * when an answer arrives). Each withdrawn one keeps how (`stale`).
 */
export function withdrawMoved(
  file: TasksFile,
  now: number,
  heads: BranchHeads,
): {
  readonly file: TasksFile;
  readonly withdrawn: readonly Escalation[];
} {
  const withdrawn: Escalation[] = [];
  let escalations = file.escalations;
  for (const one of file.escalations) {
    if (!isOpen(one) || one.premise === undefined) continue;
    const branches = one.premise.branches;
    const reasons = premiseProblems(
      file,
      one,
      (name) => heads(name) ?? branches[name],
    );
    if (reasons.length === 0) continue;
    const next = withdrawEscalation(
      one,
      `${WITHDRAWN_MOVED_NOTE}: ${reasons.join("; ")}`,
      now,
      reasons,
    );
    withdrawn.push(next);
    escalations = escalations.map((candidate) =>
      candidate.id === one.id ? next : candidate,
    );
  }
  if (withdrawn.length === 0) return { file, withdrawn };
  return {
    file: activateWaiting({ ...file, escalations }, now),
    withdrawn,
  };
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
  /**
   * Words, not "yes": recorded, for the orchestrator to act on — with how
   * the premise had moved, if it had (DevHub had not withdrawn it yet).
   */
  | { readonly kind: "answered"; readonly moved?: readonly string[] }
  /** "Yes", the premise held: taken, DevHub's part carried out. */
  | { readonly kind: "accepted"; readonly executed?: string }
  /**
   * "Yes" on a premise that moved (the race: DevHub had not withdrawn it
   * yet): nothing carried out, withdrawn.
   */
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
  let found = file.escalations.find((candidate) => candidate.id === id);
  if (found === undefined)
    refuse(
      `there is no escalation #${String(id)}. Run 'devhub --tell escalation list'.`,
    );
  // The router answers a worker's question for the person before it is shown.
  if (found.screening !== undefined) {
    const { screening: _held, ...shown } = found;
    void _held;
    const unscreened: Escalation = shown;
    found = unscreened;
    file = {
      ...file,
      escalations: file.escalations.map((candidate) =>
        candidate.id === id ? unscreened : candidate,
      ),
    };
  }
  const one = found;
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
    const moved = premiseProblems(file, one, heads);
    return {
      file: replace(file, answered),
      escalation: answered,
      outcome: {
        kind: "answered",
        ...(moved.length === 0 ? {} : { moved }),
      },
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
