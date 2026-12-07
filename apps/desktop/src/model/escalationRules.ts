/**
 * The rules of escalations (`docs/orchestrator.md`, "Escalations"): what
 * the store checks when one is raised, raised again, released, withdrawn
 * or answered.
 *
 * - **Two slots per task, one each: its escalation and its draft.** What
 *   an agent raises (`escalation new`, `task done`) is the task's draft —
 *   not shown, amended by its raiser (`escalation edit`), refused while
 *   one is there — until its raiser's turn stops and the slot is empty
 *   (`promoteDraft`). What DevHub raises is shown at once
 *   (`raiseByDevhub`): the task's escalation when its slot is free, else
 *   on a tracking task made for it (the store's), its condition still
 *   naming the task — never dropped, never mixed into another's. One
 *   stands per DevHub condition.
 * - **An escalation touches no gate, no edge and no plan**: it stops its
 *   task's nagging, and nothing else.
 * - **The premise** (a `proceed`'s). Released, it keeps its task's
 *   `premiseRev` and the pull request's head DevHub read; 「すすめてよい」 on
 *   a premise that moved records nothing (`stale`), and the leader is told
 *   「前提が変わっていた」 with the answer.
 * - **Idempotence.** An answer to one already closed changes nothing.
 *
 * Pure: on the tasks file, handed `now` and the heads.
 */

import {
  DONE_OPTIONS,
  EscalationError,
  KIND_CARDS,
  RETRY_OPTION,
  answerEscalation,
  checkLinks,
  checkMarkdown,
  checkTitle,
  createEscalation,
  escalationState,
  isOpen,
  isDraft,
  isPending,
  isYes,
  kindOptions,
  retryable,
  screenEscalation,
  specialOf,
  standsFor,
  withdrawEscalation,
  type Escalation,
  type EscalationCondition,
  type EscalationKind,
  type NewEscalation,
} from "./escalations.js";
import type { TasksFile } from "./tasks.js";

/** A pull request's head now, by its key; undefined when it cannot be read. */
export type BranchHeads = (branch: string) => string | undefined;

function refuse(message: string): never {
  throw new EscalationError(message);
}

export interface RaiseOptions {
  /** Whether a task the file no longer holds was one (done, or dropped). */
  readonly finished?: (id: number) => boolean;
  /** The agent raising it, whose turn's stop shows its draft; absent: an outside caller. */
  readonly by?: string;
  /**
   * A `proceed` raised straight to the board (the leader's): its pull
   * request's head DevHub read now, by the pull request's key, for its
   * premise, as at release.
   */
  readonly branches?: Readonly<Record<string, string>>;
}

/**
 * The most closed escalations (answered or withdrawn) the store keeps:
 * the board's past, `escalation show`, `escalation reraise`. The oldest
 * goes first.
 */
export const CLOSED_KEPT = 50;

/** The task's pending escalation, if any (one per task). */
export function pendingOn(
  file: TasksFile,
  taskId: number,
): Escalation | undefined {
  return file.escalations.find(
    (one) => one.taskId === taskId && isPending(one),
  );
}

/** The task's draft, if any (one per task). */
export function draftOn(
  file: TasksFile,
  taskId: number,
): Escalation | undefined {
  return file.escalations.find((one) => one.taskId === taskId && isDraft(one));
}

/**
 * The file with an agent's escalation `request` registered as the task's
 * draft (`Escalation.draft`, raised by `by`), and it: refused while the
 * task has a draft — its raiser amends that one (`escalation edit`).
 */
export function raiseEscalation(
  given: TasksFile,
  request: NewEscalation,
  now: number,
  options: RaiseOptions = {},
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const taskId = request.taskId;
  const task = given.tasks.find((one) => one.id === taskId);
  if (task === undefined)
    refuse(
      options.finished?.(taskId) === true
        ? `%${String(taskId)} is finished: an escalation is about open work.`
        : `there is no %${String(taskId)}.`,
    );
  if (task.done !== undefined)
    refuse(`%${String(task.id)} is done: an escalation is about open work.`);
  const draft = draftOn(given, taskId);
  if (draft !== undefined)
    refuse(
      `%${String(taskId)} already has a draft escalation, !${String(draft.id)} (${draft.kind}「${draft.title}」): one draft per task. ${draft.draft?.by !== undefined && draft.draft.by === options.by ? `It is yours: amend it (escalation edit ${String(draft.id)} --title … --body -); it is shown once your turn ends.` : `It is ${draft.draft?.by === undefined ? "an outside caller's" : `${draft.draft.by}'s`}, shown once its raiser stops: end your turn, and raise yours once that one is answered or withdrawn, if it still needs the person.`}`,
    );
  const id = given.nextEscalation;
  const made = onTheBoard(
    given,
    createEscalation(
      id,
      {
        ...request,
        draft: { ...(options.by === undefined ? {} : { by: options.by }) },
      },
      now,
    ),
    now,
    options.branches,
  );
  return {
    file: {
      ...given,
      nextEscalation: id + 1,
      escalations: [...given.escalations, made],
    },
    escalation: made,
  };
}

