/**
 * The queue book: DevHub's one record of where every open task is, read
 * off one moment (`docs/orchestrator.md`, "The queue book"). Every state
 * (`taskStateOf`), every count (処理中 n/m, 処理待ち k, 確認待ち j, 放置),
 * the run queue, the slots and what is scheduled are derived here, from
 * the same facts, by one function (`queueBookOf`). Nothing else counts:
 * the header, `task plan`, `orchestrator status`, the invariant, the
 * admission of a start (`admit`) and the overrun report all read the book,
 * so they cannot disagree.
 *
 * - **A slot is held by exactly the tasks that are 処理中.** 処理中 is an
 *   agent of the task at work, or a start admitted for it whose agent is
 *   not at work yet (`reserved`), whatever else holds (an open question
 *   too). So `running` and the 処理中 count are one list, by
 *   construction; a task cannot run without being counted.
 * - **Every start goes through `admit`** (`admitOf`): the one decision
 *   whether a task may set an agent to work now. A task already holding a
 *   slot always may; any other needs a free slot and its turn (a pinned
 *   task: past the slots, and it counts).
 * - **The check queue** is the event queue (`eventOrder`, `handling`);
 *   **the start queue** is the held starts (`queuedStart`, 処理待ち N, in
 *   the plan order). A task in neither, runnable and nothing at work, is
 *   放置.
 *
 * Pure.
 */

import type { CardsState } from "./cardTree.js";
import { cardsHold, taskStateOf, type TaskState } from "./taskState.js";

/** One open (or done) task's facts at this moment. */
export interface BookTask {
  readonly id: number;
  readonly done: boolean;
  readonly pinned: boolean;
  /** An escalation of it is open. */
  readonly answer: boolean;
  /** A gate or a predecessor before it is not satisfied. */
  readonly waiting: boolean;
  /** A start of it is held for a slot (`Task.queuedStart`). */
  readonly queuedStart: boolean;
  /** An agent of it at work (working or background, not stopping, not upkeep). */
  readonly atWork: boolean;
  /** A start admitted for it, its agent not at work yet: holds its slot. */
  readonly reserved: boolean;
  /** An agent of it is open (live), at work or not. */
  readonly liveAgent: boolean;
  /** A handler is on a delivery about it now (確認中). */
  readonly handling: boolean;
  /** A handler made it and is still at it (`TaskStateFacts.made`). */
  readonly made?: boolean;
  /** Its first delivery's place in the event queue (1: next). */
  readonly eventOrder?: number;
  /** Its standing from its cards (`cardsStateOf`): blocked or held waits. */
  readonly cards?: CardsState;
}

export interface QueueBookInput {
  /** Every task, in the plan order (the open ones first as ranked). */
  readonly tasks: readonly BookTask[];
  /** The slot limit now (`max_running`, lowered in saving and off). */
  readonly limit: number;
}

export interface QueueBook {
  /** Every task's state, by the one function. */
  readonly states: ReadonlyMap<number, TaskState>;
  /** Holding a slot: exactly the 処理中 tasks, in the plan order. */
  readonly running: readonly number[];
  /** Runnable (no question, no gate), an agent open, none at work. */
  readonly idle: readonly number[];
  /** Runnable with no agent open and no slot: the run queue, in order. */
  readonly queue: readonly number[];
  readonly limit: number;
  /** Free slots now (never below 0). */
  readonly free: number;
  /** Due a slot: every pinned task queued, then the head of the rest. */
  readonly scheduled: ReadonlySet<number>;
  /** Every open task in the plan order. */
  readonly order: readonly number[];
  /** 処理待ち N: the held starts, in the plan order. */
  readonly startQueue: readonly number[];
  /** 確認待ち N: in their place in the event queue. */
  readonly pending: readonly number[];
  readonly checking: readonly number[];
  readonly answer: readonly number[];
  readonly waiting: readonly number[];
  readonly neglected: readonly number[];
  /** More 処理中 than the limit. */
  readonly over: boolean;
}

