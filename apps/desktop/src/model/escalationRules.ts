/**
 * The escalation invariant: **if the person answers "yes" to every open
 * escalation, in any order, nothing breaks** (`docs/orchestrator.md`,
 * "Escalations: yes in any order").
 *
 * - **The recommendation.** Each escalation carries a safe recommendation.
 * - **Independence.** An escalation's footprint is made of the tasks,
 *   scopes and branches it touches. Registration checks overlap and
 *   whether recommendations can be carried out together.
 * - **One per task.** Pending includes screening as well as waiting
 *   and shown. DevHub's own notices may wait for a question to close;
 *   a direct conversation or DevHub bug may supersede pending
 *   escalations on its task.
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
  acceptsReview,
  answerEscalation,
  createEscalation,
  checkMarkdown,
  checkTitle,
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
import { briefProblems } from "./escalationBrief.js";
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
      .map((one) => `%${String(one)}`),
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
      `its action and those of ${pending.map((one) => `!${String(one.id)}`).join(", ")} cannot both be carried out (${error.message}): they are incompatible alternatives — make them one escalation, with each as an --option.`,
    );
  }
}

export interface RaiseOptions {
  /**
   * DevHub's own (a deadline passed): one that overlaps a pending
   * escalation waits after it instead of being refused.
   */
  readonly autoAfter?: boolean;
  /** Whether a task the file no longer holds was one (done, or dropped). */
  readonly finished?: (id: number) => boolean;
  /**
   * `escalation new --replaces N`: pending !N is withdrawn ("merged
   * into !M") and the new one raised in its place, in one write.
   */
  readonly replaces?: number;
  /**
   * DevHub's direct-conversation and DevHub-bug ones: the pending ones on
   * its task are withdrawn as stale ("superseded by !M") and it takes
   * their place (`supersedes`).
   */
  readonly supersede?: true;
}

/** The person talks with the task's agent directly (`direct-mode …`). */
function isDirectModeRule(rule: string | undefined): boolean {
  return rule?.startsWith("direct-mode ") === true;
}

/**
 * A managed agent's permission prompt (`permission agent=… request=…`):
 * it stands beside the task's other questions — the prompt holds the agent
 * now — never after them, and none waits after it.
 */
export function isPermissionRule(rule: string | undefined): boolean {
  return rule?.startsWith("permission ") === true;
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
  // A permission prompt holds its agent until it is answered: it stays.
  if (isPermissionRule(other.rule)) return false;
  if (isDirectModeRule(rule)) return true;
  if (isBugRuleOf(rule))
    return !isDirectModeRule(other.rule) && !isBugRuleOf(other.rule);
  return false;
}

/** The note on one withdrawn by `--replaces`. */
export function mergedNote(into: number): string {
  return `!${String(into)} に統合して取り下げ (merged into !${String(into)})`;
}

/** The note on one a DevHub rule's escalation withdrew (`supersede`). */
export function supersededNote(by: number, rule: string | undefined): string {
  return `!${String(by)} に置き換えて DevHub が取り下げ (superseded by !${String(by)}${rule === undefined ? "" : `, ${rule}`})`;
}

/** The task's own pending escalations, including internal reports. */
export function pendingOnTask(
  file: TasksFile,
  taskId: number,
): readonly Escalation[] {
  return file.escalations.filter(
    (one) => one.taskId === taskId && isPending(one),
  );
}