/** What `escalation edit N` changes of the draft. */
export interface DraftChanges {
  readonly title?: string;
  readonly markdown?: string;
}

/**
 * The file with draft `id` amended by `by` (`escalation edit`): refused
 * when it is not a draft, or `by` did not raise it.
 */
export function editDraft(
  file: TasksFile,
  id: number,
  by: string | undefined,
  changes: DraftChanges,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined) refuse(`there is no escalation !${String(id)}.`);
  if (!isDraft(one))
    refuse(
      `!${String(id)} is ${escalationState(one)}, not a draft: only a draft is amended (it is the person's to answer now; raise what is new as the task's next draft).`,
    );
  if (one.draft?.by !== by)
    refuse(
      `!${String(id)} is ${one.draft?.by === undefined ? "an outside caller's" : `${one.draft.by}'s`} draft: only its raiser amends it.`,
    );
  if (changes.title === undefined && changes.markdown === undefined)
    refuse("escalation edit needs --title or --body.");
  const edited: Escalation = {
    ...one,
    ...(changes.title === undefined
      ? {}
      : { title: checkTitle(changes.title) }),
    ...(changes.markdown === undefined
      ? {}
      : {
          question: {
            ...one.question,
            markdown: checkMarkdown(changes.markdown),
          },
        }),
  };
  return {
    file: {
      ...file,
      escalations: file.escalations.map((each) =>
        each.id === id ? edited : each,
      ),
    },
    escalation: edited,
  };
}

/**
 * The file with draft `id` made its task's escalation (`now`: its hour
 * runs from here): its raiser stopped and the slot empty, which the
 * caller read. A member's waits for the leader's screening, any other is
 * on the board.
 */
export function promoteDraft(
  file: TasksFile,
  id: number,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined || !isDraft(one))
    refuse(`!${String(id)} is not a draft.`);
  const { draft: _draft, ...rest } = one;
  void _draft;
  const promoted: Escalation = {
    ...rest,
    createdAt: now,
    question: { ...rest.question, at: now },
  };
  return {
    file: {
      ...file,
      escalations: file.escalations.map((each) =>
        each.id === id ? promoted : each,
      ),
    },
    escalation: promoted,
  };
}

/** What DevHub raises (`raiseByDevhub`): an escalation on its condition. */
export interface DevhubRaise {
  /**
   * The open task to show it on, when it may be shown there; absent: it
   * names none (DevHub's own, an agent on no task) or may not be shown on
   * it — the store puts it on a tracking task made for it.
   */
  readonly taskId?: number;
  readonly condition: EscalationCondition;
  readonly title: string;
  readonly markdown: string;
  /** The agent it is about, when it is about one. */
  readonly agentId?: string;
  /** Its buttons (a CLI's choices, words for the leader to act on). */
  readonly options?: readonly string[];
  /** What "yes" does (a CLI's choice DevHub would pick, 「リトライ」). */
  readonly recommendation?: Escalation["recommendation"];
  /** Why it is raised, when someone said (the leader's `agent forward --note`). */
  readonly origin?: "devhub" | "leader";
  /** Its links (a `devhub:` link to where the person acts), with labels. */
  readonly links?: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
}

/** What `raiseByDevhub` did. */
export type DevhubRaised =
  /** One stands for the condition already: nothing changed. */
  | { readonly kind: "stands"; readonly escalation: Escalation }
  | { readonly kind: "raised"; readonly escalation: Escalation };

/** What stands for DevHub's `condition` in `file`, if anything. */
export function standingFor(
  file: TasksFile,
  condition: EscalationCondition,
): Escalation | undefined {
  return file.escalations.find((one) => standsFor(one, condition));
}

/**
 * Whether DevHub's raise may be shown on task `taskId` (see the module):
 * it is open and its slot is free (nothing pending on it: shown or
 * screened).
 */
