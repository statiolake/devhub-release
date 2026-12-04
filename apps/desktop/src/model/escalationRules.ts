/**
 * The rules of a task's escalations (`docs/orchestrator.md`,
 * "Escalations"): what the store checks when one is raised, raised again,
 * released or answered.
 *
 * - **One escalation per task**, by precedence ("One escalation per
 *   task"): a `devhub_bug` overrides — raised, it withdraws whatever else
 *   is pending on the task, and while it is pending a member's or `task
 *   done`'s raise is refused; a CLI's prompt stands beside a pending DevHub
 *   bug and withdraws a member's pending escalation (the member is at work
 *   again); `done` withdraws the task's pending escalation; a member's
 *   raise while one is pending is refused (`--replaces N`).
 * - **An escalation touches no gate, no edge and no plan**: it stops its
 *   task's nagging, and nothing else.
 * - **The premise** (a `proceed`'s). Released, it keeps its task's
 *   `premiseRev` and the pull request's head DevHub read; 「すすめてよい」 on
 *   a premise that moved records nothing and withdraws it (`stale`), and
 *   the leader is told 「前提が変わっていた」.
 * - **Idempotence.** An answer to one already closed changes nothing.
 *
 * Pure: on the tasks file, handed `now` and the heads.
 */

import {
  EscalationError,
  answerEscalation,
  checkLinks,
  checkMarkdown,
  checkTitle,
  createEscalation,
  escalationState,
  goesAhead,
  isOpen,
  isPending,
  isPromptKind,
  isYes,
  kindOptions,
  screenEscalation,
  standsBesideBug,
  withdrawEscalation,
  type Escalation,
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
  /**
   * `escalation new --replaces N`: pending !N is withdrawn ("merged
   * into !M") and the new one raised in its place, in one write.
   */
  readonly replaces?: number;
  /**
   * A `proceed` raised straight to the board (the leader's): its pull
   * request's head DevHub read now, by the pull request's key, for its
   * premise, as at release.
   */
  readonly branches?: Readonly<Record<string, string>>;
}

/** The note on one withdrawn by `--replaces`. */
export function mergedNote(into: number): string {
  return `!${String(into)} に統合して取り下げ (merged into !${String(into)})`;
}

/** The note on one a DevHub bug withdrew. */
export const BUG_OVERRIDES_NOTE =
  "DevHub の不具合が上がったので取り下げ (the DevHub bug overrides)";
/** The note on one a CLI's prompt withdrew: the member is at work again. */
export const PROMPT_NOTE =
  "メンバーの CLI が確認を求めたので取り下げ (the member is at work again)";
/** The note on one `task done` withdrew. */
export const DONE_NOTE = "task done で取り下げ (the work is declared done)";

/**
 * What raising `made` does to the task's other pending escalations (see
 * the module): the ones it withdraws, with the note; refused when it may
 * not be raised beside them.
 */