function escalationDependencies(
  file: TasksFile,
  made: Escalation,
  footprint: EscalationFootprint,
  autoAfter = false,
): Set<number> {
  const after = new Set<number>();
  for (const other of file.escalations) {
    if (other.id === made.id) continue;
    if (isPermissionRule(made.rule) || isPermissionRule(other.rule)) continue;
    if (
      !isPending(other) &&
      (autoAfter ||
        other.taskId !== made.taskId ||
        escalationState(other) !== "returned")
    )
      continue;

    if (other.taskId === made.taskId) {
      if (autoAfter) {
        after.add(other.id);
        continue;
      }
      refuse(
        isDirectModeRule(other.rule)
          ? `%${String(made.taskId)} already has an open escalation: !${String(other.id)}「${other.title}」 — the person is talking with its agent directly. One escalation per task: ask once they close it.`
          : `%${String(made.taskId)} already has an open escalation: !${String(other.id)}「${other.title}」. One escalation per task: combine them and use --replaces ${String(other.id)}, or resolve the open one first.`,
      );
    }

    if (isDirectModeRule(made.rule) || isDirectModeRule(other.rule)) continue;
    const shared = overlapWords(footprint, footprintOfEscalation(other));
    if (shared.length === 0) continue;
    if (irreversible(made) || irreversible(other))
      refuse(
        `${irreversible(made) ? "this one cannot be undone" : `!${String(other.id)} cannot be undone`} and it overlaps !${String(other.id)} (${shared.join(", ")}): an irreversible question stands alone. Ask it once !${String(other.id)} is closed, or fold both into one.`,
      );
    if (autoAfter) {
      after.add(other.id);
      continue;
    }
    refuse(
      `it overlaps open !${String(other.id)}「${other.title}」 (${shared.join(", ")}). Combine alternatives into one escalation or resolve the open one first.`,
    );
  }
  return after;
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
  const task = file.tasks.find((one) => one.id === request.taskId);
  if (task === undefined)
    refuse(
      options.finished?.(request.taskId) === true
        ? `%${String(request.taskId)} is finished: an escalation is about open work.`
        : `there is no %${String(request.taskId)}.`,
    );
  if (task.done !== undefined)
    refuse(`%${String(task.id)} is done: an escalation is about open work.`);
  for (const id of request.about ?? [])
    if (
      !file.tasks.some((one) => one.id === id) &&
      options.finished?.(id) !== true
    )
      refuse(`--about: there is no %${String(id)}.`);
  const made = createEscalation(file.nextEscalation, request, now);
  const id = file.nextEscalation;
  // Withdrawn first, in this same write: the one it is merged with
  // (`--replaces`), or, for a superseding one, the stale ones on its task.
  const replaced = new Map<number, string>();
  if (options.replaces !== undefined) {
    const old = file.escalations.find((one) => one.id === options.replaces);
    if (
      old === undefined ||
      (!isPending(old) && escalationState(old) !== "returned")
    )
      refuse(
        `--replaces !${String(options.replaces)}: there is no pending escalation with that id.`,
      );
    if (isDirectModeRule(old.rule))
      refuse(
        `--replaces !${String(old.id)}: it is the person's direct conversation with the agent; only they close it.`,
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
  const after = escalationDependencies(
    file,
    made,
    footprint,
    options.autoAfter,
  );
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
  const escalation: Escalation = {
    ...made,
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

/** Resubmit a returned escalation as a new question by its original member. */
export function reviseEscalation(
  file: TasksFile,
  id: number,
  member: string,
  changes: { readonly markdown: string; readonly title?: string },
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const old = file.escalations.find((one) => one.id === id);
  if (
    old === undefined ||
    escalationState(old) !== "returned" ||
    old.returned?.member !== member
  )
    refuse(
      `!${String(id)} can only be revised by the member it was returned to.`,
    );
  const task = file.tasks.find((one) => one.id === old.taskId);
  if (
    task === undefined ||
    task.done !== undefined ||
    !task.agents.some((agent) => agent.agentId === member)
  )
    refuse(`!${String(id)} must still belong to the member's open task.`);
  const { returned: _returned, after: _after, ...rest } = old;
  const escalation: Escalation = {
    ...rest,
    id: file.nextEscalation,
    createdAt: now,
    title: changes.title === undefined ? old.title : checkTitle(changes.title),
    question: {
      ...old.question,
      at: now,
      markdown: checkMarkdown(changes.markdown),
    },
    screening: { by: member },
    premise: { tasks: {}, branches: old.premise?.branches ?? {}, at: now },
  };
  const next = {
    ...file,
    escalations: file.escalations.filter((one) => one.id !== id),
  };
  escalationDependencies(next, escalation, footprintOfEscalation(escalation));
  checkActionsTogether(next, escalation.recommendation?.action, now);
  return {
    file: {
      ...next,
      nextEscalation: escalation.id + 1,
      escalations: [...next.escalations, escalation],
    },
    escalation,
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
  if (passed.recommendation === undefined)
    refuse(
      `!${String(id)} has no recommendation. Resolve it with the team or return it for a recommendation and a reversibility declaration.`,
    );
  if (
    passed.recommendation.reversible &&
    passed.review !== true &&
    passed.secret !== true
  )
    refuse(
      `!${String(id)} can be undone. Answer it for the person or return it. Release is for irreversible decisions, completion reviews, and requests for credentials or secrets.`,
    );
  const problems = briefProblems({
    title: passed.title,
    body: passed.question.markdown,
    links: passed.links,
    options: passed.question.options ?? [],
    review: passed.review === true,
  });
  if (problems.length > 0)
    refuse(
      `!${String(id)} does not stand alone. Return it to the member. ${problems.join(" ")}`,
    );
  if ((passed.after ?? []).length === 0) {
    escalationDependencies(file, passed, footprintOfEscalation(passed));
    checkActionsTogether(file, passed.recommendation.action, now);
  }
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
      `%${String(task)} has open !${String(asked.id)}「${asked.title}」: it waits on the answer, not on a gate, so no gate goes before it while the question is open. Once it is answered or withdrawn, add the gate then if it is still needed.`,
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
      (dep) =>
        dep === undefined ||
        dep.withdrawn !== undefined ||
        dep.returned !== undefined,
    );
    if (goneAt >= 0) {
      escalations[index] = withdrawEscalation(
        one,
        `前提の質問 !${String((one.after ?? [])[goneAt] ?? "?")} が取り下げられたので取り下げ`,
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
    if (task === undefined) out.push(`%${id} がなくなった`);
    else if (task.premiseRev !== rev)
      out.push(
        `%${id} が変わった (rev ${String(rev)} → ${String(task.premiseRev)})`,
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
    throw new PlanError(`there is no %${String(action.task)}.`);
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
      words: `%${String(task.id)} の期限を ${new Date(action.at).toISOString()} にした`,
    };
  }
  if (action.kind === "after") {
    const after = parseNodeRef(action.after);
    if (after === undefined)
      throw new PlanError(`${action.after} is not a node of the plan.`);
    return {
      file: withEdges(file, [{ from: after, to: taskRef(task.id) }], now),
      words: `%${String(task.id)} を ${refWords(after)} の後にした`,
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
  choice?: string,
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
  if (choice !== undefined && !isOpen(found))
    refuse("A quick reply can only answer an open escalation.");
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
  const base = answerEscalation(one, markdown, now, choice);
  const decision = choice ?? markdown;
  const recommended = one.recommendation !== undefined && isYes(one, decision);
  const yes = one.review === true ? acceptsReview(one, decision) : recommended;
  if (!yes) {
    const answered = base;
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
  const action = recommended ? one.recommendation?.action : undefined;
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