export function slotFree(file: TasksFile, taskId: number): boolean {
  const task = file.tasks.find((one) => one.id === taskId);
  return (
    task !== undefined &&
    task.done === undefined &&
    pendingOn(file, taskId) === undefined
  );
}

/**
 * The file with DevHub's escalation `raise` registered on task `taskId`
 * (see the module): nothing while one stands for its condition; else
 * raised on it — a `devhub_bug` when it has something to run again
 * (`retryable`), else `observed`. The store picks `taskId` (`slotFree`,
 * else a tracking task): one whose slot is taken is a DevHub bug, thrown.
 */
export function raiseByDevhub(
  file: TasksFile,
  raise: DevhubRaise,
  taskId: number,
  now: number,
): { readonly file: TasksFile; readonly raised: DevhubRaised } {
  const standing = standingFor(file, raise.condition);
  if (standing !== undefined)
    return { file, raised: { kind: "stands", escalation: standing } };
  if (!slotFree(file, taskId))
    throw new Error(
      `DevHub bug: DevHub's escalation on ${raise.condition.kind} ${raise.condition.subject} was put on %${String(taskId)}, which is not open or shows one already (one escalation per task).`,
    );
  const retry = retryable(raise.condition);
  const kind = devhubKindOf(raise.condition);
  const options = [
    ...(raise.options ?? []),
    ...(retry && !(raise.options ?? []).includes(RETRY_OPTION)
      ? [RETRY_OPTION]
      : []),
  ];
  const made = createEscalation(
    file.nextEscalation,
    {
      taskId,
      title: raise.title,
      markdown: raise.markdown,
      ...(options.length === 0 ? {} : { options }),
      ...(raise.recommendation === undefined
        ? retry
          ? {
              recommendation: {
                text: `${RETRY_OPTION}: DevHub が失敗したことをやり直す (通知なら数え直してリーダーにもう一度知らせる)`,
                option: RETRY_OPTION,
                reversible: true,
              },
            }
          : {}
        : { recommendation: raise.recommendation }),
      origin: raise.origin ?? "devhub",
      kind,
      ...(raise.agentId === undefined ? {} : { agentId: raise.agentId }),
      ...(raise.links === undefined ? {} : { links: raise.links }),
      ...(raise.linkLabels === undefined
        ? {}
        : { linkLabels: raise.linkLabels }),
      condition: raise.condition,
    },
    now,
  );
  return {
    file: {
      ...file,
      nextEscalation: file.nextEscalation + 1,
      escalations: [...file.escalations, made],
    },
    raised: { kind: "raised", escalation: made },
  };
}

/**
 * The condition DevHub raises a `browser_handover` on: a member's `browser
 * ask` waiting on the person (`browserHandoverMarks`).
 */
export const BROWSER_HANDOVER_CONDITION = "browser_handover";

/**
 * A `browser_handover`'s marks: the agent and when it asked — each ask its
 * own condition, so a new ask is raised afresh and a decline reaches only
 * the ask it was raised on.
 */
export function browserHandoverMarks(agentId: string, since: number): string {
  return `agent=${agentId} since=${String(since)}`;
}

/** The agent and the ask's time a `browser_handover`'s marks name. */
export function readBrowserHandoverMarks(
  marks: string,
): { readonly agentId: string; readonly since: number } | undefined {
  const match = /^agent=(\S+) since=(\d+)$/u.exec(marks);
  if (match === null) return undefined;
  return { agentId: match[1]!, since: Number(match[2]) };
}

/** The condition DevHub raises a `usage_limit` on (`Task.usageWait`). */
export const USAGE_LIMIT_CONDITION = "usage_limit";

/**
 * The kind of what DevHub raises on `condition`: a member stopped at a
 * usage limit is a `usage_limit`; a failure DevHub runs again on
 * 「リトライ」 a `devhub_bug`; anything else an `observed`.
 */
export function devhubKindOf(condition: EscalationCondition): EscalationKind {
  if (condition.kind === USAGE_LIMIT_CONDITION) return "usage_limit";
  if (condition.kind === BROWSER_HANDOVER_CONDITION) return "browser_handover";
  return retryable(condition) ? "devhub_bug" : "observed";
}