function precedence(
  file: TasksFile,
  made: Escalation,
  replaces: number | undefined,
): ReadonlyMap<number, string> {
  const others = file.escalations.filter(
    (one) =>
      one.id !== made.id &&
      one.taskId === made.taskId &&
      isPending(one) &&
      one.id !== replaces,
  );
  const out = new Map<number, string>();
  if (made.kind === "no_profile") return out;
  if (made.kind === "devhub_bug" && made.origin === "devhub") {
    for (const one of others)
      if (!standsBesideBug(one.kind) && one.kind !== "devhub_bug")
        out.set(one.id, BUG_OVERRIDES_NOTE);
    return out;
  }
  if (isPromptKind(made.kind)) {
    for (const one of others)
      if (!standsBesideBug(one.kind) && one.kind !== "devhub_bug")
        out.set(one.id, PROMPT_NOTE);
    return out;
  }
  const bug = others.find((one) => one.kind === "devhub_bug");
  if (bug !== undefined)
    refuse(
      `%${String(made.taskId)} has a DevHub bug pending: !${String(bug.id)}「${bug.title}」. It overrides: wait for the person's answer to it (DevHub tells you), or raise the bug you see to it.`,
    );
  if (made.kind === "devhub_bug") {
    // The leader's (or an outside caller's) DevHub bug overrides as DevHub's.
    if (made.origin === "leader")
      for (const one of others)
        if (!standsBesideBug(one.kind)) out.set(one.id, BUG_OVERRIDES_NOTE);
    if (made.origin === "leader") return out;
  }
  if (made.kind === "done") {
    for (const one of others)
      if (!standsBesideBug(one.kind)) out.set(one.id, DONE_NOTE);
    return out;
  }
  const other = others.find((one) => !standsBesideBug(one.kind));
  if (other !== undefined)
    refuse(
      `%${String(made.taskId)} already has a pending escalation: !${String(other.id)}「${other.title}」. One escalation per task: combine them and use --replaces ${String(other.id)}, or wait for it.`,
    );
  return out;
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
  /** The ones it withdrew (`replaces`, precedence). */
  readonly withdrawn: readonly Escalation[];
} {
  const task = given.tasks.find((one) => one.id === request.taskId);
  if (task === undefined)
    refuse(
      options.finished?.(request.taskId) === true
        ? `%${String(request.taskId)} is finished: an escalation is about open work.`
        : `there is no %${String(request.taskId)}.`,
    );
  if (task.done !== undefined)
    refuse(`%${String(task.id)} is done: an escalation is about open work.`);
  const id = given.nextEscalation;
  const made = onTheBoard(
    given,
    createEscalation(id, request, now),
    now,
    options.branches,
  );
  const notes = new Map<number, string>();
  if (options.replaces !== undefined) {
    const old = given.escalations.find((one) => one.id === options.replaces);
    if (old === undefined || !isPending(old) || old.taskId !== made.taskId)
      refuse(
        `--replaces !${String(options.replaces)}: there is no pending escalation with that id on %${String(made.taskId)}.`,
      );
    notes.set(old.id, mergedNote(id));
  }
  for (const [other, note] of precedence(given, made, options.replaces))
    notes.set(other, note);
  const withdrawn: Escalation[] = [];
  const escalations = given.escalations.map((one) => {
    const note = notes.get(one.id);
    if (note === undefined) return one;
    const closed = withdrawEscalation(one, note, now);
    withdrawn.push(closed);
    return closed;
  });
  return {
    file: {
      ...given,
      nextEscalation: id + 1,
      escalations: [...escalations, made],
    },
    escalation: made,
    withdrawn,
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
      `!${String(id)} is not kept: only the last escalation withdrawn on an open task can be raised again. Raise a new one (escalation new --kind …).`,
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
    ...(old.agentId === undefined ? {} : { agentId: old.agentId }),
    ...(kind === "done" ? { options: kindOptions("done") ?? [] } : {}),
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
function revOf(file: TasksFile, taskId: number): Record<string, number> {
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
   * Words, not the go-ahead: recorded, for the leader to act on — with how
   * the premise had moved, if it had.
   */
  | { readonly kind: "answered"; readonly moved?: readonly string[] }
  /** The go-ahead (「すすめてよい」, 「完了」, "yes"), the premise held: taken. */
  | { readonly kind: "accepted" }
  /** The go-ahead on a premise that moved: nothing recorded, withdrawn. */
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
  const yes =
    one.kind === "proceed" || one.kind === "done"
      ? goesAhead(one, decision)
      : one.recommendation !== undefined && isYes(one, decision);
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
  const reasons = premiseProblems(file, one, heads);
  if (reasons.length > 0) {
    const withdrawn = withdrawEscalation(
      one,
      `「${decision.trim()}」が届いたが前提が変わっていたので記録せず取り下げ: ${reasons.join("; ")}`,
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
    answer: { ...base.answer!, accepted: true },
  };
  return {
    file: replace(file, answered),
    escalation: answered,
    outcome: { kind: "accepted" },
  };
}