export function queueBookOf(input: QueueBookInput): QueueBook {
  const open = input.tasks.filter((one) => !one.done);
  const startQueue = open.filter((one) => one.queuedStart).map((one) => one.id);
  const states = new Map<number, TaskState>();
  for (const one of input.tasks) {
    const startAt = startQueue.indexOf(one.id);
    states.set(
      one.id,
      taskStateOf({
        done: one.done,
        atWork: one.atWork || one.reserved,
        handling: one.handling,
        ...(one.made === true ? { made: true } : {}),
        answer: one.answer,
        ...(startAt < 0 ? {} : { startOrder: startAt + 1 }),
        ...(one.eventOrder === undefined ? {} : { eventOrder: one.eventOrder }),
        waiting: one.waiting,
        ...(one.cards === undefined ? {} : { cards: one.cards }),
      }),
    );
  }
  const kind = (id: number) => states.get(id)?.kind;
  const ids = (k: TaskState["kind"]) =>
    open.filter((one) => kind(one.id) === k).map((one) => one.id);
  const running = ids("processing");
  const runnable = open.filter(
    (one) =>
      !one.answer &&
      !one.waiting &&
      !cardsHold(one.cards) &&
      kind(one.id) !== "processing",
  );
  const idle = runnable.filter((one) => one.liveAgent).map((one) => one.id);
  const queue = runnable.filter((one) => !one.liveAgent).map((one) => one.id);
  const pinned = new Set(open.filter((one) => one.pinned).map((one) => one.id));
  const free = Math.max(
    0,
    input.limit - running.length - queue.filter((id) => pinned.has(id)).length,
  );
  const pending = ids("pending").sort((a, b) => {
    const at = (id: number) => {
      const state = states.get(id);
      return state?.kind === "pending" ? state.order : 0;
    };
    return at(a) - at(b);
  });
  return {
    states,
    running,
    idle,
    queue,
    limit: input.limit,
    free: Math.max(0, input.limit - running.length),
    scheduled: new Set([
      ...queue.filter((id) => pinned.has(id)),
      ...queue.filter((id) => !pinned.has(id)).slice(0, free),
    ]),
    order: open.map((one) => one.id),
    startQueue,
    pending,
    checking: ids("checking"),
    answer: ids("answer"),
    waiting: ids("waiting"),
    neglected: ids("neglected"),
    over: running.length > input.limit,
  };
}

/**
 * The one admission (`OrchestratorService.admit`): may task `id` set an
 * agent to work now? Already holding a slot (処理中): yes, it takes no new
 * one. Pinned: yes, past the slots (it counts). Otherwise only with a slot
 * free and its turn: no runnable task ahead of it in the run queue is due
 * first (a task outside the run queue — idle, or waiting for an answer —
 * has no turn to wait for, only the slot).
 */
export function admitOf(
  book: QueueBook,
  id: number,
  pinned: boolean,
): { readonly ok: boolean; readonly why: string } {
  const words = `処理中 ${String(book.running.length)}/${String(book.limit)}`;
  if (book.running.includes(id))
    return { ok: true, why: `already holds a slot (${words})` };
  if (pinned) return { ok: true, why: `pinned: past the slots (${words})` };
  if (book.free <= 0) return { ok: false, why: `no slot free (${words})` };
  const at = book.queue.indexOf(id);
  if (at >= 0 && !book.scheduled.has(id)) {
    // Name who holds the turn: a turn held by a task nobody starts is
    // otherwise invisible (the free slots show, and nothing runs).
    const ahead = [...book.scheduled].filter((one) => one !== id);
    return {
      ok: false,
      why: `not its turn in the run queue: the free slots are ${ahead.length === 0 ? "held" : `for ${ahead.map((one) => `%${String(one)}`).join(", ")}`} (${words})`,
    };
  }
  return { ok: true, why: `a slot is free (${words})` };
}