/** The file with escalation `id` withdrawn (`note`): closed, kept as it was. */
export function withdrawInFile(
  file: TasksFile,
  id: number,
  note: string | undefined,
  now: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined) refuse(`there is no escalation !${String(id)}.`);
  const withdrawn = withdrawEscalation(one, note, now);
  return {
    file: {
      ...file,
      escalations: file.escalations.map((each) =>
        each.id === id ? withdrawn : each,
      ),
    },
    escalation: withdrawn,
  };
}

/**
 * The file with DevHub's pending escalation `id` moved to task `taskId`
 * (the tracking task the store made for it), its number and its condition
 * (which names the task it was on) kept: one that stands until answered
 * (`devhub_bug`) when no escalation may be shown on its task (its member
 * runs).
 */
export function moveInFile(
  file: TasksFile,
  id: number,
  taskId: number,
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const one = file.escalations.find((each) => each.id === id);
  if (one === undefined) refuse(`there is no escalation !${String(id)}.`);
  if (one.condition === undefined || !isPending(one))
    refuse(`!${String(id)} is not DevHub's pending escalation.`);
  if (!slotFree(file, taskId))
    throw new Error(
      `DevHub bug: !${String(id)} was moved to %${String(taskId)}, which is not open or shows one already (one escalation per task).`,
    );
  const detached: Escalation = { ...one, taskId };
  return {
    file: {
      ...file,
      escalations: file.escalations.map((each) =>
        each.id === id ? detached : each,
      ),
    },
    escalation: detached,
  };
}

/** What `escalation reraise N` changes of the withdrawn one. */
export interface ReraiseChanges {
  readonly title?: string;
  readonly markdown?: string;
  /** Another kind (one stored before the kinds was withdrawn with none). */
  readonly kind?: EscalationKind;
}

/**
 * The escalation to raise again for withdrawn `id` (`escalation reraise`):
 * its kind, step, title, body, links and contact, with `changes`; refused
 * when `id` was not withdrawn (an answered one's follow-up is new).
 * Raising it is `raiseEscalation`'s; its attachments are copied by the
 * caller.
 */
export function reraiseRequest(
  file: TasksFile,
  id: number,
  changes: ReraiseChanges,
): NewEscalation {
  const old = file.escalations.find((one) => one.id === id);
  if (old === undefined)
    refuse(
      `!${String(id)} is not kept any more (the store keeps the last ${String(CLOSED_KEPT)} closed): raise a new one (escalation new --kind …).`,
    );
  if (old.condition !== undefined)
    refuse(
      `!${String(id)} is DevHub's: DevHub raises it again itself while what it raised it on still needs the person.`,
    );
  const state = escalationState(old);
  if (state !== "withdrawn")
    refuse(
      state === "answered"
        ? `!${String(id)} was answered: a follow-up is a new escalation (escalation new --kind …).`
        : `!${String(id)} is ${state}: only a withdrawn escalation is raised again.`,
    );
  const kind = changes.kind ?? old.kind;
  return {
    taskId: old.taskId,
    title: changes.title === undefined ? old.title : checkTitle(changes.title),
    markdown:
      changes.markdown === undefined
        ? old.question.markdown
        : checkMarkdown(changes.markdown),
    ...checkLinks(old.links, old.linkLabels),
    kind,
    origin: old.origin,
    ...(kind === "proceed" && old.step !== undefined ? { step: old.step } : {}),
    ...(kind === "suppress_event" && old.suppress !== undefined
      ? { suppress: old.suppress }
      : {}),
    ...(old.agentId === undefined ? {} : { agentId: old.agentId }),
    ...(kind === "done" ? { options: DONE_OPTIONS } : {}),
  };
}

/**
 * The leader's screening turn releases escalation `id` to the person
 * (`escalation screen … release`): shown now, as the member wrote it, with
 * its kind's buttons; a `proceed`'s premise is taken now. Whether it
 * passes the release checks is the caller's (`releaseProblems`), before.
 */
export function releaseScreened(
  file: TasksFile,
  id: number,
  by: string,
  reason: string,
  now: number,
  /** A `proceed`'s pull request head DevHub read now, by the pull request's key. */
  branches: Readonly<Record<string, string>> = {},
): { readonly file: TasksFile; readonly escalation: Escalation } {
  const was = file.escalations.find((one) => one.id === id);
  if (was === undefined) refuse(`there is no escalation !${String(id)}.`);
  const screened = screenEscalation(was, by, reason, now);
  const options = kindOptions(screened.kind);
  const { premise: _premise, ...rest } = screened;
  void _premise;
  const passed: Escalation = {
    ...rest,
    question: {
      ...rest.question,
      ...(options === undefined ? {} : { options }),
    },
    // A proceed rests on its premise: the task's substance and the pull
    // request's head DevHub read now, checked again when 「すすめてよい」 arrives.
    ...(screened.kind === "proceed"
      ? {
          premise: {
            tasks: revOf(file, screened.taskId),
            branches,
            at: now,
          },
        }
      : {}),
  };
  return {
    file: {
      ...file,
      escalations: file.escalations.map((one) =>
        one.id === id ? passed : one,
      ),
    },
    escalation: passed,
  };
}

/**
 * An escalation raised straight to the board (not held for screening: the
 * leader's, DevHub's, `done`) as a release makes it: its kind's buttons
 * unless it brought its own, and a `proceed`'s premise taken now.
 */
function onTheBoard(
  file: TasksFile,
  made: Escalation,
  now: number,
  branches: Readonly<Record<string, string>> = {},
): Escalation {
  if (made.screening !== undefined) return made;
  const options = made.question.options ?? kindOptions(made.kind);
  return {
    ...made,
    question: {
      ...made.question,
      ...(options === undefined ? {} : { options }),
    },
    ...(made.kind === "proceed"
      ? { premise: { tasks: revOf(file, made.taskId), branches, at: now } }
      : {}),
  };
}

/** Its task's `premiseRev`, by id: what a proceed rests on. */
function revOf(
  file: TasksFile,
  taskId: number | undefined,
): Record<string, number> {
  const task = file.tasks.find((one) => one.id === taskId);
  return task === undefined ? {} : { [String(taskId)]: task.premiseRev };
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
    // An approval's pull request is kept by its key (`…/pull/12`).
    const what = /\/pull\/\d+$/u.test(name)
      ? `PR ${name} の head`
      : `branch ${name}`;
    const now = heads(name)?.toLowerCase();
    if (now === undefined) out.push(`${what} の先頭を読めない`);
    else if (!now.startsWith(head) && !head.startsWith(now))
      out.push(`${what} が動いた (${head.slice(0, 7)} → ${now.slice(0, 7)})`);
  }
  return out;
}

export type AnswerOutcome =
  /** Closed already: nothing changed. */
  | { readonly kind: "unchanged"; readonly state: string }
  /**
   * Words (and a quick reply that is no special button): recorded, for
   * the leader to act on — with how the premise had moved, if it had.
   */
  | { readonly kind: "answered"; readonly moved?: readonly string[] }
  /**
   * A special button (「すすめてよい」, 「完了」, 「リトライ」) or "yes" to
   * the recommendation, its premise holding: DevHub carries it out by
   * rule, and the answer goes to the leader.
   */
  | { readonly kind: "accepted" }
  /**
   * The go-ahead on a premise that moved: nothing carried out, the answer
   * recorded and on its way to the leader with how it moved.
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
      `there is no escalation !${String(id)}. Run 'devhub --tell escalation list'.`,
    );
  if (choice !== undefined && !isOpen(found))
    refuse("A quick reply can only answer an open escalation.");
  // A draft is not shown yet: nobody answers it (its raiser amends it).
  if (isDraft(found))
    refuse(
      `!${String(id)} is a draft, not shown yet: it is shown once its raiser stops and the task's member is not running.`,
    );
  // The leader's screening turn answers it (`escalation screen N answer`):
  // no longer waiting for screening, it is answered as an open one.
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
  const replace = (base: TasksFile, next: Escalation): TasksFile => ({
    ...base,
    escalations: base.escalations.map((candidate) =>
      candidate.id === id ? next : candidate,
    ),
  });
  const base = answerEscalation(one, markdown, now, choice);
  const decision = choice ?? markdown;
  const special = specialOf(one, decision);
  const yes =
    special !== undefined ||
    (KIND_CARDS[one.kind].specials === undefined &&
      one.recommendation !== undefined &&
      isYes(one, decision));
  const reasons = premiseProblems(file, one, heads);
  if (!yes)
    return {
      file: replace(file, base),
      escalation: base,
      outcome: {
        kind: "answered",
        ...(reasons.length === 0 ? {} : { moved: reasons }),
      },
    };
  if (reasons.length > 0)
    return {
      file: replace(file, base),
      escalation: base,
      outcome: { kind: "stale", reasons },
    };
  const answered: Escalation = {
    ...base,
    answer: { ...base.answer!, accepted: true },
  };
  return {
    file: replace(file, answered),
    escalation: answered,
    outcome: { kind: "accepted" },
  };
}
